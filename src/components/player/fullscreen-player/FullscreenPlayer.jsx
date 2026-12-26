// ============================================================================
// Полноэкранный плеер (`FullscreenPlayer`)
// Полностью размонтирован, пока закрыт; на мобильных закрывается свайпом вниз.
// ============================================================================
import { useCallback, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
	useLibraryState,
	usePlaybackState,
	usePlayerActions,
	usePlayerUiState,
} from "../../../context/playerContexts.js";
import { useSwipeToDismiss } from "../../../hooks/useSwipeToDismiss.js";
import { musicApi } from "../../../api/musicApi.js";
import { handleCoverError } from "../../../utils/cover.js";
import { hasTrackLyrics } from "../../../utils/lrc.js";
import AmbientBackdrop from "../../shared/ambient-backdrop/AmbientBackdrop.jsx";
import ArtistLinks from "../../shared/artist-links/ArtistLinks.jsx";
import {
	ChevronDownIcon,
	HeartIcon,
	LyricsIcon,
	QueueIcon,
} from "../../shared/icons/Icons.jsx";
import VolumeControl from "../../shared/volume-control/VolumeControl.jsx";
import PlayerControls from "../player-controls/PlayerControls.jsx";
import ProgressBar from "../progress-bar/ProgressBar.jsx";
import FullscreenLyricsPane from "./FullscreenLyricsPane.jsx";
import FullscreenQueuePane from "./FullscreenQueuePane.jsx";
import "./FullscreenPlayer.css";

const SWIPE_CLOSE_THRESHOLD_PX = 90;

/** Проверяет, находится ли касание внутри скролла текста, очереди или слайдера */
const shouldIgnoreSwipeTarget = (target) =>
	Boolean(target?.closest?.(".fs-lyrics-scroll, .fs-queue-scroll, [role='slider']"));

