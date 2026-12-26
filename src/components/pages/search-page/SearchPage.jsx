// ============================================================================
// Страница поиска по каталогу (`SearchPage`)
// В Live-режиме обращается к `GET /api/v1/search` и дополняет локальными плейлистами/треками.
// ============================================================================
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useLiveResource } from "../../../hooks/useLiveResource.js";
import { useVerticalScroll } from "../../../hooks/useVerticalScroll.js";
import { useHorizontalScroll } from "../../../hooks/useHorizontalScroll.js";
import { useMediaQuery } from "../../../hooks/useMediaQuery.js";
import { musicApi } from "../../../api/musicApi.js";
import { useLibraryState } from "../../../context/playerContexts.js";
import ArtistCard from "../../shared/artist-card/ArtistCard.jsx";
import MediaCard from "../../shared/media-card/MediaCard.jsx";
import TrackList from "../../shared/track-list/TrackList.jsx";
import { SearchIcon } from "../../shared/icons/Icons.jsx";
import "./SearchPage.css";

const MAX_QUICK_FILTERS = 4;
const EMPTY_SEARCH_RESULTS = { artists: [], tracks: [], albums: [], playlists: [] };

/** Собирает быстрые фильтры из загруженного каталога (артисты, альбомы, треки) */
function buildQuickFilters(catalogTracks, serverAlbums) {
	const seen = new Set();
	const items = [];
	const push = (label) => {
		const clean = String(label || "").trim();
		const key = clean.toLowerCase();
		if (!clean || key === "unknown artist" || seen.has(key)) return;
		seen.add(key);
		items.push({ label: clean, query: clean });
	};

	for (const album of musicApi.getAlbums(serverAlbums)) {
		if (items.length >= MAX_QUICK_FILTERS) break;
		push(album.title);
	}
	for (const artist of musicApi.getArtists(catalogTracks, serverAlbums)) {
		if (items.length >= MAX_QUICK_FILTERS) break;
		push(artist.name);
	}
	for (const track of catalogTracks) {
		if (items.length >= MAX_QUICK_FILTERS) break;
		push(track.title);
	}
	return items;
}

