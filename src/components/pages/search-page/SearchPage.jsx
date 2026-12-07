// ============================================================================
// Страница поиска по каталогу (`SearchPage`)
// Использует useDeferredValue, чтобы ввод текста не тормозил на больших списках.
// ============================================================================
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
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

/** Собирает быстрые фильтры из реального каталога (артисты, альбомы, треки) */
function buildQuickFilters(catalogTracks) {
	const seen = new Set();
	const items = [];
	const push = (label) => {
		const clean = String(label || "").trim();
		const key = clean.toLowerCase();
		if (!clean || key === "unknown artist" || seen.has(key)) return;
		seen.add(key);
		items.push({ label: clean, query: clean });
	};

	for (const album of musicApi.getAlbums()) {
		if (items.length >= MAX_QUICK_FILTERS) break;
		push(album.title);
	}
	for (const artist of musicApi.getArtists(catalogTracks)) {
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
	const { playlists, catalogTracks, recentlyPlayedIds } = useLibraryState();

	const quickFilters = useMemo(() => buildQuickFilters(catalogTracks), [catalogTracks]);
	const recentTracks = useMemo(() => {
		if (recentlyPlayedIds.length > 0) {
			const byId = new Map(catalogTracks.map((t) => [t.id, t]));
			const resolved = recentlyPlayedIds
				.map((id) => byId.get(id))
				.filter(Boolean)
				.slice(0, 6);
			if (resolved.length > 0) return resolved;
		}
		return catalogTracks.slice(0, 6);
	}, [recentlyPlayedIds, catalogTracks]);

	const results = useMemo(
		() => musicApi.searchCatalog(deferredQuery, playlists, catalogTracks),
		[deferredQuery, playlists, catalogTracks],
	);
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
							<TrackList tracks={recentTracks} queueTracks={catalogTracks} />
						</section>
					</>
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
