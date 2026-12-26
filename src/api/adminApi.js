// ============================================================================
// Клиент Femin. Admin API v1.0 (/admin/v1/*)
// Локальная разработка использует Go API. Статическая демоверсия сохраняет моки.
// ============================================================================
import { API_ORIGIN, IS_MOCK_ADMIN_MODE, buildQuery } from "./apiConfig.js";
import { authApi } from "./authApi.js";
import {
	ADMIN_FORBIDDEN_EVENT,
	AUTH_SESSION_EXPIRED_EVENT,
	ApiError,
	httpRequest,
} from "./httpClient.js";
import { emitCatalogChanged } from "../services/catalogSync.js";

export { API_ORIGIN, IS_MOCK_ADMIN_MODE, ADMIN_FORBIDDEN_EVENT };

export const SESSION_INVALID = AUTH_SESSION_EXPIRED_EVENT;
export const AdminApiError = ApiError;

const ADMIN_PREFIX = "/admin/v1";

/** Обратная совместимость для импортов `sessionApi` из `adminApi.js` */
export const sessionApi = authApi;

const CATALOG_MUTATION_EVENTS = {
	updateArtist: (args) => ({ scope: "artist", id: args[0], action: "update" }),
	deleteArtist: (args) => ({ scope: "artist", id: args[0], action: "delete" }),
	uploadArtistAvatar: (args) => ({ scope: "artist", id: args[0], action: "avatar" }),
	updateAlbum: (args) => ({ scope: "album", id: args[0], action: "update" }),
	deleteAlbum: (args) => ({ scope: "album", id: args[0], action: "delete" }),
	uploadAlbumCover: (args) => ({ scope: "album", id: args[0], action: "cover" }),
	setAlbumTrackOrder: (args) => ({ scope: "album", id: args[0], action: "track-order" }),
	publishAlbum: (args) => ({ scope: "album", id: args[0], action: "publish" }),
	unpublishAlbum: (args) => ({ scope: "album", id: args[0], action: "unpublish" }),
	createTrack: (_args, res) => ({ scope: "track", id: res?.track?.id ?? null, action: "create" }),
	updateTrack: (args) => ({ scope: "track", id: args[0], action: "update" }),
	deleteTrack: (args) => ({ scope: "track", id: args[0], action: "delete" }),
	putTrackLyrics: (args) => ({ scope: "lyrics", id: args[0], action: "put" }),
	deleteTrackLyrics: (args) => ({ scope: "lyrics", id: args[0], action: "delete" }),
};

function wrapWithCatalogSync(api, onCatalogChange) {
	return Object.fromEntries(
		Object.entries(api).map(([method, fn]) => {
			const buildEvent = CATALOG_MUTATION_EVENTS[method];
			if (!buildEvent) return [method, fn];
			return [
				method,
				async (...args) => {
					const res = await fn(...args);
					onCatalogChange?.(buildEvent(args, res));
					return res;
				},
			];
		}),
	);
}

/**
 * Создаёт клиент Admin API (`/admin/v1/*`) поверх переданного HTTP-транспорта.
 */