function SearchPage() {
	const isMobile = useMediaQuery("(max-width: 768px)");
	const [searchParams, setSearchParams] = useSearchParams();
	const urlQuery = searchParams.get("q") ?? "";
	const [inputState, setInputState] = useState({ synced: urlQuery, value: urlQuery });
	const query = inputState.synced === urlQuery ? inputState.value : urlQuery;
	const deferredQuery = useDeferredValue(query.trim());
	const urlSyncTimerRef = useRef(null);

	useEffect(() => {
		return () => clearTimeout(urlSyncTimerRef.current);
	}, []);

	const scrollRef = useVerticalScroll();
	const artistsRef = useHorizontalScroll();
	const releasesRef = useHorizontalScroll();
	const {
		playlists,
		localTracks,
		catalogTracks,
		serverAlbums,
		historyItems,
		recentlyPlayedIds,
	} = useLibraryState();

	const quickFilters = useMemo(
		() => buildQuickFilters(catalogTracks, serverAlbums),
		[catalogTracks, serverAlbums],
	);

	const recentTracks = useMemo(() => {
		if (musicApi.isLiveMode && historyItems.length > 0) {
			const seen = new Set();
			const list = [];
			for (const entry of historyItems) {
				if (entry?.track?.id && !seen.has(entry.track.id)) {
					seen.add(entry.track.id);
					list.push(entry.track);
				}
				if (list.length >= 6) break;
			}
			if (list.length > 0) return list;
		}
		if (recentlyPlayedIds.length > 0) {
			const byId = new Map(catalogTracks.map((t) => [t.id, t]));
			const resolved = recentlyPlayedIds
				.map((id) => byId.get(id))
				.filter(Boolean)
				.slice(0, 6);
			if (resolved.length > 0) return resolved;
		}
		return catalogTracks.slice(0, 6);
	}, [historyItems, recentlyPlayedIds, catalogTracks]);

	const fetchLiveSearch = useCallback(
		(signal) =>
			musicApi.searchCatalogLive(deferredQuery, playlists, localTracks, { signal }),
		[deferredQuery, playlists, localTracks],
	);
	const {
		data: liveSearchResults,
		error: liveSearchError,
		isLoading: isSearching,
	} = useLiveResource(deferredQuery || null, fetchLiveSearch, {
		enabled: musicApi.isLiveMode && Boolean(deferredQuery),
		initialData: EMPTY_SEARCH_RESULTS,
	});

	const demoResults = useMemo(
		() =>
			musicApi.isLiveMode
				? null
				: musicApi.searchCatalog(deferredQuery, playlists, catalogTracks),
		[deferredQuery, playlists, catalogTracks],
	);

	const results = musicApi.isLiveMode ? liveSearchResults : demoResults;
	const searchError = musicApi.isLiveMode ? liveSearchError : null;

	const collections = useMemo(
		() => [...results.albums, ...results.playlists],
		[results.albums, results.playlists],
	);

	const hasAnyResult =
		results.artists.length > 0 ||
		results.tracks.length > 0 ||
		collections.length > 0;

	const updateQuery = (next, { immediate = false } = {}) => {
		clearTimeout(urlSyncTimerRef.current);
		if (immediate) {
			setInputState({ synced: next, value: next });
			setSearchParams(next ? { q: next } : {}, { replace: true });
			return;
		}
		setInputState({ synced: urlQuery, value: next });
		urlSyncTimerRef.current = setTimeout(() => {
			setSearchParams(next ? { q: next } : {}, { replace: true });
		}, 180);
	};

	return (
		<div className="search-page">
			<header className="page-header">
				<h1 className="page-title">Search</h1>

				<div className="search-bar">
					<SearchIcon className="search-icon" />

					{/* На мобильных отключаем autoFocus, чтобы не вызывать клавиатуру при открытии вкладки */}
					<input
						type="text"
						className="search-input"
						placeholder="Artists, tracks, albums, playlists..."
						value={query}
						onChange={(e) => updateQuery(e.target.value)}
						autoFocus={!isMobile}
					/>

					{query && (
						<button
							type="button"
							className="search-clear"
							onClick={() => updateQuery("", { immediate: true })}
							aria-label="Clear search"
						>
							×
						</button>
					)}
				</div>
			</header>

			<div className="page-scroll" ref={scrollRef}>
				{!deferredQuery ? (
					<>
						{quickFilters.length > 0 && (
							<section className="search-section">
								<h2 className="section-title">Quick Filters</h2>
								<div className="moods-grid">
									{quickFilters.map((mood) => (
										<button
											key={mood.label}
											type="button"
											className="mood-card"
											onClick={() => updateQuery(mood.query, { immediate: true })}
										>
											<span>{mood.label}</span>
										</button>
									))}
								</div>
							</section>
						)}

						<section className="search-section">
							<h2 className="section-title">Recent Tracks</h2>
							{recentTracks.length > 0 ? (
								<TrackList tracks={recentTracks} queueTracks={catalogTracks} />
							) : (
								<p className="search-empty">Начните вводить запрос, чтобы найти треки и альбомы.</p>
							)}
						</section>
					</>
				) : isSearching ? (
					<p className="search-empty">Searching…</p>
				) : searchError ? (
					<p className="search-empty">Search unavailable right now.</p>
				) : !hasAnyResult ? (
					<p className="search-empty">Nothing found for «{deferredQuery}»</p>
				) : (
					<>
						{results.artists.length > 0 && (
							<section className="search-section">
								<h2 className="section-title">Artists</h2>
								<div className="Playlists" ref={artistsRef}>
									{results.artists.map((artist) => (
										<ArtistCard key={artist.id} artist={artist} />
									))}
								</div>
							</section>
						)}

						{results.tracks.length > 0 && (
							<section className="search-section">
								<h2 className="section-title">Tracks</h2>
								<TrackList tracks={results.tracks} />
							</section>
						)}

						{collections.length > 0 && (
							<section className="search-section">
								<h2 className="section-title">Albums & Playlists</h2>
								<div className="Playlists" ref={releasesRef}>
									{collections.map((item) => (
										<MediaCard
											key={`${item.type}-${item.id}`}
											item={item}
											compact
										/>
									))}
								</div>
							</section>
						)}
					</>
				)}
			</div>
		</div>
	);
}

export default SearchPage;
