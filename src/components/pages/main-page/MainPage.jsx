// ============================================================================
// Главный экран плеера (`MainPage`): витрина релизов/плейлистов, Recently Played и треки
// На мобильных (<= 768px) объединяет всё в единый скролл-поток.
// ============================================================================
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../../context/authContext.js";
import { useHorizontalScroll } from "../../../hooks/useHorizontalScroll.js";
import { useVerticalScroll } from "../../../hooks/useVerticalScroll.js";
import { musicApi } from "../../../api/musicApi.js";
import {
	useLibraryState,
	usePlaybackState,
	usePlayerActions,
} from "../../../context/playerContexts.js";
import { formatArtistNames } from "../../../utils/format.js";
import CollectionCover from "../../shared/collection-cover/CollectionCover.jsx";
import { PauseIcon, PlayIcon, PlusIcon } from "../../shared/icons/Icons.jsx";
import MediaCard from "../../shared/media-card/MediaCard.jsx";
import TrackList from "../../shared/track-list/TrackList.jsx";
import "./MainPage.css";

/**
 * Горизонтальная лента недавно прослушанных треков (изолирована по `usePlaybackState`).
 */
function RecentlyPlayedRail({ tracks }) {
	const railRef = useHorizontalScroll();
	const { currentTrack, isPlaying } = usePlaybackState();
	const { playTrack } = usePlayerActions();

	if (tracks.length === 0) return null;

	return (
		<section className="main-recent-section" aria-label="Recently played">
			<h2 className="section-title main-recent-title">Recently Played</h2>
			<div className="main-recent-rail" ref={railRef}>
				{tracks.map((track) => {
					const isCurrent = currentTrack?.id === track.id;
					const isTrackPlaying = isCurrent && isPlaying;
					return (
						<button
							key={track.id}
							type="button"
							className={`main-recent-card ${isCurrent ? "is-current" : ""}`}
							onClick={() => playTrack(track, tracks)}
							aria-label={`${isTrackPlaying ? "Pause" : "Play"} ${track.title}`}
						>
							<span className="main-recent-cover">
								<CollectionCover
									item={track}
									size="small"
									className="main-recent-cover-img"
									lazy
								/>
								<span className="main-recent-play-badge" aria-hidden="true">
									{isTrackPlaying ? <PauseIcon size={11} /> : <PlayIcon size={11} />}
								</span>
							</span>
							<span className="main-recent-meta">
								<span className="main-recent-name">{track.title}</span>
								<span className="main-recent-artist">
									{formatArtistNames(track.artists)}
								</span>
							</span>
						</button>
					);
				})}
			</div>
		</section>
	);
}

function MainPage() {
	const playlistsRef = useHorizontalScroll();
	const scrollRef = useVerticalScroll();
	const { isAdmin } = useAuth();
	const [isLoadingMore, setIsLoadingMore] = useState(false);

	const {
		playlists,
		catalogTracks,
		serverAlbums,
		hasMoreAlbums,
		historyItems,
		isCatalogLoading,
		catalogError,
		recentlyPlayedIds,
	} = useLibraryState();
	const { openTrackUploader, loadMoreAlbums, refreshCatalog } = usePlayerActions();

	const shelfItems = useMemo(
		() => [...musicApi.getAlbums(serverAlbums), ...playlists],
		[serverAlbums, playlists],
	);

	const recentTracks = useMemo(() => {
		if (musicApi.isLiveMode) {
			const seen = new Set();
			const list = [];
			for (const entry of historyItems) {
				const track = entry?.track;
				if (!track?.id || seen.has(track.id)) continue;
				seen.add(track.id);
				list.push(track);
			}
			return list;
		}
		if (!recentlyPlayedIds.length) return [];
		const byId = new Map(catalogTracks.map((t) => [t.id, t]));
		return recentlyPlayedIds.map((id) => byId.get(id)).filter(Boolean);
	}, [historyItems, recentlyPlayedIds, catalogTracks]);

	const handleLoadMore = async () => {
		setIsLoadingMore(true);
		try {
			await loadMoreAlbums();
		} finally {
			setIsLoadingMore(false);
		}
	};

	return (
		<div className="main-page">
			<div className="page-scroll" ref={scrollRef}>
				<header className="page-header main-page-header">
					<div className="main-header-copy">
						<h1 className="page-title">Now Playing</h1>
						<p className="page-subtitle">Fresh releases & your rotation</p>
					</div>

					<button
						type="button"
						className="main-upload-btn"
						onClick={openTrackUploader}
						title="Upload local MP3 track"
					>
						<PlusIcon size={13} />
						<span>Add Track</span>
					</button>
				</header>

				{catalogError && (
					<div className="collection-empty-hint" role="alert">
						Не удалось загрузить каталог с сервера.{" "}
						<button type="button" className="btn-secondary-link" onClick={refreshCatalog}>
							Повторить
						</button>
					</div>
				)}

				{shelfItems.length > 0 && (
					<div className="Playlists" ref={playlistsRef} aria-label="Albums and playlists">
						{shelfItems.map((item) => (
							<MediaCard key={`${item.type}-${item.id}`} item={item} />
						))}
					</div>
				)}

				{musicApi.isLiveMode && hasMoreAlbums && (
					<div className="main-load-more">
						<button
							type="button"
							className="btn-secondary-link"
							disabled={isLoadingMore}
							onClick={handleLoadMore}
						>
							{isLoadingMore ? "Loading..." : "Load more releases"}
						</button>
					</div>
				)}

				<RecentlyPlayedRail tracks={recentTracks} />

				<h2 className="section-title">Tracks</h2>
				{isCatalogLoading && catalogTracks.length === 0 ? (
					<p className="collection-empty-hint">Loading catalog…</p>
				) : catalogTracks.length === 0 ? (
					<p className="collection-empty-hint">
						{musicApi.isLiveMode
							? isAdmin
								? <>Опубликованных релизов пока нет. Создайте и опубликуйте альбом в <Link to="/admin/albums" className="btn-secondary-link">Admin Studio</Link>.</>
								: "В каталоге пока нет опубликованных треков."
							: "В каталоге пока нет треков."}
					</p>
				) : (
					<TrackList tracks={catalogTracks} embedded ariaLabel="Library" />
				)}
			</div>
		</div>
	);
}

export default MainPage;
