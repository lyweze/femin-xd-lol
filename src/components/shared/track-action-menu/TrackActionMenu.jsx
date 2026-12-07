// ============================================================================
// Контекстное меню действий трека (`TrackActionMenu`)
// Десктоп (> 768px): компактный frosted-поповер рядом с кнопкой `⋯`
// Мобильные (<= 768px): нижняя шторка (Action Sheet) в духе Apple Music
// Поддерживает встроенный выбор плейлистов («Add to Playlist») и быстрое создание нового.
// ============================================================================
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import {
	useLibraryState,
	usePlayerActions,
	usePlayerUiState,
} from "../../../context/playerContexts.js";
import { useEscapeKey } from "../../../hooks/useEscapeKey.js";
import { useMediaQuery } from "../../../hooks/useMediaQuery.js";
import { clamp, formatArtistNames } from "../../../utils/format.js";
import { hasTrackLyrics } from "../../../utils/lrc.js";
import CollectionCover from "../collection-cover/CollectionCover.jsx";
import {
	AddToQueueIcon,
	ChevronRightIcon,
	CloseIcon,
	EditIcon,
	LyricsIcon,
	PlayNextIcon,
	PlusIcon,
} from "../icons/Icons.jsx";
import "./TrackActionMenu.css";

const DESKTOP_MENU_WIDTH = 240;

/**
 * Вычисляет безопасные координаты поповера в пределах вьюпорта,
 * раскрывая его вниз или вверх в зависимости от свободного места.
 */
function computeDesktopMenuPosition(anchorRect, minHeightHint = 260) {
	if (typeof window === "undefined" || !anchorRect) {
		return { left: 16, top: 16, openUp: false };
	}

	const vw = window.innerWidth;
	const vh = window.innerHeight;
	const left = clamp(anchorRect.right - DESKTOP_MENU_WIDTH, 12, vw - DESKTOP_MENU_WIDTH - 12);
	const spaceBelow = vh - anchorRect.bottom - 12;
	const spaceAbove = anchorRect.top - 12;
	const openUp = spaceBelow < minHeightHint && spaceAbove > spaceBelow;

	if (openUp) {
		return {
			left,
			bottom: Math.max(12, vh - anchorRect.top + 6),
			openUp: true,
		};
	}

	return {
		left,
		top: clamp(anchorRect.bottom + 6, 12, Math.max(12, vh - 210)),
		openUp: false,
	};
}

