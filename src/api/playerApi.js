// ============================================================================
// Клиент Femin. Public API v1.0 (`/api/v1/*`) и нормализаторы моделей для UI плеера
// Подключает реализованные теги `catalog` и `playback` (OpenAPI swagger.yaml).
// ============================================================================
import { API_ORIGIN, buildQuery, resolveApiUrl } from "./apiConfig.js";
import { httpRequest } from "./httpClient.js";

const PUBLIC_PREFIX = "/api/v1";
const DEFAULT_ACCENT = "#c56b4e";

/** Нормализует набор URL миниатюр (96 / 300 / 640 px) */
export function mapServerImage(image, apiOrigin = API_ORIGIN) {
	if (!image) return null;
	return {
		small_url: resolveApiUrl(image.small_url, apiOrigin),
		medium_url: resolveApiUrl(image.medium_url, apiOrigin),
		large_url: resolveApiUrl(image.large_url, apiOrigin),
	};
}

/** Преобразует `Artist` из OpenAPI в модель UI плеера */
export function mapServerArtist(artist, apiOrigin = API_ORIGIN) {
	if (!artist) return null;
	return {
		id: artist.id,
		name: artist.name,
		bio: artist.bio ?? "",
		avatar: mapServerImage(artist.avatar, apiOrigin),
		is_followed: Boolean(artist.is_followed),
		accent: DEFAULT_ACCENT,
	};
}

/** Преобразует `Album` из OpenAPI в модель UI плеера */
export function mapServerAlbum(album, apiOrigin = API_ORIGIN) {
	if (!album) return null;
	return {
		id: album.id,
		title: album.title,
		type: album.type,
		release_date: album.release_date ?? null,
		cover: mapServerImage(album.cover, apiOrigin),
		artists: Array.isArray(album.artists) ? album.artists : [],
		track_count: album.track_count ?? 0,
		is_liked: Boolean(album.is_liked),
		accent: DEFAULT_ACCENT,
	};
}

/** Преобразует вложенный `Track` из OpenAPI в плоский DTO для `TrackRow`, `FloatingPlayer` и `useAudioEngine` */
export function mapServerTrack(track, apiOrigin = API_ORIGIN) {
	if (!track) return null;
	const album = track.album ?? null;
	return {
		id: track.id,
		title: track.title,
		duration_ms: track.duration_ms ?? 0,
		disc_no: track.disc_no ?? 1,
		track_no: track.track_no ?? 1,
		explicit: Boolean(track.explicit),
		artists: Array.isArray(track.artists) ? track.artists : [],
		album_id: album?.id ?? track.album_id ?? null,
		album_title: album?.title ?? track.album_title ?? null,
		cover: mapServerImage(album?.cover ?? track.cover ?? null, apiOrigin),
		audio_url: resolveApiUrl(`${PUBLIC_PREFIX}/tracks/${track.id}/stream`, apiOrigin),
		is_liked: Boolean(track.is_liked),
		lyrics_languages: Array.isArray(track.lyrics_languages) ? track.lyrics_languages : [],
		accent: DEFAULT_ACCENT,
		is_local: false,
	};
}

/**
 * Создаёт клиент Public API (`catalog` + `playback`) поверх `httpRequest`.
 */
export function createPlayerApi(request = httpRequest, { apiOrigin = API_ORIGIN } = {}) {
	return {
		getStreamUrl(trackId) {
			return resolveApiUrl(`${PUBLIC_PREFIX}/tracks/${trackId}/stream`, apiOrigin);
		},

		async listAlbums(params = {}, { signal } = {}) {
			const data = await request(PUBLIC_PREFIX, `/albums${buildQuery(params)}`, { signal });
			return {
				items: (data?.items ?? []).map((item) => mapServerAlbum(item, apiOrigin)),
				next_cursor: data?.next_cursor ?? null,
			};
		},

		async getAlbum(albumId, { signal } = {}) {
			const data = await request(PUBLIC_PREFIX, `/albums/${albumId}`, { signal });
			return {
				album: mapServerAlbum(data?.album, apiOrigin),
				tracks: (data?.tracks ?? []).map((item) => mapServerTrack(item, apiOrigin)),
			};
		},

		async getArtist(artistId, { signal } = {}) {
			const data = await request(PUBLIC_PREFIX, `/artists/${artistId}`, { signal });
			return {
				artist: mapServerArtist(data?.artist, apiOrigin),
			};
		},

		async listArtistAlbums(artistId, params = {}, { signal } = {}) {
			const data = await request(
				PUBLIC_PREFIX,
				`/artists/${artistId}/albums${buildQuery(params)}`,
				{ signal },
			);
			return {
				items: (data?.items ?? []).map((item) => mapServerAlbum(item, apiOrigin)),
				next_cursor: data?.next_cursor ?? null,
			};
		},

		async getTrack(trackId, { signal } = {}) {
			const data = await request(PUBLIC_PREFIX, `/tracks/${trackId}`, { signal });
			return {
				track: mapServerTrack(data?.track, apiOrigin),
			};
		},

		async search(q, { limit = 10, signal } = {}) {
			const trimmed = String(q || "").trim();
			if (!trimmed) {
				return { tracks: [], albums: [], artists: [] };
			}
			const data = await request(
				PUBLIC_PREFIX,
				`/search${buildQuery({ q: trimmed, limit })}`,
				{ signal },
			);
			return {
				tracks: (data?.tracks ?? []).map((item) => mapServerTrack(item, apiOrigin)),
				albums: (data?.albums ?? []).map((item) => mapServerAlbum(item, apiOrigin)),
				artists: (data?.artists ?? []).map((item) => mapServerArtist(item, apiOrigin)),
			};
		},

		async getTrackLyrics(trackId, language = null, { signal } = {}) {
			try {
				const data = await request(
					PUBLIC_PREFIX,
					`/tracks/${trackId}/lyrics${buildQuery({ language })}`,
					{ signal },
				);
				return data?.lyrics ?? null;
			} catch (err) {
				if (err?.status === 404) return null;
				throw err;
			}
		},

		async recordPlay(trackId, msListened, { keepalive = false } = {}) {
			const safeMs = Math.max(0, Math.min(2_147_483_647, Math.trunc(Number(msListened) || 0)));
			return request(PUBLIC_PREFIX, `/tracks/${trackId}/plays`, {
				method: "POST",
				body: { ms_listened: safeMs },
				keepalive,
			});
		},

		async listHistory(params = {}, { signal } = {}) {
			const data = await request(PUBLIC_PREFIX, `/me/history${buildQuery(params)}`, { signal });
			return {
				items: (data?.items ?? []).map((entry) => ({
					played_at: entry.played_at,
					track: mapServerTrack(entry.track, apiOrigin),
				})),
				next_cursor: data?.next_cursor ?? null,
			};
		},
	};
}

export const playerApi = createPlayerApi();
