// ============================================================================
// Клиентская прослойка каталога плеера (`musicApi`)
// Объединяет Live Go Public API (`/api/v1/*`), локальные загрузки (`IndexedDB`)
// и демо-каталог (`MOCK_*`) для автономной сборки.
// ============================================================================
import { IS_MOCK_API_MODE } from "./apiConfig.js";
import { playerApi } from "./playerApi.js";
import {
	MOCK_ALBUMS,
	MOCK_ARTISTS,
	MOCK_PLAYLISTS,
	MOCK_TRACKS,
	getAlbumById,
	getArtistById,
	getTracksByAlbumId,
	getTracksByPlaylist,
} from "../services/mockData.js";
import { getLocalTrackLyrics } from "../services/lyricsStorage.js";
import { getLocalTracksSnapshot } from "../services/localTracksStorage.js";

/** Объединяет загруженные пользователем треки и базовый каталог (демо или серверный) */
export function mergeCatalogTracks(
	localTracks = getLocalTracksSnapshot(),
	baseTracks = IS_MOCK_API_MODE ? MOCK_TRACKS : [],
) {
	if (!localTracks.length) return baseTracks;
	if (!baseTracks.length) return localTracks;
	return [...localTracks, ...baseTracks];
}

/** Собирает уникальных артистов из списка треков и альбомов (без дублей по `id`) */
export function collectArtistsFromCatalog(tracks = [], albums = [], knownArtists = []) {
	const map = new Map();

	for (const artist of knownArtists) {
		if (!artist?.id) continue;
		map.set(artist.id, artist);
	}

	for (const album of albums) {
		for (const artist of album?.artists ?? []) {
			if (!artist?.id || map.has(artist.id)) continue;
			map.set(artist.id, {
				id: artist.id,
				name: artist.name,
				bio: "",
				avatar: album.cover ?? null,
				accent: album.accent,
			});
		}
	}

	for (const track of tracks) {
		for (const artist of track?.artists ?? []) {
			if (!artist?.id || map.has(artist.id)) continue;
			map.set(artist.id, {
				id: artist.id,
				name: artist.name,
				bio: track.is_local ? "Local library artist uploaded on this device." : "",
				avatar: track.cover ?? null,
				accent: track.accent,
			});
		}
	}

	return Array.from(map.values());
}

/** Фильтрует локальные треки и пользовательские плейлисты по поисковой строке */
export function searchLocalCatalog(rawQuery, playlists = [], localTracks = []) {
	const q = String(rawQuery || "").trim().toLowerCase();
	if (!q) {
		return { artists: [], tracks: [], albums: [], playlists: [] };
	}

	const matchedTracks = localTracks.filter(
		(t) =>
			t.title?.toLowerCase().includes(q) ||
			(t.artists ?? []).some((a) => a.name?.toLowerCase().includes(q)),
	);
	const matchedPlaylists = playlists.filter((pl) =>
		pl.title?.toLowerCase().includes(q),
	);

	return {
		artists: collectArtistsFromCatalog(matchedTracks),
		tracks: matchedTracks,
		albums: [],
		playlists: matchedPlaylists,
	};
}

/**
 * Загружает витрину альбомов, треков и историю прослушиваний с Live API.
 */
export async function fetchLiveCatalogSnapshot({
	albumLimit = 20,
	hydrateAlbumLimit = 8,
	historyLimit = 20,
	signal,
} = {}) {
	const [albumsPage, historyPage] = await Promise.all([
		playerApi.listAlbums({ limit: albumLimit }, { signal }),
		playerApi.listHistory({ limit: historyLimit }, { signal }).catch((err) => {
			if (err?.status === 401 || signal?.aborted) throw err;
			return { items: [], next_cursor: null };
		}),
	]);

	const albums = albumsPage.items ?? [];
	const targetAlbums = albums.slice(0, hydrateAlbumLimit);
	const albumDetails = await Promise.allSettled(
		targetAlbums.map((al) => playerApi.getAlbum(al.id, { signal })),
	);

	const tracksById = new Map();
	for (const res of albumDetails) {
		if (res.status !== "fulfilled") continue;
		for (const track of res.value.tracks ?? []) {
			if (track?.id && !tracksById.has(track.id)) {
				tracksById.set(track.id, track);
			}
		}
	}

	for (const entry of historyPage.items ?? []) {
		if (entry?.track?.id && !tracksById.has(entry.track.id)) {
			tracksById.set(entry.track.id, entry.track);
		}
	}

	return {
		albums,
		albumsNextCursor: albumsPage.next_cursor ?? null,
		tracks: Array.from(tracksById.values()),
		historyItems: historyPage.items ?? [],
	};
}

