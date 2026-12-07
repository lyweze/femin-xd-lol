// ============================================================================
// Медиатека пользователя (`LibraryPage`): альбомы/плейлисты, артисты и лайки
// ============================================================================
import { useMemo } from "react";
import { useOutletContext, useSearchParams } from "react-router-dom";
import { useLocalStorageStats } from "../../../hooks/useLocalStorageStats.js";
import { useVerticalScroll } from "../../../hooks/useVerticalScroll.js";
import { musicApi } from "../../../api/musicApi.js";
import { useLibraryState, usePlayerActions } from "../../../context/playerContexts.js";
import { formatBytes, formatTrackCount } from "../../../utils/format.js";
import ArtistCard from "../../shared/artist-card/ArtistCard.jsx";
import { PlusIcon } from "../../shared/icons/Icons.jsx";
import MediaCard from "../../shared/media-card/MediaCard.jsx";
import TrackList from "../../shared/track-list/TrackList.jsx";
import "./LibraryPage.css";

const FILTER_TABS = [
	{ id: "collections", label: "Albums & Playlists" },
	{ id: "artists", label: "Artists" },
	{ id: "liked", label: "Liked Tracks" },
	{ id: "uploads", label: "Uploads" },
];
const VALID_TAB_IDS = new Set(FILTER_TABS.map((tab) => tab.id));

function LibraryPage() {
	const [searchParams, setSearchParams] = useSearchParams();
	const rawTab = searchParams.get("tab") || "collections";
	const activeTab = VALID_TAB_IDS.has(rawTab) ? rawTab : "collections";
	const scrollRef = useVerticalScroll();
	const outletCtx = useOutletContext();

	const { likedIds, playlists, localTracks, catalogTracks } = useLibraryState();
	const { openTrackUploader } = usePlayerActions();

	const localTracksTrigger = useMemo(
		() =>
			`${localTracks.length}:${localTracks.reduce((sum, t) => sum + (t.audio_size_bytes || 0), 0)}`,
		[localTracks],
	);
	const {
		stats: storageStats,
		requestPersistence,
		isRequestingPersistence,
	} = useLocalStorageStats(localTracksTrigger, { enabled: activeTab === "uploads" });

	const storageUsagePercent = useMemo(() => {
		if (!storageStats?.originQuotaBytes || storageStats.originUsageBytes === null) {
			return null;
		}
		const pct = (storageStats.originUsageBytes / storageStats.originQuotaBytes) * 100;
		return Math.min(100, Math.max(pct > 0 ? 1 : 0, Math.round(pct * 10) / 10));
	}, [storageStats]);

	const collections = useMemo(() => {
		const favourites = musicApi.getPlaylist(
			"favourites",
			likedIds,
			playlists,
			catalogTracks,
		);
		return [favourites, ...musicApi.getAlbums(), ...playlists].filter(Boolean);
	}, [likedIds, playlists, catalogTracks]);

	const likedTracks = useMemo(() => {
		const likedSet = new Set(likedIds);
		return catalogTracks.filter((t) => likedSet.has(t.id));
	}, [likedIds, catalogTracks]);

	const artists = useMemo(
		() => musicApi.getArtists(catalogTracks),
		[catalogTracks],
	);

	const setTab = (tabId) => {
		setSearchParams(tabId === "collections" ? {} : { tab: tabId }, { replace: true });
	};

	return (
		<div className="library-page">
			<header className="page-header">
				<h1 className="page-title">Library</h1>

				<div className="filter-pills">
					<div className="filter-tabs" role="tablist" aria-label="Library filters">
						{FILTER_TABS.map((tab) => {
							const isActive = activeTab === tab.id;
							const countSuffix =
								tab.id === "liked"
									? ` (${likedTracks.length})`
									: tab.id === "uploads"
										? ` (${localTracks.length})`
										: "";

							return (
								<button
									key={tab.id}
									type="button"
									role="tab"
									aria-selected={isActive}
									className={`pill-btn ${isActive ? "is-active" : ""}`}
									onClick={() => setTab(tab.id)}
								>
									{tab.label}
									{countSuffix}
								</button>
							);
						})}
					</div>

					<div className="library-header-actions">
						<button
							type="button"
							className="pill-btn is-create"
							onClick={openTrackUploader}
						>
							<PlusIcon size={12} />
							<span>Add Track</span>
						</button>

						{activeTab === "collections" && outletCtx?.openCreatePlaylist && (
							<button
								type="button"
								className="pill-btn is-create"
								onClick={outletCtx.openCreatePlaylist}
							>
								<PlusIcon size={12} />
								<span>New Playlist</span>
							</button>
						)}
					</div>
				</div>
			</header>

			<div className="page-scroll" ref={scrollRef}>
				{/* Ключ по вкладке запускает плавное переключение содержимого */}
				<div key={activeTab} className="library-tab-panel">
					{activeTab === "collections" && (
						<div className="library-grid">
							{collections.map((item) => (
								<MediaCard
									key={`${item.type}-${item.id}`}
									item={item}
									fluid
								/>
							))}
						</div>
					)}

					{activeTab === "artists" && (
						<div className="artists-grid">
							{artists.map((artist) => (
								<ArtistCard key={artist.id} artist={artist} fluid />
							))}
						</div>
					)}

					{activeTab === "liked" &&
						(likedTracks.length === 0 ? (
							<p className="library-empty-hint">
								No liked tracks yet. Press ♥ next to any track to save it.
							</p>
						) : (
							<TrackList tracks={likedTracks} />
						))}

					{activeTab === "uploads" && (
						<div className="library-uploads-pane">
							{storageStats && (
								<div className="library-storage-bar">
									<div className="library-storage-meta">
										<span className="library-storage-primary">
											{formatTrackCount(storageStats.localTracksCount)} •{" "}
											{formatBytes(storageStats.localTracksBytes)}
										</span>
										{storageStats.availableBytes !== null && (
											<span className="library-storage-secondary">
												{formatBytes(storageStats.availableBytes)} free in browser
											</span>
										)}
										<span className="library-storage-status">
											{storageStats.persisted ? (
												<span
													className="library-storage-pill is-persisted"
													title="Браузер защитил локальные треки от автоматической очистки"
												>
													Persistent
												</span>
											) : (
												storageStats.canPersist && (
													<button
														type="button"
														className="library-storage-pill is-action"
														disabled={isRequestingPersistence}
														onClick={requestPersistence}
														title="Запросить у браузера защиту локальных треков от автоочистки"
													>
														{isRequestingPersistence
															? "Requesting..."
															: "Protect storage"}
													</button>
												)
											)}
										</span>
									</div>
									{storageUsagePercent !== null && (
										<div
											className="library-storage-track"
											role="progressbar"
											aria-label="Browser storage usage"
											aria-valuenow={Math.round(storageUsagePercent)}
											aria-valuemin={0}
											aria-valuemax={100}
										>
											<div
												className="library-storage-fill"
												style={{ width: `${storageUsagePercent}%` }}
											/>
										</div>
									)}
								</div>
							)}

							{localTracks.length === 0 ? (
								<div className="library-uploads-empty">
									<p className="library-empty-hint">
										No local tracks yet. Upload an MP3, WAV, M4A or FLAC with
										custom cover and optional lyrics.
									</p>
									<button
										type="button"
										className="library-upload-cta"
										onClick={openTrackUploader}
									>
										<PlusIcon size={13} />
										<span>Upload Track</span>
									</button>
								</div>
							) : (
								<TrackList tracks={localTracks} />
							)}
						</div>
					)}
				</div>
			</div>
		</div>
	);
}

export default LibraryPage;
