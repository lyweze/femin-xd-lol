// ============================================================================
// Панель синхронизированных/статичных текстов внутри FullscreenPlayer
// Изолирована по подписке `usePlayerTime()`, использует бинарный поиск O(log N)
// и мемоизацию списка строк (не перерисовывает DOM на тиках без смены строки).
// ============================================================================
import { memo, useCallback, useEffect, useMemo, useRef } from "react";
import { usePlayerTime } from "../../../context/playerContexts.js";

// Пауза автоскролла после ручного пролистывания текста (3.5 секунды)
const MANUAL_SCROLL_COOLDOWN_MS = 3500;
// Порог вертикального сдвига пальца (px), после которого касание считается пролистыванием текста
const TOUCH_SCROLL_THRESHOLD_PX = 10;
// Отступ активной строки от верхнего края скролл-контейнера (ниже зоны верхнего фейда)
const ACTIVE_LINE_TOP_OFFSET_PX = 24;

/** Находит индекс активной строки бинарным поиском за O(log N) с учётом offset_ms */
function findActiveLineIndex(activeLyrics, currentTimeMs) {
	const lines = activeLyrics?.lines;
	if (!activeLyrics?.synced || !lines?.length) return -1;
	const adjustedMs = currentTimeMs + (activeLyrics.offset_ms || 0);
	let low = 0;
	let high = lines.length - 1;
	let found = -1;

	while (low <= high) {
		const mid = (low + high) >>> 1;
		if (adjustedMs >= lines[mid].start_ms) {
			found = mid;
			low = mid + 1;
		} else {
			high = mid - 1;
		}
	}
	return found;
}

/**
 * Мемоизированный список строк текста.
 * Для обычных LRC-текстов `activeWordTimeMs === null`, поэтому список ререндерится
 * только в момент смены `activeLineIndex`, а не 4 раза в секунду на тиках аудио.
 */
const LyricsLinesList = memo(function LyricsLinesList({
	activeLyrics,
	activeLineIndex,
	activeWordTimeMs,
	activeLineRef,
	onSeekLine,
}) {
	const isSynced = Boolean(activeLyrics.synced);
	return activeLyrics.lines.map((line, idx) => {
		const isActive = isSynced && idx === activeLineIndex;
		const isPassed = isSynced && idx < activeLineIndex;
		const hasWords = Array.isArray(line.words) && line.words.length > 0;

		return (
			<p
				key={`${activeLyrics.language}-${idx}`}
				ref={isActive ? activeLineRef : undefined}
				className={`fs-lyrics-line ${!isSynced ? "is-static" : ""} ${isActive ? "is-active" : ""} ${isPassed ? "is-passed" : ""}`}
				role={isSynced ? "button" : undefined}
				tabIndex={isSynced ? 0 : undefined}
				onClick={isSynced ? () => onSeekLine(line.start_ms) : undefined}
				onKeyDown={
					isSynced
						? (e) => {
								if (e.key === "Enter" || e.key === " ") {
									e.preventDefault();
									onSeekLine(line.start_ms);
								}
							}
						: undefined
				}
			>
				{hasWords
					? line.words.map((word, wIdx) => {
							const wordActive =
								isActive &&
								activeWordTimeMs !== null &&
								activeWordTimeMs >= word.start_ms &&
								activeWordTimeMs <= word.end_ms;
							return (
								<span key={wIdx} className={wordActive ? "is-word-active" : ""}>
									{word.text}{" "}
								</span>
							);
						})
					: line.text}
			</p>
		);
	});
});

