// ============================================================================
// Панель синхронизированных/статичных текстов внутри FullscreenPlayer
// Изолирована по подписке `usePlayerTime()`, уважает ручную прокрутку пользователя
// ============================================================================
import { useEffect, useMemo, useRef } from "react";
import { usePlayerTime } from "../../../context/playerContexts.js";

// Пауза автоскролла после ручного пролистывания текста (3.5 секунды)
const MANUAL_SCROLL_COOLDOWN_MS = 3500;
// Отступ активной строки от верхнего края скролл-контейнера (ниже зоны верхнего фейда)
const ACTIVE_LINE_TOP_OFFSET_PX = 24;

/** Находит индекс активной строки по текущему времени воспроизведения с учётом offset_ms */
function findActiveLineIndex(activeLyrics, currentTimeMs) {
	if (!activeLyrics?.synced || !activeLyrics.lines?.length) return -1;
	const adjustedMs = currentTimeMs + (activeLyrics.offset_ms || 0);
	let found = -1;
	for (let i = 0; i < activeLyrics.lines.length; i += 1) {
		if (adjustedMs >= activeLyrics.lines[i].start_ms) {
			found = i;
		} else {
			break;
		}
	}
	return found;
}

function FullscreenLyricsPane({
	availableLanguages = [],
	activeLang = "",
	activeLyrics,
	isLoading = false,
	onSelectLang,
	isFullscreenOpen,
	onSeekToMs,
}) {
	const { currentTimeMs } = usePlayerTime();
	const scrollContainerRef = useRef(null);
	const activeLineRef = useRef(null);
	const manualScrollUntilRef = useRef(0);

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

	const handleManualScrollIntent = () => {
		manualScrollUntilRef.current = Date.now() + MANUAL_SCROLL_COOLDOWN_MS;
	};

	const adjustedMs = currentTimeMs + (activeLyrics?.offset_ms || 0);
	const selectedLang = activeLyrics?.language || activeLang;

	return (
		<section className="fs-lyrics-pane" aria-label="Track lyrics">
			{availableLanguages.length > 1 && (
				<div className="fs-lyrics-langs" role="tablist" aria-label="Lyrics language">
					{availableLanguages.map((lang) => {
						const isSelected = lang === selectedLang;
						return (
							<button
								key={lang}
								type="button"
								role="tab"
								aria-selected={isSelected}
								className={`fs-pill-btn ${isSelected ? "is-active" : ""}`}
								onClick={() => onSelectLang(lang)}
							>
								{lang.toUpperCase()}
							</button>
						);
					})}
				</div>
			)}

			<div
				ref={scrollContainerRef}
				className="fs-lyrics-scroll"
				onWheel={handleManualScrollIntent}
				onTouchStart={handleManualScrollIntent}
			>
				{!activeLyrics ? (
					<p className="fs-lyrics-line is-static">
						{isLoading ? "Loading lyrics…" : "Lyrics unavailable"}
					</p>
				) : (
					activeLyrics.lines.map((line, idx) => {
						const isActive = activeLyrics.synced && idx === activeLineIndex;
						const isPassed = activeLyrics.synced && idx < activeLineIndex;
						const handleSeekLine = () => {
							if (!activeLyrics.synced) return;
							manualScrollUntilRef.current = 0;
							onSeekToMs(
								Math.max(0, line.start_ms - (activeLyrics.offset_ms || 0)),
							);
						};

						return (
							<p
								key={`${activeLyrics.language}-${idx}`}
								ref={isActive ? activeLineRef : undefined}
								className={`fs-lyrics-line ${!activeLyrics.synced ? "is-static" : ""} ${isActive ? "is-active" : ""} ${isPassed ? "is-passed" : ""}`}
								role={activeLyrics.synced ? "button" : undefined}
								tabIndex={activeLyrics.synced ? 0 : undefined}
								onClick={activeLyrics.synced ? handleSeekLine : undefined}
								onKeyDown={
									activeLyrics.synced
										? (e) => {
												if (e.key === "Enter" || e.key === " ") {
													e.preventDefault();
													handleSeekLine();
												}
											}
										: undefined
								}
							>
								{Array.isArray(line.words) && line.words.length > 0
									? line.words.map((word, wIdx) => {
											const wordActive =
												isActive &&
												adjustedMs >= word.start_ms &&
												adjustedMs <= word.end_ms;
											return (
												<span
													key={wIdx}
													className={wordActive ? "is-word-active" : ""}
												>
													{word.text}{" "}
												</span>
											);
										})
									: line.text}
							</p>
						);
					})
				)}
			</div>
		</section>
	);
}

export default FullscreenLyricsPane;
