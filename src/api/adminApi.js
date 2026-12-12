// ============================================================================
// Клиент Femin. Admin API v1.0 (/admin/v1/*)
// Локальная разработка использует Go API. Статическая демоверсия сохраняет моки.
// ============================================================================

export const API_ORIGIN = import.meta.env?.VITE_API_ORIGIN ?? "";
const BASE_URL = `${API_ORIGIN}/admin/v1`;

/** Флаг активности встроенного OpenAPI-мока вместо реального HTTP-сервера */
export const IS_MOCK_ADMIN_MODE = (import.meta.env?.VITE_USE_MOCK_ADMIN ?? (import.meta.env?.DEV ? "false" : "true")) === "true";

export const SESSION_INVALID = "femin:admin-session-invalid";

const FALLBACK_MIME_BY_EXT = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
	flac: "audio/flac",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	m4a: "audio/mp4",
};

async function resolveBinaryContentType(file) {
	// Браузер определяет MIME по расширению. В том числе у обложек из public/temp
	// за .jpeg могут скрываться WebP и PNG. Читаем только сигнатуру.
	const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
	const signature = String.fromCharCode(...header);
	if (signature.startsWith("RIFF") && signature.slice(8) === "WEBP") return "image/webp";
	if (signature.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
	if (signature.startsWith("\xff\xd8\xff")) return "image/jpeg";

	if (file?.type && file.type !== "application/octet-stream") return file.type;
	const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
	return FALLBACK_MIME_BY_EXT[ext] || "application/octet-stream";
}

/**
 * Типизированная ошибка Admin API с HTTP-статусом и машинным кодом (например `CONFLICT`, `VALIDATION_ERROR`).
 */
export class AdminApiError extends Error {
	constructor(status, code, message) {
		super(message || code || `HTTP ${status}`);
		this.name = "AdminApiError";
		this.status = status;
		this.code = code;
	}
}

/** Сериализует объект фильтров в query-строку, отбрасывая пустые значения */
function buildQuery(params = {}) {
	const search = new URLSearchParams();
	Object.entries(params).forEach(([key, value]) => {
		if (value !== undefined && value !== null && value !== "") {
			search.set(key, String(value));
		}
	});
	const qs = search.toString();
	return qs ? `?${qs}` : "";
}

/**
 * Универсальный HTTP-транспорт для `/admin/v1/*` с поддержкой JSON и бинарных `Blob`/`File` загрузок.
 * Отправляет cookie-сессию через `credentials: "include"`.
 */
async function request(path, { method = "GET", body, headers = {}, session = false, signal } = {}) {
	const isBinary = body instanceof Blob || body instanceof File;
	const requestHeaders = { ...headers };

	if (isBinary) {
		requestHeaders["Content-Type"] = await resolveBinaryContentType(body);
	} else if (body !== undefined) {
		requestHeaders["Content-Type"] = "application/json";
	}

	const base = session ? `${API_ORIGIN}/api/v1` : BASE_URL;
	const response = await fetch(`${base}${path}`, {
		signal,
		method,
		credentials: "include",
		headers: requestHeaders,
		body: isBinary
			? body
			: body !== undefined
				? JSON.stringify(body)
				: undefined,
	});

	if (response.status === 204) {
		return null;
	}

	if (!response.ok) {
		if (!session && [401, 403].includes(response.status)) {
			window.dispatchEvent(new Event(SESSION_INVALID));
		}
		const data = await response.json().catch(() => ({}));
		throw new AdminApiError(response.status, data.code, data.message);
	}

	try {
		return await response.json();
	} catch {
		throw new AdminApiError(
			response.status,
			"INVALID_RESPONSE",
			"Сервер вернул некорректный JSON-ответ.",
		);
	}
}

export const sessionApi = {
	me: (signal) => request("/me", { session: true, signal }),
	login: (body) => request("/auth/login", { session: true, method: "POST", body }),
	logout: () => request("/auth/logout", { session: true, method: "POST" }),
};

const liveAdminApi = {
	// --- Артисты ---
	listArtists: (params) => request(`/artists${buildQuery(params)}`),
	getArtist: (artistId) => request(`/artists/${artistId}`),
	createArtist: (body) => request("/artists", { method: "POST", body }),
	updateArtist: (artistId, body) =>
		request(`/artists/${artistId}`, { method: "PATCH", body }),
	deleteArtist: (artistId) =>
		request(`/artists/${artistId}`, { method: "DELETE" }),
	uploadArtistAvatar: (artistId, file) =>
		request(`/artists/${artistId}/avatar`, { method: "PUT", body: file }),

	// --- Альбомы и публикация ---
	listAlbums: (params) => request(`/albums${buildQuery(params)}`),
	getAlbum: (albumId) => request(`/albums/${albumId}`),
	createAlbum: (body) => request("/albums", { method: "POST", body }),
	updateAlbum: (albumId, body) =>
		request(`/albums/${albumId}`, { method: "PATCH", body }),
	deleteAlbum: (albumId) => request(`/albums/${albumId}`, { method: "DELETE" }),
	uploadAlbumCover: (albumId, file) =>
		request(`/albums/${albumId}/cover`, { method: "PUT", body: file }),
	setAlbumTrackOrder: (albumId, items) =>
		request(`/albums/${albumId}/track-order`, {
			method: "PUT",
			body: { items },
		}),
	publishAlbum: (albumId, publishedAt) =>
		request(`/albums/${albumId}/publish`, {
			method: "POST",
			body: publishedAt ? { published_at: publishedAt } : undefined,
		}),
	unpublishAlbum: (albumId) =>
		request(`/albums/${albumId}/unpublish`, { method: "POST" }),

	// --- Треки и аудио-загрузка ---
	listTracks: (params) => request(`/tracks${buildQuery(params)}`),
	getTrack: (trackId) => request(`/tracks/${trackId}`),
	createTrack: (body) => request("/tracks", { method: "POST", body }),
	updateTrack: (trackId, body) =>
		request(`/tracks/${trackId}`, { method: "PATCH", body }),
	deleteTrack: (trackId) => request(`/tracks/${trackId}`, { method: "DELETE" }),
	uploadTrackAudio: (trackId, file) =>
		request(`/tracks/${trackId}/audio`, { method: "PUT", body: file }),
	reprocessTrack: (trackId) =>
		request(`/tracks/${trackId}/reprocess`, { method: "POST" }),

	// --- Тексты песен ---
	listTrackLyrics: (trackId) => request(`/tracks/${trackId}/lyrics`),
	putTrackLyrics: (trackId, language, body) =>
		request(`/tracks/${trackId}/lyrics/${encodeURIComponent(language)}`, {
			method: "PUT",
			body,
		}),
	deleteTrackLyrics: (trackId, language) =>
		request(`/tracks/${trackId}/lyrics/${encodeURIComponent(language)}`, {
			method: "DELETE",
		}),

	// --- Пользователи и роли ---
	listUsers: (params) => request(`/users${buildQuery(params)}`),
	createUser: (body) => request("/users", { method: "POST", body }),
	setUserRole: (userId, role) =>
		request(`/users/${userId}/role`, { method: "PUT", body: { role } }),
};

// Мок-адаптер загружается динамически и не попадает в сетевой трафик live-режима
let mockApiPromise = null;
function loadMockAdminApi() {
	if (!mockApiPromise) {
		mockApiPromise = import("./adminMockAdapter.js").then(({ createAdminMockApi }) =>
			createAdminMockApi(AdminApiError),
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