function FullscreenLyricsPane({
	lyricsItems,
	activeLyrics,
	onSelectLang,
	isFullscreenOpen,
	onSeekToMs,
	onBrowsingChange,
}) {
	const { currentTimeMs } = usePlayerTime();
	const scrollContainerRef = useRef(null);
	const activeLineRef = useRef(null);
	const manualScrollUntilRef = useRef(0);
	const touchStartYRef = useRef(null);
	const browsingTimerRef = useRef(null);
	const onBrowsingChangeRef = useRef(onBrowsingChange);

	useEffect(() => {
		onBrowsingChangeRef.current = onBrowsingChange;
	});

	useEffect(() => {
		return () => {
			clearTimeout(browsingTimerRef.current);
			onBrowsingChangeRef.current?.(false);
		};
	}, []);

	const hasWordSync = useMemo(
		() =>
			Boolean(
				activeLyrics?.synced &&
					activeLyrics.lines?.some(
						(line) => Array.isArray(line.words) && line.words.length > 0,
					),
			),
		[activeLyrics],
	);

	const activeLineIndex = useMemo(
		() => findActiveLineIndex(activeLyrics, currentTimeMs),
		[activeLyrics, currentTimeMs],
	);

	// Плавно подводим активную строку к верхней части контейнера (если пользователь не скроллил сам)
	useEffect(() => {
		if (!isFullscreenOpen || activeLineIndex < 0) return;
		if (Date.now() < manualScrollUntilRef.current) return;

		const container = scrollContainerRef.current;
		const lineEl = activeLineRef.current;
		if (!container || !lineEl) return;

		const containerRect = container.getBoundingClientRect();
		const lineRect = lineEl.getBoundingClientRect();
		const targetTop = Math.max(
			0,
			lineRect.top - containerRect.top + container.scrollTop - ACTIVE_LINE_TOP_OFFSET_PX,
		);

		const prefersReduced = window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
		container.scrollTo({
			top: targetTop,
			behavior: prefersReduced ? "auto" : "smooth",
		});
	}, [activeLineIndex, activeLyrics, isFullscreenOpen]);

	const triggerManualBrowsing = () => {
		const container = scrollContainerRef.current;
		if (
			container &&
			!browsingTimerRef.current &&
			container.scrollHeight <= container.clientHeight + 2
		) {
			return;
		}
		manualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_COOLDOWN_MS;
		onBrowsingChange?.(true);
		clearTimeout(browsingTimerRef.current);
		browsingTimerRef.current = setTimeout(() => {
			browsingTimerRef.current = null;
			onBrowsingChangeRef.current?.(false);
		}, MANUAL_SCROLL_COOLDOWN_MS);
	};

	const handleTouchStart = (e) => {
		touchStartYRef.current = e.touches[0]?.clientY ?? null;
	};

	const handleTouchMove = (e) => {
		if (touchStartYRef.current === null) return;
		const y = e.touches[0]?.clientY;
		if (typeof y === "number" && Math.abs(y - touchStartYRef.current) > TOUCH_SCROLL_THRESHOLD_PX) {
			triggerManualBrowsing();
		}
	};

	const handleTouchEnd = () => {
		touchStartYRef.current = null;
	};

	const handleSeekLine = useCallback(
		(startMs) => {
			if (!activeLyrics?.synced) return;
			clearTimeout(browsingTimerRef.current);
			browsingTimerRef.current = null;
			manualScrollUntilRef.current = 0;
			onBrowsingChangeRef.current?.(false);
			onSeekToMs(Math.max(0, startMs - (activeLyrics.offset_ms || 0)));
		},
		[activeLyrics, onSeekToMs],
	);

	const activeWordTimeMs = hasWordSync
		? currentTimeMs + (activeLyrics.offset_ms || 0)
		: null;

	return (
		<section className="fs-lyrics-pane" aria-label="Track lyrics">
			{lyricsItems.length > 1 && (
				<div className="fs-lyrics-langs" role="tablist" aria-label="Lyrics language">
					{lyricsItems.map((item) => {
						const isSelected = item.language === activeLyrics.language;
						return (
							<button
								key={item.language}
								type="button"
								role="tab"
								aria-selected={isSelected}
								className={`fs-pill-btn ${isSelected ? "is-active" : ""}`}
								onClick={() => onSelectLang(item.language)}
							>
								{item.language.toUpperCase()}
							</button>
						);
					})}
				</div>
			)}

			<div
				ref={scrollContainerRef}
				className="fs-lyrics-scroll"
				onWheel={triggerManualBrowsing}
				onTouchStart={handleTouchStart}
				onTouchMove={handleTouchMove}
				onTouchEnd={handleTouchEnd}
				onTouchCancel={handleTouchEnd}
			>
				<LyricsLinesList
					activeLyrics={activeLyrics}
					activeLineIndex={activeLineIndex}
					activeWordTimeMs={activeWordTimeMs}
					activeLineRef={activeLineRef}
					onSeekLine={handleSeekLine}
				/>
			</div>
		</section>
	);
}

export default FullscreenLyricsPane;