function TrackActionMenuContent({ track, queueTracks, anchorRect, isMobile, onClose }) {
	const { lyricsByTrack, playlists } = useLibraryState();
	const {
		playTrackNext,
		enqueueTrack,
		openTrackLyrics,
		openTrackEditor,
		removeLocalTrack,
		toggleTrackInPlaylist,
		createPlaylist,
	} = usePlayerActions();
	const navigate = useNavigate();

	const [view, setView] = useState("actions"); // 'actions' | 'playlists'
	const [newPlaylistTitle, setNewPlaylistTitle] = useState("");
	const [showNewPlaylistInput, setShowNewPlaylistInput] = useState(false);

	const desktopPlacement = useMemo(() => {
		if (isMobile || !anchorRect) {
			return { style: undefined, openUp: false };
		}
		const minHeightHint = view === "playlists" ? 320 : track.is_local ? 320 : 260;
		const pos = computeDesktopMenuPosition(anchorRect, minHeightHint);
		return {
			style: pos.openUp
				? { left: `${pos.left}px`, bottom: `${pos.bottom}px` }
				: { left: `${pos.left}px`, top: `${pos.top}px` },
			openUp: pos.openUp,
		};
	}, [isMobile, anchorRect, view, track.is_local]);

	const artistNames = formatArtistNames(track.artists);
	const hasLyrics = hasTrackLyrics(track, lyricsByTrack);

	const handlePlayNext = () => {
		playTrackNext(track);
		onClose();
	};

	const handleAddToQueue = () => {
		enqueueTrack(track);
		onClose();
	};

	const handleOpenLyrics = () => {
		openTrackLyrics(track, queueTracks);
		onClose();
	};

	const handleGoToAlbum = () => {
		if (!track.album_id) return;
		onClose();
		navigate(`/album/${track.album_id}`);
	};

	const handleEditLocal = () => {
		onClose();
		openTrackEditor(track);
	};

	const handleDeleteLocal = async () => {
		onClose();
		await removeLocalTrack(track.id);
	};

	const handleCreateQuickPlaylist = (e) => {
		e.preventDefault();
		const clean = newPlaylistTitle.trim();
		if (!clean) return;
		createPlaylist({ title: clean, track_ids: [track.id] });
		setNewPlaylistTitle("");
		setShowNewPlaylistInput(false);
		onClose();
	};

	return createPortal(
		<div
			className={`track-action-portal ${isMobile ? "is-mobile" : "is-desktop"}`}
			role="presentation"
		>
			<div
				className="track-action-backdrop"
				onClick={onClose}
				aria-hidden="true"
			/>

			<div
				className={`track-action-menu ${isMobile ? "is-sheet" : "is-popover"} ${desktopPlacement.openUp ? "is-up" : ""}`}
				style={desktopPlacement.style}
				role="menu"
				aria-label={`Actions for ${track.title}`}
			>
				{isMobile && <div className="track-action-handle" aria-hidden="true" />}

				{view === "playlists" ? (
					<>
						<div className="track-action-subhead">
							<button
								type="button"
								className="track-action-back-btn"
								onClick={() => setView("actions")}
							>
								← Back
							</button>
							<span className="track-action-subhead-title">Add to Playlist</span>
						</div>

						<div className="track-action-divider" aria-hidden="true" />

						<div className="track-action-playlist-list">
							{playlists.map((playlist) => {
								const isIncluded = (playlist.track_ids ?? []).includes(track.id);
								return (
									<button
										key={playlist.id}
										type="button"
										className={`track-action-item track-action-playlist-item ${isIncluded ? "is-checked" : ""}`}
										role="menuitemcheckbox"
										aria-checked={isIncluded}
										onClick={() => toggleTrackInPlaylist(playlist.id, track.id)}
									>
										<span className="track-action-pl-thumb">
											<CollectionCover item={playlist} size="small" />
										</span>
										<span className="track-action-pl-name">{playlist.title}</span>
										<span className="track-action-pl-check" aria-hidden="true">
											{isIncluded ? "✓" : "+"}
										</span>
									</button>
								);
							})}

							{playlists.length === 0 && !showNewPlaylistInput && (
								<p className="track-action-empty">No playlists yet.</p>
							)}
						</div>

						<div className="track-action-divider" aria-hidden="true" />

						{showNewPlaylistInput ? (
							<form
								className="track-action-new-pl-form"
								onSubmit={handleCreateQuickPlaylist}
							>
								<input
									type="text"
									className="track-action-new-pl-input"
									placeholder="Playlist name..."
									maxLength={120}
									value={newPlaylistTitle}
									onChange={(e) => setNewPlaylistTitle(e.target.value)}
									autoFocus
								/>
								<button
									type="submit"
									className="track-action-new-pl-submit"
									disabled={!newPlaylistTitle.trim()}
								>
									Add
								</button>
							</form>
						) : (
							<button
								type="button"
								className="track-action-item is-accent"
								onClick={() => setShowNewPlaylistInput(true)}
							>
								<PlusIcon size={14} />
								<span>New Playlist</span>
							</button>
						)}
					</>
				) : (
					<>
						<div className="track-action-header">
							<div className="track-action-cover">
								<CollectionCover
									item={track}
									size="small"
									className="track-action-cover-img"
								/>
							</div>
							<div className="track-action-meta">
								<span className="track-action-title">{track.title}</span>
								{artistNames && (
									<span className="track-action-artist">{artistNames}</span>
								)}
							</div>
						</div>

						<div className="track-action-divider" aria-hidden="true" />

						<div className="track-action-list">
							<button
								type="button"
								className="track-action-item"
								role="menuitem"
								onClick={handlePlayNext}
							>
								<PlayNextIcon size={16} />
								<span>Play Next</span>
							</button>

							<button
								type="button"
								className="track-action-item"
								role="menuitem"
								onClick={handleAddToQueue}
							>
								<AddToQueueIcon size={16} />
								<span>Add to Queue</span>
							</button>

							<button
								type="button"
								className="track-action-item"
								role="menuitem"
								aria-haspopup="menu"
								onClick={() => setView("playlists")}
							>
								<PlusIcon size={14} />
								<span className="track-action-item-grow">Add to Playlist</span>
								<ChevronRightIcon size={12} />
							</button>

							{hasLyrics && (
								<button
									type="button"
									className="track-action-item"
									role="menuitem"
									onClick={handleOpenLyrics}
								>
									<LyricsIcon />
									<span>View Lyrics</span>
								</button>
							)}

							{track.album_id && (
								<button
									type="button"
									className="track-action-item"
									role="menuitem"
									onClick={handleGoToAlbum}
								>
									<ChevronRightIcon size={14} />
									<span>Go to Album</span>
								</button>
							)}

							{track.is_local && (
								<>
									<button
										type="button"
										className="track-action-item"
										role="menuitem"
										onClick={handleEditLocal}
									>
										<EditIcon size={15} />
										<span>Edit Track</span>
									</button>

									<button
										type="button"
										className="track-action-item is-danger"
										role="menuitem"
										onClick={handleDeleteLocal}
									>
										<CloseIcon size={15} />
										<span>Delete Local Track</span>
									</button>
								</>
							)}
						</div>
					</>
				)}

				{isMobile && (
					<button
						type="button"
						className="track-action-cancel"
						onClick={onClose}
					>
						Cancel
					</button>
				)}
			</div>
		</div>,
		document.body,
	);
}

function TrackActionMenu() {
	const { trackMenuState } = usePlayerUiState();
	const { closeTrackMenu } = usePlayerActions();
	const isMobile = useMediaQuery("(max-width: 768px)");

	useEscapeKey(Boolean(trackMenuState), closeTrackMenu);

	useEffect(() => {
		if (!trackMenuState) return undefined;
		window.addEventListener("resize", closeTrackMenu);
		return () => window.removeEventListener("resize", closeTrackMenu);
	}, [trackMenuState, closeTrackMenu]);

	if (!trackMenuState?.track || typeof document === "undefined") {
		return null;
	}

	const menuKey = `${trackMenuState.track.id}-${trackMenuState.anchorRect?.top ?? 0}-${trackMenuState.anchorRect?.left ?? 0}`;

	return (
		<TrackActionMenuContent
			key={menuKey}
			track={trackMenuState.track}
			queueTracks={trackMenuState.queueTracks}
			anchorRect={trackMenuState.anchorRect}
			isMobile={isMobile}
			onClose={closeTrackMenu}
		/>
	);
}

export default TrackActionMenu;