function FullscreenPlayerContent({ isMobile }) {
	const navigate = useNavigate();
	const { likedIds, lyricsByTrack } = useLibraryState();
	const { currentTrack, isPlaying, volume, isMuted } = usePlaybackState();
	const { fullscreenPhase, fullscreenPane, isFullscreenOpen } = usePlayerUiState();
	const {
		seekToMs,
		closeFullscreen,
		toggleShowLyrics,
		toggleQueuePane,
		setFullscreenPane,
		toggleLike,
		setVolume,
		toggleMute,
		loadTrackLyrics,
	} = usePlayerActions();

	const lyricsItems = useMemo(() => {
		if (!currentTrack) return [];
		const cached = lyricsByTrack?.[currentTrack.id];
		if (cached?.length) return cached;
		return musicApi.isLiveMode ? [] : musicApi.getTrackLyrics(currentTrack.id);
	}, [currentTrack, lyricsByTrack]);

	const availableLanguages = useMemo(() => {
		const fromTrack = currentTrack?.is_local ? [] : (currentTrack?.lyrics_languages ?? []);
		if (fromTrack.length > 0) return fromTrack;
		return lyricsItems.map((item) => item.language);
	}, [currentTrack, lyricsItems]);

	// Запоминаем выбор языка вместе с trackId, чтобы при смене трека выбор сбрасывался сам
	const [langSelection, setLangSelection] = useState(null);
	// Отмечаем ручное переключение панелей («текст / очередь ↔ обложка»), чтобы проигрывать анимацию смены вида без конфликта с открытием модалки
	const [hasToggledView, setHasToggledView] = useState(false);
	// Сохраняем точку отпускания свайпа вниз, чтобы анимация закрытия продолжалась без скачка к 0px
	const [exitOrigin, setExitOrigin] = useState(null);

	const handleToggleLyricsView = useCallback(() => {
		setHasToggledView(true);
		toggleShowLyrics();
	}, [toggleShowLyrics]);

	const handleToggleQueueView = useCallback(() => {
		setHasToggledView(true);
		toggleQueuePane();
	}, [toggleQueuePane]);

	const handleExpandCover = useCallback(() => {
		setHasToggledView(true);
		setFullscreenPane("cover");
	}, [setFullscreenPane]);

	const handleSwipeDismiss = useCallback(
		(finalOffsetY = 0) => {
			if (finalOffsetY > 0) {
				setExitOrigin({
					y: Math.round(finalOffsetY),
					opacity: Math.max(0.45, 1 - finalOffsetY / 560),
					scale: Math.max(0.95, 1 - finalOffsetY / 3600),
				});
			} else {
				setExitOrigin(null);
			}
			closeFullscreen();
		},
		[closeFullscreen],
	);

	const { dragOffsetY, isSwiping, touchHandlers } = useSwipeToDismiss({
		enabled: isMobile,
		thresholdPx: SWIPE_CLOSE_THRESHOLD_PX,
		onDismiss: handleSwipeDismiss,
		shouldIgnoreTarget: shouldIgnoreSwipeTarget,
	});

	const activeLang = useMemo(() => {
		if (
			langSelection?.trackId === currentTrack?.id &&
			availableLanguages.includes(langSelection.lang)
		) {
			return langSelection.lang;
		}
		return availableLanguages[0] || lyricsItems[0]?.language || "";
	}, [availableLanguages, lyricsItems, langSelection, currentTrack?.id]);

	const activeLyrics =
		lyricsItems.find((item) => item.language === activeLang) ??
		lyricsItems[0] ??
		null;

	const hasLyrics = hasTrackLyrics(currentTrack, lyricsByTrack);
	const isLyricsLoading =
		hasLyrics && !activeLyrics && musicApi.isLiveMode && !currentTrack?.is_local;
	const activePane =
		fullscreenPane === "queue"
			? "queue"
			: fullscreenPane === "lyrics" && hasLyrics
				? "lyrics"
				: "cover";
	const isSidePaneOpen = activePane !== "cover";

	const handleSelectLanguage = useCallback(
		(lang) => {
			if (!currentTrack) return;
			setLangSelection({ trackId: currentTrack.id, lang });
			if (musicApi.isLiveMode && !currentTrack.is_local) {
				void loadTrackLyrics(currentTrack, lang);
			}
		},
		[currentTrack, loadTrackLyrics],
	);

	if (!currentTrack) return null;

	const isLiked = likedIds.includes(currentTrack.id);

	const navigateAndClose = (path) => {
		closeFullscreen();
		navigate(path);
	};

	const swipeInlineStyle = isSwiping
		? {
				transform: `translate3d(0, ${dragOffsetY}px, 0) scale(${Math.max(0.95, 1 - dragOffsetY / 3600)})`,
				opacity: Math.max(0.45, 1 - dragOffsetY / 560),
				borderRadius: `${Math.min(28, Math.round(dragOffsetY * 0.28))}px ${Math.min(28, Math.round(dragOffsetY * 0.28))}px 0 0`,
			}
		: fullscreenPhase === "closing" && exitOrigin
			? {
					"--fs-exit-from-y": `${exitOrigin.y}px`,
					"--fs-exit-from-opacity": String(exitOrigin.opacity),
					"--fs-exit-from-scale": String(exitOrigin.scale),
				}
			: undefined;

	return (
		<div
			className={`fs-player ${fullscreenPhase === "closing" ? "is-closing" : "is-open"} ${isSwiping ? "is-swiping" : ""}`}
			role="dialog"
			aria-modal="true"
			aria-label="Fullscreen player"
			style={swipeInlineStyle}
			{...touchHandlers}
		>
			<AmbientBackdrop
				coverUrl={currentTrack?.cover?.small_url ?? null}
				fallbackAccent={currentTrack?.accent}
				variant="fullscreen"
			/>

			<header className="fs-topbar">
				<div className="fs-topbar-left">
					{currentTrack.album_id && (
						<button
							type="button"
							className="fs-pill-btn"
							onClick={() => navigateAndClose(`/album/${currentTrack.album_id}`)}
						>
							Open Album
						</button>
					)}
				</div>

				<button
					type="button"
					className="fs-grab-handle"
					onClick={closeFullscreen}
					title="Close fullscreen (Esc)"
					aria-label="Close fullscreen"
				/>

				<div className="fs-topbar-right">
					{hasLyrics && (
						<button
							type="button"
							className={`fs-pill-btn ${activePane === "lyrics" ? "is-active" : ""}`}
							onClick={handleToggleLyricsView}
							title="Toggle lyrics (L)"
							aria-pressed={activePane === "lyrics"}
						>
							Lyrics
						</button>
					)}

					<button
						type="button"
						className={`fs-pill-btn fs-queue-pill ${activePane === "queue" ? "is-active" : ""}`}
						onClick={handleToggleQueueView}
						title="Toggle queue (Q)"
						aria-label="Playing Next queue"
						aria-pressed={activePane === "queue"}
					>
						<QueueIcon size={14} />
						<span className="fs-pill-label">Queue</span>
					</button>

					<button
						type="button"
						className="fs-close-btn"
						onClick={closeFullscreen}
						title="Close (Esc)"
						aria-label="Close fullscreen player"
					>
						<ChevronDownIcon />
					</button>
				</div>
			</header>

			<div
				className={`fs-stage ${isSidePaneOpen ? "has-pane" : "is-centered"} ${hasToggledView ? "is-view-switched" : ""}`}
			>
				<section className="fs-deck">
					<div
						className={`fs-artwork-wrap ${isPlaying ? "is-playing" : "is-paused"} ${isSidePaneOpen ? "is-interactive" : ""}`}
						role={isSidePaneOpen ? "button" : undefined}
						tabIndex={isSidePaneOpen ? 0 : undefined}
						title={isSidePaneOpen ? "Show full cover" : undefined}
						aria-label={isSidePaneOpen ? "Show full cover" : undefined}
						onClick={isSidePaneOpen ? handleExpandCover : undefined}
						onKeyDown={
							isSidePaneOpen
								? (e) => {
										if (e.key === "Enter" || e.key === " ") {
											e.preventDefault();
											handleExpandCover();
										}
									}
								: undefined
						}
					>
						{currentTrack.cover?.large_url && (
							<img
								key={`${currentTrack.id}-${currentTrack.cover.large_url}`}
								className="fs-artwork"
								src={currentTrack.cover.large_url}
								alt={currentTrack.title}
								draggable={false}
								onError={(e) => handleCoverError(e, currentTrack.cover, "large")}
							/>
						)}
					</div>

					<div key={currentTrack.id} className="fs-track-head">
						<div className="fs-track-titles">
							<div className="fs-title-row">
								<h2 className="fs-track-title">{currentTrack.title}</h2>
								{currentTrack.explicit && (
									<span className="fs-explicit-badge" title="Explicit">
										E
									</span>
								)}
							</div>

							<div className="fs-track-artists">
								<ArtistLinks
									artists={currentTrack.artists}
									linkClassName="fs-artist-link"
									onArtistClick={closeFullscreen}
								/>
							</div>
						</div>

						<div className="fs-track-actions">
							{hasLyrics && activePane === "cover" && (
								<button
									type="button"
									className="fs-action-btn fs-lyrics-action-btn"
									onClick={handleToggleLyricsView}
									title="Show lyrics (L)"
									aria-label="Show lyrics"
								>
									<LyricsIcon />
								</button>
							)}

							{activePane === "cover" && (
								<button
									type="button"
									className="fs-action-btn fs-queue-action-btn"
									onClick={handleToggleQueueView}
									title="Show queue (Q)"
									aria-label="Show playing next queue"
								>
									<QueueIcon size={16} />
								</button>
							)}

							<button
								type="button"
								className={`fs-action-btn fs-like-btn ${isLiked ? "is-active" : ""}`}
								onClick={() => toggleLike(currentTrack.id)}
								aria-label={isLiked ? "Unlike track" : "Like track"}
								aria-pressed={isLiked}
							>
								<HeartIcon filled={isLiked} size={17} />
							</button>
						</div>
					</div>

					<div className="fs-progress">
						<ProgressBar variant="fullscreen" />
					</div>

					<div className="fs-controls-row">
						<PlayerControls size="large" />
					</div>

					{/* На мобильных громкость регулируется аппаратными кнопками устройства */}
					{!isMobile && (
						<VolumeControl
							volume={volume}
							isMuted={isMuted}
							onToggleMute={toggleMute}
							onChangeVolume={setVolume}
							containerClassName="fs-volume-row"
							buttonClassName="fs-vol-icon"
							variant="fullscreen"
							iconSize={15}
						/>
					)}
				</section>

				{activePane === "lyrics" && (activeLyrics || isLyricsLoading) && (
					<FullscreenLyricsPane
						availableLanguages={availableLanguages}
						activeLang={activeLang}
						activeLyrics={activeLyrics}
						isLoading={isLyricsLoading}
						onSelectLang={handleSelectLanguage}
						isFullscreenOpen={isFullscreenOpen}
						onSeekToMs={seekToMs}
					/>
				)}

				{activePane === "queue" && <FullscreenQueuePane />}
			</div>
		</div>
	);
}

/**
 * Обёртка-предохранитель: держит тяжёлое дерево полноэкранного плеера
 * размонтированным, пока модалка полностью закрыта.
 */
function FullscreenPlayer({ isMobile = false }) {
	const { currentTrack } = usePlaybackState();
	const { isFullscreenMounted } = usePlayerUiState();
	if (!currentTrack || !isFullscreenMounted) return null;
	return <FullscreenPlayerContent isMobile={isMobile} />;
}

export default FullscreenPlayer;