export function createAdminApi(
	request = httpRequest,
	{ onCatalogChange = emitCatalogChanged } = {},
) {
	const adminRequest = (path, options = {}) =>
		request(ADMIN_PREFIX, path, { ...options, isAdminScope: true });

	const rawApi = {
		// --- Артисты ---
		listArtists: (params) => adminRequest(`/artists${buildQuery(params)}`),
		getArtist: (artistId) => adminRequest(`/artists/${artistId}`),
		createArtist: (body) => adminRequest("/artists", { method: "POST", body }),
		updateArtist: (artistId, body) =>
			adminRequest(`/artists/${artistId}`, { method: "PATCH", body }),
		deleteArtist: (artistId) =>
			adminRequest(`/artists/${artistId}`, { method: "DELETE" }),
		uploadArtistAvatar: (artistId, file) =>
			adminRequest(`/artists/${artistId}/avatar`, { method: "PUT", body: file }),

		// --- Альбомы и публикация ---
		listAlbums: (params) => adminRequest(`/albums${buildQuery(params)}`),
		getAlbum: (albumId) => adminRequest(`/albums/${albumId}`),
		createAlbum: (body) => adminRequest("/albums", { method: "POST", body }),
		updateAlbum: (albumId, body) =>
			adminRequest(`/albums/${albumId}`, { method: "PATCH", body }),
		deleteAlbum: (albumId) =>
			adminRequest(`/albums/${albumId}`, { method: "DELETE" }),
		uploadAlbumCover: (albumId, file) =>
			adminRequest(`/albums/${albumId}/cover`, { method: "PUT", body: file }),
		setAlbumTrackOrder: (albumId, items) =>
			adminRequest(`/albums/${albumId}/track-order`, {
				method: "PUT",
				body: { items },
			}),
		publishAlbum: (albumId, publishedAt) =>
			adminRequest(`/albums/${albumId}/publish`, {
				method: "POST",
				body: publishedAt ? { published_at: publishedAt } : undefined,
			}),
		unpublishAlbum: (albumId) =>
			adminRequest(`/albums/${albumId}/unpublish`, { method: "POST" }),

		// --- Треки и аудио-загрузка ---
		listTracks: (params) => adminRequest(`/tracks${buildQuery(params)}`),
		getTrack: (trackId) => adminRequest(`/tracks/${trackId}`),
		createTrack: (body) => adminRequest("/tracks", { method: "POST", body }),
		updateTrack: (trackId, body) =>
			adminRequest(`/tracks/${trackId}`, { method: "PATCH", body }),
		deleteTrack: (trackId) =>
			adminRequest(`/tracks/${trackId}`, { method: "DELETE" }),
		uploadTrackAudio: (trackId, file) =>
			adminRequest(`/tracks/${trackId}/audio`, { method: "PUT", body: file }),
		reprocessTrack: (trackId) =>
			adminRequest(`/tracks/${trackId}/reprocess`, { method: "POST" }),

		// --- Тексты песен ---
		listTrackLyrics: (trackId) => adminRequest(`/tracks/${trackId}/lyrics`),
		putTrackLyrics: (trackId, language, body) =>
			adminRequest(`/tracks/${trackId}/lyrics/${encodeURIComponent(language)}`, {
				method: "PUT",
				body,
			}),
		deleteTrackLyrics: (trackId, language) =>
			adminRequest(`/tracks/${trackId}/lyrics/${encodeURIComponent(language)}`, {
				method: "DELETE",
			}),

		// --- Пользователи и роли ---
		listUsers: (params) => adminRequest(`/users${buildQuery(params)}`),
		createUser: (body) => adminRequest("/users", { method: "POST", body }),
		setUserRole: (userId, role) =>
			adminRequest(`/users/${userId}/role`, { method: "PUT", body: { role } }),
	};

	return wrapWithCatalogSync(rawApi, onCatalogChange);
}

const liveAdminApi = createAdminApi();

// Мок-адаптер загружается динамически и не попадает в сетевой трафик live-режима
let mockApiPromise = null;
function loadMockAdminApi() {
	if (!mockApiPromise) {
		mockApiPromise = import("./adminMockAdapter.js").then(({ createAdminMockApi }) =>
			wrapWithCatalogSync(createAdminMockApi(AdminApiError), emitCatalogChanged),
		);
	}
	return mockApiPromise;
}

const lazyMockAdminApi = Object.fromEntries(
	Object.keys(liveAdminApi).map((method) => [
		method,
		async (...args) => {
			const api = await loadMockAdminApi();
			return api[method](...args);
		},
	]),
);

/** Активный экземпляр Admin API (мок или боевой HTTP-клиент) */
export const adminApi = IS_MOCK_ADMIN_MODE ? lazyMockAdminApi : liveAdminApi;