/**
 * Публичный клиент каталога для пользовательской части плеера.
 */
export const musicApi = {
	isLiveMode: !IS_MOCK_API_MODE,

	/** Возвращает объединённый каталог (локальные загрузки + демо-треки в демо-режиме) */
	getCatalogTracks(serverTracks = []) {
		return mergeCatalogTracks(
			getLocalTracksSnapshot(),
			IS_MOCK_API_MODE ? MOCK_TRACKS : serverTracks,
		);
	},

	/** Возвращает все альбомы каталога (в Live-режиме берутся из серверного состояния) */
	getAlbums(serverAlbums = []) {
		return IS_MOCK_API_MODE ? MOCK_ALBUMS : serverAlbums;
	},

	/** Возвращает всех артистов каталога */
	getArtists(catalogTracks = null, serverAlbums = []) {
		const tracks = catalogTracks ?? this.getCatalogTracks();
		if (IS_MOCK_API_MODE) {
			return collectArtistsFromCatalog(
				tracks.filter((t) => t.is_local),
				MOCK_ALBUMS,
				MOCK_ARTISTS,
			);
		}
		return collectArtistsFromCatalog(tracks, serverAlbums);
	},

	/** Возвращает альбом с отсортированным треклистом (демо-режим) */
	getAlbum(albumId) {
		if (!IS_MOCK_API_MODE) return null;
		const album = getAlbumById(albumId);
		if (!album) return null;
		return {
			...album,
			tracks: getTracksByAlbumId(album.id),
		};
	},

	/** Загружает альбом и его треклист с сервера (Live-режим) */
	async fetchAlbum(albumId, { signal } = {}) {
		if (IS_MOCK_API_MODE) return this.getAlbum(albumId);
		try {
			const { album, tracks } = await playerApi.getAlbum(albumId, { signal });
			if (!album) return null;
			return { ...album, tracks };
		} catch (err) {
			if (err?.status === 404) return null;
			throw err;
		}
	},

	/**
	 * Возвращает плейлист из переданного списка (или динамический `favourites`
	 * на основе `likedIds`), разворачивая `track_ids` в массив объектов треков.
	 */
	getPlaylist(
		playlistId,
		likedIds = [],
		playlists = IS_MOCK_API_MODE ? MOCK_PLAYLISTS : [],
		catalogTracks = null,
	) {
		const allTracks = catalogTracks ?? this.getCatalogTracks();

		if (playlistId === "favourites") {
			const likedSet = new Set(likedIds);
			const tracks = allTracks.filter((t) => likedSet.has(t.id));
			return {
				id: "favourites",
				title: "Favourites",
				type: "playlist",
				description: "Tracks you marked with a heart across the catalog.",
				cover: null,
				track_count: tracks.length,
				tracks,
			};
		}

		const playlist = playlists.find((pl) => pl.id === playlistId) ?? null;
		if (!playlist) return null;
		const tracks = getTracksByPlaylist(playlist, allTracks);
		return {
			...playlist,
			track_count: tracks.length,
			tracks,
		};
	},

	/** Возвращает профиль артиста, его популярные треки и релизы (демо-режим) */
	getArtist(artistId, catalogTracks = null) {
		if (!IS_MOCK_API_MODE) return null;
		const allTracks = catalogTracks ?? this.getCatalogTracks();
		const artist =
			getArtistById(artistId) ??
			this.getArtists(allTracks).find((a) => a.id === artistId) ??
			null;
		if (!artist) return null;

		const topTracks = allTracks.filter((t) =>
			t.artists.some((a) => a.id === artist.id),
		);
		const albums = MOCK_ALBUMS.filter((al) =>
			al.artists.some((a) => a.id === artist.id),
		);
		return {
			...artist,
			topTracks,
			albums,
		};
	},

	/** Загружает профиль артиста, дискографию и треки с сервера (Live-режим) */
	async fetchArtist(artistId, { signal } = {}) {
		if (IS_MOCK_API_MODE) return this.getArtist(artistId);
		try {
			const [{ artist }, albumsPage] = await Promise.all([
				playerApi.getArtist(artistId, { signal }),
				playerApi.listArtistAlbums(artistId, { limit: 50 }, { signal }),
			]);
			if (!artist) return null;
			const albums = albumsPage.items ?? [];
			const details = await Promise.allSettled(
				albums.slice(0, 12).map((al) => playerApi.getAlbum(al.id, { signal })),
			);
			const tracksById = new Map();
			for (const res of details) {
				if (res.status !== "fulfilled") continue;
				for (const track of res.value.tracks ?? []) {
					if (!track?.id) continue;
					const involvesArtist = (track.artists ?? []).some((a) => a.id === artistId);
					if (involvesArtist && !tracksById.has(track.id)) {
						tracksById.set(track.id, track);
					}
				}
			}
			return {
				...artist,
				albums,
				topTracks: Array.from(tracksById.values()),
			};
		} catch (err) {
			if (err?.status === 404) return null;
			throw err;
		}
	},

	/** Выполняет поиск в демо-режиме */
	searchCatalog(rawQuery, playlists = MOCK_PLAYLISTS, catalogTracks = null) {
		const q = String(rawQuery || "").trim().toLowerCase();
		if (!q) {
			return { artists: [], tracks: [], albums: [], playlists: [] };
		}

		const allTracks = catalogTracks ?? this.getCatalogTracks();
		const allArtists = this.getArtists(allTracks);

		return {
			artists: allArtists.filter((a) => a.name.toLowerCase().includes(q)),
			tracks: allTracks.filter(
				(t) =>
					t.title.toLowerCase().includes(q) ||
					t.artists.some((a) => a.name.toLowerCase().includes(q)),
			),
			albums: (IS_MOCK_API_MODE ? MOCK_ALBUMS : []).filter(
				(al) =>
					al.title.toLowerCase().includes(q) ||
					al.artists.some((a) => a.name.toLowerCase().includes(q)),
			),
			playlists: playlists.filter((pl) => pl.title.toLowerCase().includes(q)),
		};
	},

	/** Выполняет серверный поиск + поиск по локальным трекам и плейлистам (Live-режим) */
	async searchCatalogLive(rawQuery, playlists = [], localTracks = [], { signal } = {}) {
		const q = String(rawQuery || "").trim();
		if (!q) {
			return { artists: [], tracks: [], albums: [], playlists: [] };
		}

		if (IS_MOCK_API_MODE) {
			return this.searchCatalog(q, playlists, mergeCatalogTracks(localTracks, MOCK_TRACKS));
		}

		const [serverRes, localRes] = await Promise.all([
			playerApi.search(q, { limit: 10, signal }),
			Promise.resolve(searchLocalCatalog(q, playlists, localTracks)),
		]);

		const trackIds = new Set(serverRes.tracks.map((t) => t.id));
		const artistIds = new Set(serverRes.artists.map((a) => a.id));

		return {
			artists: [
				...serverRes.artists,
				...localRes.artists.filter((a) => !artistIds.has(a.id)),
			],
			tracks: [
				...serverRes.tracks,
				...localRes.tracks.filter((t) => !trackIds.has(t.id)),
			],
			albums: serverRes.albums,
			playlists: localRes.playlists,
		};
	},

	/** Возвращает тексты песни из локального хранилища или папки temp */
	getTrackLyrics(trackId) {
		return getLocalTrackLyrics(trackId);
	},

	/** Лениво загружает текст песни с сервера (Live-режим) */
	async fetchTrackLyrics(trackId, language = null, { signal } = {}) {
		if (IS_MOCK_API_MODE) {
			const items = getLocalTrackLyrics(trackId);
			if (!language) return items[0] ?? null;
			return items.find((item) => item.language === language) ?? null;
		}
		return playerApi.getTrackLyrics(trackId, language, { signal });
	},
};
