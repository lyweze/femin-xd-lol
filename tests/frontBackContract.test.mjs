// ============================================================================
// Контрактные E2E-тесты общения фронтенда и OpenAPI-совместимого бэкенда
// Поднимает реальный TCP HTTP-сервер с cookie-сессиями (`femin_session`),
// контрактами Auth + Admin API (`/admin/v1/*`) + Public API (`/api/v1/*`),
// бинарным Range-стримингом и проверяет полный жизненный цикл Admin <-> Player.
// ============================================================================
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import http from "node:http";
import { after, before, describe, it } from "node:test";
import { URL } from "node:url";

import {
	buildQuery,
	resolveApiUrl,
} from "../src/api/apiConfig.js";
import {
	ApiError,
	createHttpClient,
	resolveBinaryContentType,
} from "../src/api/httpClient.js";
import { createAuthApi } from "../src/api/authApi.js";
import { createAdminApi } from "../src/api/adminApi.js";
import {
	createPlayerApi,
	mapServerAlbum,
	mapServerArtist,
	mapServerImage,
	mapServerTrack,
} from "../src/api/playerApi.js";
import {
	emitCatalogChanged,
	subscribeCatalogChanges,
} from "../src/services/catalogSync.js";
import {
	createPlayReporter,
	mergeServerLyricsEntry,
	reconcileQueueWithServerTracks,
	removeUnavailableServerTracks,
} from "../src/context/playerServerSync.js";
import {
	getRecentStorageKey,
	getSessionStorageKey,
} from "../src/context/playerSession.js";
import {
	buildInitialLyricsLines,
	computeNextTrackNumber,
	getAlbumPublicationStatus,
	sortAlbumTracks,
} from "../src/admin/utils/albumHelpers.js";

const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const WEBP_HEADER = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 ", "latin1");
const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const FLAC_HEADER = Buffer.from("fLaC\x00\x00\x00\x22\x10\x00\x10\x00", "latin1");
const WAV_HEADER = Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt ", "latin1");
const MP4_HEADER = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);
const MP3_SYNC_HEADER = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
const MP3_SAMPLE_BODY = Buffer.concat([
	Buffer.from("ID3\x03\x00\x00\x00\x00\x00\x00", "latin1"),
	Buffer.from("FEMIN_MP3_STREAM_PAYLOAD_DATA_0123456789_ABCDEFGHIJKLMNOPQRSTUVWXYZ"),
]);

/** Создаёт браузероподобный `fetch` с cookie jar и проверкой `credentials: "include"` */
function createCookieFetch() {
	let sessionCookie = null;
	const capturedCalls = [];

	const fetchWithCookies = async (url, init = {}) => {
		capturedCalls.push({
			url: String(url),
			method: init.method || "GET",
			credentials: init.credentials,
			keepalive: Boolean(init.keepalive),
			headers: { ...(init.headers || {}) },
		});
		const headers = new Headers(init.headers || {});
		if (init.credentials === "include" && sessionCookie) {
			headers.set("cookie", `femin_session=${sessionCookie}`);
		}
		const res = await fetch(url, { ...init, headers });
		const setCookie = res.headers.get("set-cookie");
		if (setCookie) {
			const match = setCookie.match(/femin_session=([^;]*)/);
			if (match) {
				sessionCookie = match[1] || null;
			}
		}
		return res;
	};

	return {
		fetchWithCookies,
		capturedCalls,
		getCookie: () => sessionCookie,
		clearCookie: () => {
			sessionCookie = null;
		},
	};
}

/** Создаёт минимальный stateful HTTP-сервер, воспроизводящий OpenAPI-контракты Go-бэкенда */
function createContractServer() {
	const state = {
		users: new Map(),
		usersByEmail: new Map(),
		sessions: new Map(),
		artists: new Map(),
		albums: new Map(),
		tracks: new Map(),
		lyricsByTrack: new Map(),
		audioPayloads: new Map(),
		history: [],
	};

	// Сид-администратор для первичного входа в Admin Studio
	const adminId = randomUUID();
	const adminUser = {
		id: adminId,
		email: "admin@femin.local",
		username: "admin",
		password: "supersecretpassword",
		role: "admin",
		created_at: new Date().toISOString(),
	};
	state.users.set(adminId, adminUser);
	state.usersByEmail.set(adminUser.email, adminUser);

	const json = (res, status, payload, extraHeaders = {}) => {
		const body = payload === null ? null : JSON.stringify(payload);
		res.writeHead(status, {
			...(body !== null ? { "Content-Type": "application/json" } : {}),
			...extraHeaders,
		});
		res.end(body ?? undefined);
	};

	const readRawBody = (req) =>
		new Promise((resolve, reject) => {
			const chunks = [];
			req.on("data", (chunk) => chunks.push(chunk));
			req.on("end", () => resolve(Buffer.concat(chunks)));
			req.on("error", reject);
		});

	const readJsonBody = async (req) => {
		const buf = await readRawBody(req);
		if (!buf.length) return null;
		return JSON.parse(buf.toString("utf8"));
	};

	const parseSessionUser = (req) => {
		const cookie = req.headers.cookie || "";
		const match = cookie.match(/femin_session=([^;]+)/);
		if (!match) return null;
		const token = match[1];
		const userId = state.sessions.get(token);
		if (!userId) return null;
		return { token, user: state.users.get(userId) || null };
	};

	const publicUserDto = (user) => ({
		id: user.id,
		email: user.email,
		username: user.username,
		role: user.role,
		created_at: user.created_at,
	});

	const buildImageSet = (id) =>
		id
			? {
					small_url: `/api/v1/images/${id}/small`,
					medium_url: `/api/v1/images/${id}/medium`,
					large_url: `/api/v1/images/${id}/large`,
				}
			: null;

	const isPublishedAlbum = (album) =>
		Boolean(album?.published_at && new Date(album.published_at).getTime() <= Date.now());

	const serializeAdminAlbum = (album) => ({
		id: album.id,
		title: album.title,
		type: album.type,
		release_date: album.release_date ?? null,
		label: null,
		cover: buildImageSet(album.coverId),
		published_at: album.published_at ?? null,
		artists: album.artistIds
			.map((id) => state.artists.get(id))
			.filter(Boolean)
			.map((a) => ({ id: a.id, name: a.name })),
		track_count: Array.from(state.tracks.values()).filter((t) => t.album_id === album.id).length,
		created_at: album.created_at,
	});

	const serializePublicAlbum = (album) => ({
		id: album.id,
		title: album.title,
		type: album.type,
		release_date: album.release_date ?? null,
		label: null,
		cover: buildImageSet(album.coverId),
		artists: album.artistIds
			.map((id) => state.artists.get(id))
			.filter(Boolean)
			.map((a) => ({ id: a.id, name: a.name })),
		track_count: Array.from(state.tracks.values()).filter((t) => t.album_id === album.id).length,
		is_liked: false,
	});

	const serializeAdminTrack = (track) => {
		const langMap = state.lyricsByTrack.get(track.id);
		return {
			id: track.id,
			album_id: track.album_id,
			title: track.title,
			duration_ms: track.duration_ms,
			disc_no: track.disc_no,
			track_no: track.track_no,
			explicit: track.explicit,
			status: track.status,
			error_message: track.error_message ?? null,
			artists: track.artists.map((entry) => ({
				id: entry.artist_id,
				name: state.artists.get(entry.artist_id)?.name ?? "Unknown",
				role: entry.role,
			})),
			lyrics_languages: langMap ? Array.from(langMap.keys()) : [],
			created_at: track.created_at,
		};
	};

	const serializePublicTrack = (track) => {
		const album = state.albums.get(track.album_id);
		const langMap = state.lyricsByTrack.get(track.id);
		return {
			id: track.id,
			title: track.title,
			duration_ms: track.duration_ms,
			disc_no: track.disc_no,
			track_no: track.track_no,
			explicit: track.explicit,
			artists: track.artists.map((entry) => ({
				id: entry.artist_id,
				name: state.artists.get(entry.artist_id)?.name ?? "Unknown",
				role: entry.role,
			})),
			album: album
				? {
						id: album.id,
						title: album.title,
						cover: buildImageSet(album.coverId),
					}
				: null,
			is_liked: false,
			lyrics_languages: langMap ? Array.from(langMap.keys()) : [],
		};
	};

	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url, "http://127.0.0.1");
		const { pathname, searchParams } = url;
		const method = req.method || "GET";

		try {
			// -------------------- Auth --------------------
			if (pathname === "/api/v1/auth/register" && method === "POST") {
				const body = await readJsonBody(req);
				const email = String(body?.email || "").trim().toLowerCase();
				const username = String(body?.username || "").trim();
				const password = String(body?.password || "");
				if (!email.includes("@") || username.length < 3 || password.length < 8) {
					return json(res, 422, { code: "VALIDATION_ERROR", message: "invalid registration data" });
				}
				if (state.usersByEmail.has(email)) {
					return json(res, 409, { code: "EMAIL_TAKEN", message: "email already registered" });
				}
				const user = {
					id: randomUUID(),
					email,
					username,
					password,
					role: "user",
					created_at: new Date().toISOString(),
				};
				state.users.set(user.id, user);
				state.usersByEmail.set(email, user);
				const token = randomUUID();
				state.sessions.set(token, user.id);
				return json(
					res,
					201,
					{ user: publicUserDto(user) },
					{ "Set-Cookie": `femin_session=${token}; Path=/; HttpOnly; SameSite=Lax` },
				);
			}

			if (pathname === "/api/v1/auth/login" && method === "POST") {
				const body = await readJsonBody(req);
				const email = String(body?.email || "").trim().toLowerCase();
				const user = state.usersByEmail.get(email);
				if (!user || user.password !== body?.password) {
					return json(res, 401, { code: "INVALID_CREDENTIALS", message: "invalid email or password" });
				}
				const token = randomUUID();
				state.sessions.set(token, user.id);
				return json(
					res,
					200,
					{ user: publicUserDto(user) },
					{ "Set-Cookie": `femin_session=${token}; Path=/; HttpOnly; SameSite=Lax` },
				);
			}

			const session = parseSessionUser(req);
			if (!session?.user) {
				return json(res, 401, { code: "UNAUTHORIZED", message: "authentication required" });
			}

			if (pathname === "/api/v1/me" && method === "GET") {
				return json(res, 200, { user: publicUserDto(session.user) });
			}

			if (pathname === "/api/v1/auth/logout" && method === "POST") {
				state.sessions.delete(session.token);
				return json(res, 204, null, {
					"Set-Cookie": "femin_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
				});
			}

			if (pathname === "/api/v1/auth/logout-all" && method === "POST") {
				for (const [token, uid] of state.sessions.entries()) {
					if (uid === session.user.id) state.sessions.delete(token);
				}
				return json(res, 204, null, {
					"Set-Cookie": "femin_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax",
				});
			}

			// -------------------- Admin Scope Guard --------------------
			if (pathname.startsWith("/admin/v1/")) {
				if (session.user.role !== "admin") {
					return json(res, 403, { code: "FORBIDDEN", message: "admin role required" });
				}

				if (pathname === "/admin/v1/artists" && method === "POST") {
					const body = await readJsonBody(req);
					const artist = {
						id: randomUUID(),
						name: body.name,
						bio: body.bio ?? "",
						avatarId: null,
						created_at: new Date().toISOString(),
					};
					state.artists.set(artist.id, artist);
					return json(res, 201, {
						artist: { ...artist, avatar: null },
					});
				}

				let m = pathname.match(/^\/admin\/v1\/artists\/([^/]+)$/);
				if (m && method === "PATCH") {
					const artist = state.artists.get(m[1]);
					if (!artist) return json(res, 404, { code: "NOT_FOUND" });
					const body = await readJsonBody(req);
					if (body.name !== undefined) artist.name = body.name;
					if (body.bio !== undefined) artist.bio = body.bio;
					return json(res, 200, {
						artist: {
							id: artist.id,
							name: artist.name,
							bio: artist.bio,
							avatar: buildImageSet(artist.avatarId),
							created_at: artist.created_at,
						},
					});
				}

				if (m && method === "DELETE") {
					const artist = state.artists.get(m[1]);
					if (!artist) return json(res, 404, { code: "NOT_FOUND" });
					const hasAlbums = Array.from(state.albums.values()).some((al) => al.artistIds.includes(artist.id));
					if (hasAlbums) {
						return json(res, 409, { code: "CONFLICT", message: "artist still has albums" });
					}
					state.artists.delete(artist.id);
					return json(res, 204, null);
				}

				m = pathname.match(/^\/admin\/v1\/artists\/([^/]+)\/avatar$/);
				if (m && method === "PUT") {
					const artist = state.artists.get(m[1]);
					if (!artist) return json(res, 404, { code: "NOT_FOUND" });
					const buf = await readRawBody(req);
					const ct = req.headers["content-type"] || "";
					if (!["image/png", "image/jpeg", "image/webp"].includes(ct) || buf.length < 4) {
						return json(res, 415, { code: "UNSUPPORTED_MEDIA_TYPE", message: "invalid image type" });
					}
					artist.avatarId = randomUUID();
					return json(res, 200, {
						artist: {
							id: artist.id,
							name: artist.name,
							bio: artist.bio,
							avatar: buildImageSet(artist.avatarId),
							created_at: artist.created_at,
						},
					});
				}

				if (pathname === "/admin/v1/albums" && method === "POST") {
					const body = await readJsonBody(req);
					if (!body?.title || !Array.isArray(body?.artist_ids) || !body.artist_ids.length) {
						return json(res, 422, { code: "VALIDATION_ERROR", message: "title and artist_ids required" });
					}
					const album = {
						id: randomUUID(),
						title: body.title,
						type: body.type,
						release_date: body.release_date ?? null,
						artistIds: body.artist_ids,
						coverId: null,
						published_at: null,
						created_at: new Date().toISOString(),
					};
					state.albums.set(album.id, album);
					return json(res, 201, { album: serializeAdminAlbum(album) });
				}

				m = pathname.match(/^\/admin\/v1\/albums\/([^/]+)$/);
				if (m && method === "GET") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					const tracks = sortAlbumTracks(
						Array.from(state.tracks.values())
							.filter((t) => t.album_id === album.id)
							.map(serializeAdminTrack),
					);
					return json(res, 200, { album: serializeAdminAlbum(album), tracks });
				}

				if (m && method === "PATCH") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					const body = await readJsonBody(req);
					if (body.title !== undefined) album.title = body.title;
					if (body.type !== undefined) album.type = body.type;
					if (body.release_date !== undefined) album.release_date = body.release_date;
					if (body.artist_ids !== undefined) album.artistIds = body.artist_ids;
					return json(res, 200, { album: serializeAdminAlbum(album) });
				}

				if (m && method === "DELETE") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					for (const [tid, tr] of state.tracks.entries()) {
						if (tr.album_id === album.id) state.tracks.delete(tid);
					}
					state.albums.delete(album.id);
					return json(res, 204, null);
				}

				m = pathname.match(/^\/admin\/v1\/albums\/([^/]+)\/cover$/);
				if (m && method === "PUT") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					const ct = req.headers["content-type"] || "";
					const buf = await readRawBody(req);
					if (!["image/png", "image/jpeg", "image/webp"].includes(ct) || buf.length < 4) {
						return json(res, 415, { code: "UNSUPPORTED_MEDIA_TYPE", message: "unsupported cover mime" });
					}
					album.coverId = randomUUID();
					return json(res, 200, { album: serializeAdminAlbum(album) });
				}

				m = pathname.match(/^\/admin\/v1\/albums\/([^/]+)\/track-order$/);
				if (m && method === "PUT") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					const body = await readJsonBody(req);
					const albumTracks = Array.from(state.tracks.values()).filter((t) => t.album_id === album.id);
					if (!Array.isArray(body?.items) || body.items.length !== albumTracks.length) {
						return json(res, 422, { code: "VALIDATION_ERROR", message: "all album tracks must be listed" });
					}
					for (const item of body.items) {
						const tr = state.tracks.get(item.track_id);
						if (!tr || tr.album_id !== album.id) {
							return json(res, 422, { code: "VALIDATION_ERROR", message: "track mismatch" });
						}
						tr.disc_no = item.disc_no;
						tr.track_no = item.track_no;
					}
					return json(res, 200, {
						album: serializeAdminAlbum(album),
						tracks: sortAlbumTracks(albumTracks.map(serializeAdminTrack)),
					});
				}

				m = pathname.match(/^\/admin\/v1\/albums\/([^/]+)\/publish$/);
				if (m && method === "POST") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					const body = await readJsonBody(req);
					const albumTracks = Array.from(state.tracks.values()).filter((t) => t.album_id === album.id);
					if (!album.coverId || albumTracks.length === 0 || albumTracks.some((t) => t.status !== "ready")) {
						return json(res, 409, {
							code: "CONFLICT",
							message: "album requires cover, >=1 track and all tracks ready",
						});
					}
					album.published_at = body?.published_at || new Date().toISOString();
					return json(res, 200, { album: serializeAdminAlbum(album) });
				}

				m = pathname.match(/^\/admin\/v1\/albums\/([^/]+)\/unpublish$/);
				if (m && method === "POST") {
					const album = state.albums.get(m[1]);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					album.published_at = null;
					return json(res, 200, { album: serializeAdminAlbum(album) });
				}

				if (pathname === "/admin/v1/tracks" && method === "POST") {
					const body = await readJsonBody(req);
					const album = state.albums.get(body?.album_id);
					if (!album) return json(res, 404, { code: "NOT_FOUND" });
					const discNo = body.disc_no ?? 1;
					const duplicate = Array.from(state.tracks.values()).find(
						(t) => t.album_id === album.id && t.disc_no === discNo && t.track_no === body.track_no,
					);
					if (duplicate) {
						return json(res, 409, { code: "CONFLICT", message: "duplicate (disc_no, track_no)" });
					}
					const track = {
						id: randomUUID(),
						album_id: album.id,
						title: body.title,
						duration_ms: 0,
						disc_no: discNo,
						track_no: body.track_no,
						explicit: Boolean(body.explicit),
						status: "draft",
						error_message: null,
						artists: body.artists,
						created_at: new Date().toISOString(),
					};
					state.tracks.set(track.id, track);
					return json(res, 201, { track: serializeAdminTrack(track) });
				}

				m = pathname.match(/^\/admin\/v1\/tracks\/([^/]+)\/audio$/);
				if (m && method === "PUT") {
					const track = state.tracks.get(m[1]);
					if (!track) return json(res, 404, { code: "NOT_FOUND" });
					const album = state.albums.get(track.album_id);
					if (album?.published_at || track.status === "processing") {
						return json(res, 409, { code: "CONFLICT", message: "track processing or album published" });
					}
					const ct = req.headers["content-type"] || "";
					const buf = await readRawBody(req);
					if (!["audio/mpeg", "audio/flac", "audio/wav", "audio/mp4"].includes(ct)) {
						return json(res, 415, { code: "UNSUPPORTED_MEDIA_TYPE", message: `bad audio ct: ${ct}` });
					}
					state.audioPayloads.set(track.id, buf);
					// Имитация быстрого завершения фоновой обработки воркера
					track.status = "processing";
					setTimeout(() => {
						const cur = state.tracks.get(track.id);
						if (cur && cur.status === "processing") {
							cur.status = "ready";
							cur.duration_ms = 192000;
						}
					}, 25);
					return json(res, 202, { track: serializeAdminTrack(track) });
				}

				m = pathname.match(/^\/admin\/v1\/tracks\/([^/]+)\/reprocess$/);
				if (m && method === "POST") {
					const track = state.tracks.get(m[1]);
					if (!track) return json(res, 404, { code: "NOT_FOUND" });
					const album = state.albums.get(track.album_id);
					if (album?.published_at) {
						return json(res, 409, { code: "CONFLICT", message: "album is published" });
					}
					track.status = "processing";
					return json(res, 202, { track: serializeAdminTrack(track) });
				}

				m = pathname.match(/^\/admin\/v1\/tracks\/([^/]+)$/);
				if (m && method === "GET") {
					const track = state.tracks.get(m[1]);
					if (!track) return json(res, 404, { code: "NOT_FOUND" });
					return json(res, 200, { track: serializeAdminTrack(track) });
				}

				if (m && method === "PATCH") {
					const track = state.tracks.get(m[1]);
					if (!track) return json(res, 404, { code: "NOT_FOUND" });
					const body = await readJsonBody(req);
					if (body.title !== undefined) track.title = body.title;
					if (body.explicit !== undefined) track.explicit = Boolean(body.explicit);
					return json(res, 200, { track: serializeAdminTrack(track) });
				}

				if (m && method === "DELETE") {
					if (!state.tracks.delete(m[1])) return json(res, 404, { code: "NOT_FOUND" });
					state.audioPayloads.delete(m[1]);
					state.lyricsByTrack.delete(m[1]);
					return json(res, 204, null);
				}

				m = pathname.match(/^\/admin\/v1\/tracks\/([^/]+)\/lyrics$/);
				if (m && method === "GET") {
					const track = state.tracks.get(m[1]);
					if (!track) return json(res, 404, { code: "NOT_FOUND" });
					const langMap = state.lyricsByTrack.get(track.id);
					return json(res, 200, { items: langMap ? Array.from(langMap.values()) : [] });
				}

				m = pathname.match(/^\/admin\/v1\/tracks\/([^/]+)\/lyrics\/([^/]+)$/);
				if (m && method === "PUT") {
					const track = state.tracks.get(m[1]);
					if (!track) return json(res, 404, { code: "NOT_FOUND" });
					const lang = decodeURIComponent(m[2]);
					const body = await readJsonBody(req);
					if (typeof body?.synced !== "boolean" || !Array.isArray(body?.lines)) {
						return json(res, 422, { code: "VALIDATION_ERROR", message: "invalid lyrics payload" });
					}
					const entry = {
						language: lang,
						synced: body.synced,
						offset_ms: body.offset_ms ?? 0,
						source: body.source ?? "manual",
						lines: body.lines,
						updated_at: new Date().toISOString(),
					};
					let langMap = state.lyricsByTrack.get(track.id);
					if (!langMap) {
						langMap = new Map();
						state.lyricsByTrack.set(track.id, langMap);
					}
					langMap.set(lang, entry);
					return json(res, 200, { lyrics: entry });
				}

				if (m && method === "DELETE") {
					const langMap = state.lyricsByTrack.get(m[1]);
					const lang = decodeURIComponent(m[2]);
					if (!langMap || !langMap.delete(lang)) {
						return json(res, 404, { code: "NOT_FOUND" });
					}
					return json(res, 204, null);
				}

				if (pathname === "/admin/v1/users" && method === "GET") {
					return json(res, 200, {
						items: Array.from(state.users.values()).map(publicUserDto),
						next_cursor: null,
					});
				}

				if (pathname === "/admin/v1/users" && method === "POST") {
					const body = await readJsonBody(req);
					const email = String(body?.email || "").trim().toLowerCase();
					if (state.usersByEmail.has(email)) {
						return json(res, 409, { code: "EMAIL_TAKEN", message: "duplicate email" });
					}
					const user = {
						id: randomUUID(),
						email,
						username: body.username,
						password: body.password,
						role: body.role || "user",
						created_at: new Date().toISOString(),
					};
					state.users.set(user.id, user);
					state.usersByEmail.set(email, user);
					return json(res, 201, { user: publicUserDto(user) });
				}

				m = pathname.match(/^\/admin\/v1\/users\/([^/]+)\/role$/);
				if (m && method === "PUT") {
					const target = state.users.get(m[1]);
					if (!target) return json(res, 404, { code: "NOT_FOUND" });
					const body = await readJsonBody(req);
					if (target.id === session.user.id && body?.role !== "admin") {
						return json(res, 409, { code: "CONFLICT", message: "cannot demote self" });
					}
					target.role = body.role;
					return json(res, 200, { user: publicUserDto(target) });
				}

				return json(res, 404, { code: "NOT_FOUND" });
			}

			// -------------------- Public Catalog & Playback --------------------
			if (pathname === "/api/v1/albums" && method === "GET") {
				const items = Array.from(state.albums.values())
					.filter(isPublishedAlbum)
					.map(serializePublicAlbum);
				return json(res, 200, { items, next_cursor: null });
			}

			let m = pathname.match(/^\/api\/v1\/albums\/([^/]+)$/);
			if (m && method === "GET") {
				const album = state.albums.get(m[1]);
				if (!album || !isPublishedAlbum(album)) return json(res, 404, { code: "NOT_FOUND" });
				const tracks = sortAlbumTracks(
					Array.from(state.tracks.values())
						.filter((t) => t.album_id === album.id)
						.map(serializePublicTrack),
				);
				return json(res, 200, { album: serializePublicAlbum(album), tracks });
			}

			m = pathname.match(/^\/api\/v1\/artists\/([^/]+)$/);
			if (m && method === "GET") {
				const artist = state.artists.get(m[1]);
				if (!artist) return json(res, 404, { code: "NOT_FOUND" });
				return json(res, 200, {
					artist: {
						id: artist.id,
						name: artist.name,
						bio: artist.bio,
						avatar: buildImageSet(artist.avatarId),
						is_followed: false,
					},
				});
			}

			m = pathname.match(/^\/api\/v1\/artists\/([^/]+)\/albums$/);
			if (m && method === "GET") {
				const artist = state.artists.get(m[1]);
				if (!artist) return json(res, 404, { code: "NOT_FOUND" });
				const items = Array.from(state.albums.values())
					.filter((al) => isPublishedAlbum(al) && al.artistIds.includes(artist.id))
					.map(serializePublicAlbum);
				return json(res, 200, { items, next_cursor: null });
			}

			m = pathname.match(/^\/api\/v1\/tracks\/([^/]+)$/);
			if (m && method === "GET") {
				const track = state.tracks.get(m[1]);
				const album = track ? state.albums.get(track.album_id) : null;
				if (!track || !isPublishedAlbum(album)) return json(res, 404, { code: "NOT_FOUND" });
				return json(res, 200, { track: serializePublicTrack(track) });
			}

			if (pathname === "/api/v1/search" && method === "GET") {
				const q = (searchParams.get("q") || "").trim().toLowerCase();
				if (!q) return json(res, 422, { code: "VALIDATION_ERROR", message: "q is required" });
				const albums = Array.from(state.albums.values()).filter(
					(al) => isPublishedAlbum(al) && al.title.toLowerCase().includes(q),
				);
				const tracks = Array.from(state.tracks.values()).filter((tr) => {
					const al = state.albums.get(tr.album_id);
					return isPublishedAlbum(al) && tr.title.toLowerCase().includes(q);
				});
				const artists = Array.from(state.artists.values()).filter((ar) =>
					ar.name.toLowerCase().includes(q),
				);
				return json(res, 200, {
					albums: albums.map(serializePublicAlbum),
					tracks: tracks.map(serializePublicTrack),
					artists: artists.map((ar) => ({
						id: ar.id,
						name: ar.name,
						bio: ar.bio,
						avatar: buildImageSet(ar.avatarId),
						is_followed: false,
					})),
				});
			}

			m = pathname.match(/^\/api\/v1\/tracks\/([^/]+)\/stream$/);
			if (m && method === "GET") {
				const track = state.tracks.get(m[1]);
				const album = track ? state.albums.get(track.album_id) : null;
				const payload = track ? state.audioPayloads.get(track.id) : null;
				if (!track || track.status !== "ready" || !isPublishedAlbum(album) || !payload) {
					return json(res, 404, { code: "NOT_FOUND" });
				}
				const rangeHeader = req.headers.range;
				if (rangeHeader) {
					const match = rangeHeader.match(/bytes=(\d+)-(\d*)/);
					if (match) {
						const start = Number(match[1]);
						const end = match[2] ? Math.min(payload.length - 1, Number(match[2])) : payload.length - 1;
						const slice = payload.subarray(start, end + 1);
						res.writeHead(206, {
							"Content-Type": "audio/mpeg",
							"Content-Range": `bytes ${start}-${end}/${payload.length}`,
							"Accept-Ranges": "bytes",
							"Cache-Control": "private, no-store",
							"Content-Length": String(slice.length),
						});
						return res.end(slice);
					}
				}
				res.writeHead(200, {
					"Content-Type": "audio/mpeg",
					"Accept-Ranges": "bytes",
					"Cache-Control": "private, no-store",
					"Content-Length": String(payload.length),
				});
				return res.end(payload);
			}

			m = pathname.match(/^\/api\/v1\/tracks\/([^/]+)\/lyrics$/);
			if (m && method === "GET") {
				const track = state.tracks.get(m[1]);
				const album = track ? state.albums.get(track.album_id) : null;
				const langMap = state.lyricsByTrack.get(m[1]);
				if (!track || !isPublishedAlbum(album) || !langMap || langMap.size === 0) {
					return json(res, 404, { code: "NOT_FOUND" });
				}
				const reqLang = searchParams.get("language");
				const chosen = (reqLang && langMap.get(reqLang)) || Array.from(langMap.values())[0];
				return json(res, 200, { lyrics: chosen });
			}

			m = pathname.match(/^\/api\/v1\/tracks\/([^/]+)\/plays$/);
			if (m && method === "POST") {
				const track = state.tracks.get(m[1]);
				const album = track ? state.albums.get(track.album_id) : null;
				if (!track || !isPublishedAlbum(album)) return json(res, 404, { code: "NOT_FOUND" });
				const body = await readJsonBody(req);
				if (typeof body?.ms_listened !== "number" || body.ms_listened < 0) {
					return json(res, 422, { code: "VALIDATION_ERROR", message: "invalid ms_listened" });
				}
				state.history.unshift({
					userId: session.user.id,
					played_at: new Date().toISOString(),
					trackId: track.id,
				});
				return json(res, 204, null);
			}

			if (pathname === "/api/v1/me/history" && method === "GET") {
				const items = state.history
					.filter((h) => h.userId === session.user.id)
					.map((h) => {
						const track = state.tracks.get(h.trackId);
						return track ? { played_at: h.played_at, track: serializePublicTrack(track) } : null;
					})
					.filter(Boolean);
				return json(res, 200, { items, next_cursor: null });
			}

			return json(res, 404, { code: "NOT_FOUND" });
		} catch (err) {
			return json(res, 500, { code: "INTERNAL_ERROR", message: err.message });
		}
	});

	return {
		state,
		listen: () =>
			new Promise((resolve) => {
				server.listen(0, "127.0.0.1", () => {
					const addr = server.address();
					resolve(`http://127.0.0.1:${addr.port}`);
				});
			}),
		close: () =>
			new Promise((resolve) => {
				server.close(() => resolve());
				server.closeAllConnections?.();
			}),
	};
}

describe("frontBackContract E2E", () => {
	let backend;
	let apiOrigin;

	before(async () => {
		backend = createContractServer();
		apiOrigin = await backend.listen();
	});

	after(async () => {
		await backend.close();
	});

	it("определяет бинарный Content-Type по магическим байтам даже при неверном расширении файла", async () => {
		assert.equal(await resolveBinaryContentType(new File([PNG_HEADER], "cover.bin")), "image/png");
		assert.equal(await resolveBinaryContentType(new File([WEBP_HEADER], "avatar.dat")), "image/webp");
		assert.equal(await resolveBinaryContentType(new File([JPEG_HEADER], "photo.unknown")), "image/jpeg");
		assert.equal(await resolveBinaryContentType(new File([FLAC_HEADER], "master.bin")), "audio/flac");
		assert.equal(await resolveBinaryContentType(new File([WAV_HEADER], "pcm.bin")), "audio/wav");
		assert.equal(await resolveBinaryContentType(new File([MP4_HEADER], "track.bin")), "audio/mp4");
		assert.equal(await resolveBinaryContentType(new File([MP3_SYNC_HEADER], "raw.bin")), "audio/mpeg");
	});

	it("проходит полный цикл: Auth (401/403 split), Admin Studio (upload + worker + lyrics words + publish), Player API (Range stream + plays + history + unpublish 404)", async () => {
		const jar = createCookieFetch();
		const sessionExpiredEvents = [];
		const adminForbiddenEvents = [];
		const catalogEvents = [];

		const unsubscribe = subscribeCatalogChanges((detail) => catalogEvents.push(detail));

		const request = createHttpClient({
			apiOrigin,
			fetchImpl: jar.fetchWithCookies,
			onSessionExpired: (detail) => sessionExpiredEvents.push(detail),
			onAdminForbidden: (detail) => adminForbiddenEvents.push(detail),
		});

		const authApi = createAuthApi(request);
		const adminApi = createAdminApi(request, { onCatalogChange: emitCatalogChanged });
		const playerApi = createPlayerApi(request, { apiOrigin });

		try {
			// 1. Гость получает 401 на /me (suppressAuthEvent=true) и 401 с событием на /api/v1/albums
			await assert.rejects(
				() => authApi.me(),
				(err) => err instanceof ApiError && err.status === 401 && err.code === "UNAUTHORIZED",
			);
			assert.equal(sessionExpiredEvents.length, 0);

			await assert.rejects(
				() => playerApi.listAlbums(),
				(err) => err instanceof ApiError && err.status === 401,
			);
			assert.equal(sessionExpiredEvents.length, 1);

			// 2. Регистрация обычного слушателя: сессия плеера работает, но /admin/v1/* отдаёт 403 без сброса сессии плеера!
			const reg = await authApi.register({
				email: "listener@femin.local",
				username: "listener_one",
				password: "password123",
			});
			assert.equal(reg.user.role, "user");
			assert.ok(jar.getCookie());

			const listenerMe = await authApi.me();
			assert.equal(listenerMe.user.email, "listener@femin.local");

			await assert.rejects(
				() => adminApi.listUsers(),
				(err) => err instanceof ApiError && err.status === 403 && err.code === "FORBIDDEN",
			);
			assert.equal(adminForbiddenEvents.length, 1);
			assert.equal(sessionExpiredEvents.length, 1, "403 не должен вызывать auth session expired");

			// 3. Logout + Login администратора
			await authApi.logout();
			assert.equal(jar.getCookie(), null);

			const loginRes = await authApi.login({
				email: "admin@femin.local",
				password: "supersecretpassword",
			});
			assert.equal(loginRes.user.role, "admin");

			// Проверка credentials: "include" на всех HTTP-запросах
			assert.ok(jar.capturedCalls.every((c) => c.credentials === "include"));

			// 4. Создание артиста и загрузка аватара по сигнатуре байт
			const { artist } = await adminApi.createArtist({ name: "Matte Artist", bio: "Ambient" });
			const avatarRes = await adminApi.uploadArtistAvatar(
				artist.id,
				new File([WEBP_HEADER], "wrong-ext.txt", { type: "application/octet-stream" }),
			);
			assert.match(avatarRes.artist.avatar.medium_url, /^\/api\/v1\/images\/.+\/medium$/);

			// Попытка загрузить мусор вместо картинки -> 415
			await assert.rejects(
				() =>
					adminApi.uploadArtistAvatar(
						artist.id,
						new Blob([Buffer.from("NOT_AN_IMAGE")], { type: "application/octet-stream" }),
					),
				(err) => err instanceof ApiError && err.status === 415,
			);

			// 5. Создание альбома (label: null), попытка publish без обложки/треков -> 409 CONFLICT
			const { album } = await adminApi.createAlbum({
				title: "Obsidian Waves",
				type: "album",
				release_date: "2026-04-01",
				artist_ids: [artist.id],
			});
			assert.equal(album.label, null);

			await assert.rejects(
				() => adminApi.publishAlbum(album.id),
				(err) => err instanceof ApiError && err.status === 409 && err.code === "CONFLICT",
			);

			// Обложка с расширением .bin распознаётся по PNG-сигнатуре
			const coverRes = await adminApi.uploadAlbumCover(
				album.id,
				new File([PNG_HEADER], "cover.bin", { type: "application/octet-stream" }),
			);
			assert.ok(coverRes.album.cover.large_url);

			// 6. Добавление двух треков + проверка 409 на дубликат track_no
			const t1Res = await adminApi.createTrack({
				album_id: album.id,
				title: "Night Signal",
				disc_no: 1,
				track_no: 1,
				explicit: false,
				artists: [{ artist_id: artist.id, role: "main" }],
			});
			const t2Res = await adminApi.createTrack({
				album_id: album.id,
				title: "Static Dawn",
				disc_no: 1,
				track_no: 2,
				explicit: true,
				artists: [{ artist_id: artist.id, role: "main" }],
			});

			await assert.rejects(
				() =>
					adminApi.createTrack({
						album_id: album.id,
						title: "Duplicate Slot",
						disc_no: 1,
						track_no: 2,
						artists: [{ artist_id: artist.id, role: "main" }],
					}),
				(err) => err instanceof ApiError && err.status === 409,
			);

			// 7. Загрузка аудио (202 processing -> ready) и проверка 409 при повторной загрузке
			const up1 = await adminApi.uploadTrackAudio(
				t1Res.track.id,
				new File([MP3_SAMPLE_BODY], "track1.mp3"),
			);
			assert.equal(up1.track.status, "processing");
			await assert.rejects(
				() => adminApi.uploadTrackAudio(t1Res.track.id, new File([MP3_SAMPLE_BODY], "dup.mp3")),
				(err) => err instanceof ApiError && err.status === 409,
			);

			await adminApi.uploadTrackAudio(t2Res.track.id, new File([MP3_SAMPLE_BODY], "track2.mp3"));

			// Ждём завершения обработки воркером
			await new Promise((r) => setTimeout(r, 60));
			const ready1 = await adminApi.getTrack(t1Res.track.id);
			const ready2 = await adminApi.getTrack(t2Res.track.id);
			assert.equal(ready1.track.status, "ready");
			assert.equal(ready2.track.status, "ready");
			assert.equal(ready1.track.duration_ms, 192000);

			// 8. Reorder треков
			const reordered = await adminApi.setAlbumTrackOrder(album.id, [
				{ track_id: t2Res.track.id, disc_no: 1, track_no: 1 },
				{ track_id: t1Res.track.id, disc_no: 1, track_no: 2 },
			]);
			assert.deepEqual(
				reordered.tracks.map((t) => [t.id, t.track_no]),
				[
					[t2Res.track.id, 1],
					[t1Res.track.id, 2],
				],
			);

			// 9. Караоке lyrics со словами (`words`) сохраняются и возвращаются в Public API
			const karaokeWords = [
				{ start_ms: 1000, end_ms: 1500, text: "Night" },
				{ start_ms: 1550, end_ms: 2100, text: "signal" },
			];
			const savedLyrics = await adminApi.putTrackLyrics(t1Res.track.id, "en", {
				synced: true,
				offset_ms: -100,
				source: "manual",
				lines: [{ start_ms: 1000, end_ms: 2100, text: "Night signal", words: karaokeWords }],
			});
			assert.deepEqual(savedLyrics.lyrics.lines[0].words, karaokeWords);

			// Пока альбом не опубликован — в Public Catalog и Stream его нет (404)!
			const draftList = await playerApi.listAlbums();
			assert.equal(draftList.items.length, 0);
			await assert.rejects(
				() => playerApi.getTrack(t1Res.track.id),
				(err) => err instanceof ApiError && err.status === 404,
			);

			// 10. Публикация на будущее (`scheduled`) тоже скрыта в Public API
			const futureIso = new Date(Date.now() + 86_400_000).toISOString();
			await adminApi.publishAlbum(album.id, futureIso);
			assert.equal((await playerApi.listAlbums()).items.length, 0);

			// 11. Мгновенная публикация -> появляется в витрине, поиске, стриминге и тексте
			await adminApi.publishAlbum(album.id);
			assert.ok(catalogEvents.some((e) => e.scope === "album" && e.action === "publish"));

			// Reprocess запрещён, пока альбом опубликован (409)
			await assert.rejects(
				() => adminApi.reprocessTrack(t1Res.track.id),
				(err) => err instanceof ApiError && err.status === 409,
			);

			const publicAlbums = await playerApi.listAlbums();
			assert.equal(publicAlbums.items.length, 1);
			assert.equal(publicAlbums.items[0].title, "Obsidian Waves");
			assert.ok(publicAlbums.items[0].cover.large_url.startsWith(apiOrigin));

			const albumDetail = await playerApi.getAlbum(album.id);
			assert.equal(albumDetail.tracks.length, 2);
			assert.equal(albumDetail.tracks[0].title, "Static Dawn");
			assert.equal(albumDetail.tracks[1].album_title, "Obsidian Waves");
			assert.equal(albumDetail.tracks[1].is_local, false);
			assert.equal(
				albumDetail.tracks[1].audio_url,
				`${apiOrigin}/api/v1/tracks/${t1Res.track.id}/stream`,
			);

			const artistProfile = await playerApi.getArtist(artist.id);
			assert.equal(artistProfile.artist.name, "Matte Artist");
			const artistAlbums = await playerApi.listArtistAlbums(artist.id);
			assert.equal(artistAlbums.items.length, 1);

			const searchRes = await playerApi.search("Night");
			assert.equal(searchRes.tracks.length, 1);
			assert.equal(searchRes.tracks[0].id, t1Res.track.id);

			const adminLyricsList = await adminApi.listTrackLyrics(t1Res.track.id);
			assert.equal(adminLyricsList.items.length, 1);

			const publicLyrics = await playerApi.getTrackLyrics(t1Res.track.id, "en");
			assert.equal(publicLyrics.offset_ms, -100);
			assert.deepEqual(publicLyrics.lines[0].words, karaokeWords);

			const noLyrics = await playerApi.getTrackLyrics(t2Res.track.id, "en");
			assert.equal(noLyrics, null, "404 по тексту должен возвращать null без исключения");

			await adminApi.deleteTrackLyrics(t1Res.track.id, "en");
			assert.equal(await playerApi.getTrackLyrics(t1Res.track.id, "en"), null);

			// 12. Реальный Range-запрос к /stream (206 Partial Content)
			const streamRes = await jar.fetchWithCookies(playerApi.getStreamUrl(t1Res.track.id), {
				credentials: "include",
				headers: { Range: "bytes=0-9" },
			});
			assert.equal(streamRes.status, 206);
			assert.equal(streamRes.headers.get("accept-ranges"), "bytes");
			assert.equal(streamRes.headers.get("cache-control"), "private, no-store");
			const partial = Buffer.from(await streamRes.arrayBuffer());
			assert.equal(partial.toString("latin1"), "ID3\x03\x00\x00\x00\x00\x00\x00");

			// 13. RecordPlay + History
			const playRes = await playerApi.recordPlay(t1Res.track.id, 45_123, { keepalive: true });
			assert.equal(playRes, null); // 204 No Content
			assert.equal(jar.capturedCalls.at(-1).keepalive, true);

			const history = await playerApi.listHistory();
			assert.equal(history.items.length, 1);
			assert.equal(history.items[0].track.id, t1Res.track.id);

			// 14. Защита от снятия роли admin с самого себя (409) + createUser + обновление сущностей
			await assert.rejects(
				() => adminApi.setUserRole(loginRes.user.id, "user"),
				(err) => err instanceof ApiError && err.status === 409,
			);
			const createdUser = await adminApi.createUser({
				email: "editor@femin.local",
				username: "studio_editor",
				password: "password123",
				role: "user",
			});
			assert.equal(createdUser.user.role, "user");

			await adminApi.updateArtist(artist.id, { name: "Matte Artist Updated" });
			await adminApi.updateAlbum(album.id, { title: "Obsidian Waves Remastered" });
			await adminApi.updateTrack(t2Res.track.id, { explicit: false });

			// 15. Unpublish убирает альбом и stream -> 404
			await adminApi.unpublishAlbum(album.id);
			assert.ok(catalogEvents.some((e) => e.scope === "album" && e.action === "unpublish"));
			assert.equal((await playerApi.listAlbums()).items.length, 0);

			const afterUnpublishStream = await jar.fetchWithCookies(
				playerApi.getStreamUrl(t1Res.track.id),
				{ credentials: "include" },
			);
			assert.equal(afterUnpublishStream.status, 404);

			// 16. Удаление трека / защита удаления артиста с альбомами (409) -> удаление альбома -> удаление артиста (204)
			await adminApi.deleteTrack(t2Res.track.id);
			await assert.rejects(
				() => adminApi.deleteArtist(artist.id),
				(err) => err instanceof ApiError && err.status === 409,
			);
			await adminApi.deleteAlbum(album.id);
			await adminApi.deleteArtist(artist.id);

			// 17. LogoutAll отзывает все сессии -> следующий запрос даёт 401
			await authApi.logoutAll();
			await assert.rejects(
				() => authApi.me(),
				(err) => err instanceof ApiError && err.status === 401,
			);
		} finally {
			unsubscribe();
		}
	});
});

describe("playerServerSync, helpers & url mapping", () => {
	it("buildQuery, resolveApiUrl и мапперы playerApi корректно нормализуют вложенные DTO сервера", () => {
		assert.equal(buildQuery({ q: "abc", limit: 10, cursor: null, empty: "" }), "?q=abc&limit=10");
		assert.equal(resolveApiUrl("/api/v1/images/1/medium", "https://api.example.com/"), "https://api.example.com/api/v1/images/1/medium");
		assert.equal(resolveApiUrl("blob:http://localhost/123", "https://api.example.com"), "blob:http://localhost/123");

		const img = mapServerImage(
			{
				small_url: "/api/v1/images/1/small",
				medium_url: "/api/v1/images/1/medium",
				large_url: "/api/v1/images/1/large",
			},
			"http://localhost:8080",
		);
		assert.equal(img.small_url, "http://localhost:8080/api/v1/images/1/small");

		const artist = mapServerArtist({ id: "a1", name: "Nova", bio: null, avatar: null }, "http://localhost:8080");
		assert.equal(artist.bio, "");
		assert.equal(artist.is_followed, false);

		const album = mapServerAlbum({
			id: "al1",
			title: "EP 1",
			type: "ep",
			artists: [{ id: "a1", name: "Nova" }],
			track_count: 3,
		});
		assert.equal(album.release_date, null);
		assert.equal(album.track_count, 3);

		const track = mapServerTrack(
			{
				id: "tr1",
				title: "Intro",
				duration_ms: 91000,
				disc_no: 1,
				track_no: 1,
				explicit: true,
				artists: [{ id: "a1", name: "Nova", role: "main" }],
				album: {
					id: "al1",
					title: "EP 1",
					cover: { small_url: "/s", medium_url: "/m", large_url: "/l" },
				},
				lyrics_languages: ["ru", "en"],
			},
			"http://localhost:8080",
		);
		assert.equal(track.album_id, "al1");
		assert.equal(track.album_title, "EP 1");
		assert.equal(track.audio_url, "http://localhost:8080/api/v1/tracks/tr1/stream");
		assert.deepEqual(track.lyrics_languages, ["ru", "en"]);
	});

	it("createPlayReporter учитывает время, не шлёт дубли и поддерживает repeat + pagehide keepalive", () => {
		const reported = [];
		const reporter = createPlayReporter({
			minPlayMs: 1000,
			onReport: (trackId, msListened, opts) => reported.push({ trackId, msListened, opts }),
		});

		// Слишком короткое прослушивание (< 1000 мс) не отправляется
		reporter.syncPlayback({ trackId: "t1", isLocal: false, isPlaying: true, nowMs: 1000 });
		reporter.syncPlayback({ trackId: "t1", isLocal: false, isPlaying: false, nowMs: 1500 });
		assert.equal(reporter.flush({ nowMs: 1600 }), false);
		assert.equal(reported.length, 0);

		// Пауза + дослушивание суммируют время и отправляются ровно 1 раз при переключении трека
		reporter.syncPlayback({ trackId: "t1", isLocal: false, isPlaying: true, nowMs: 2000 });
		reporter.syncPlayback({ trackId: "t2", isLocal: false, isPlaying: true, nowMs: 3200 });
		assert.deepEqual(reported, [{ trackId: "t1", msListened: 1700, opts: { keepalive: false } }]);

		// t2 переключается на локальный трек (t2 >= 1000ms фиксируется), а сам локальный трек не репортится
		reporter.syncPlayback({ trackId: "local-1", isLocal: true, isPlaying: true, nowMs: 5000 });
		assert.deepEqual(reported[1], { trackId: "t2", msListened: 1800, opts: { keepalive: false } });
		reporter.syncPlayback({ trackId: "t3", isLocal: false, isPlaying: true, nowMs: 10_000 });
		assert.equal(reported.length, 2);

		// Repeat одного трека отправляет предыдущий цикл и начинает новый
		reporter.completeRepeatCycle(12_500);
		assert.equal(reported.length, 3);
		assert.deepEqual(reported[2], { trackId: "t3", msListened: 2500, opts: { keepalive: false } });

		// Pagehide flush отправляет keepalive: true только один раз за эпизод
		assert.equal(reporter.flush({ keepalive: true, nowMs: 14_000 }), true);
		assert.equal(reporter.flush({ keepalive: true, nowMs: 15_000 }), false);
		assert.deepEqual(reported[3], { trackId: "t3", msListened: 1500, opts: { keepalive: true } });
	});

	it("mergeServerLyricsEntry и синхронизация очереди с сервером работают без потери данных", () => {
		const initial = mergeServerLyricsEntry({}, "tr1", { language: "ru", synced: true, lines: [] });
		const twoLangs = mergeServerLyricsEntry(initial, "tr1", { language: "en", synced: false, lines: [] });
		const updatedRu = mergeServerLyricsEntry(twoLangs, "tr1", { language: "ru", synced: false, lines: [{ start_ms: 0, text: "Hi" }] });
		assert.equal(updatedRu.tr1.length, 2);
		assert.equal(updatedRu.tr1[0].lines.length, 1);

		const queueState = {
			currentIndex: 1,
			items: [
				{ uid: "u1", source: "context", track: { id: "s1", title: "Old Title", is_local: false, duration_ms: 1000, explicit: false, lyrics_languages: [], artists: [] } },
				{ uid: "u2", source: "context", track: { id: "s2", title: "Track 2", is_local: false, duration_ms: 2000, explicit: false, lyrics_languages: [], artists: [] } },
				{ uid: "u3", source: "context", track: { id: "l1", title: "Local", is_local: true, duration_ms: 3000, explicit: false, lyrics_languages: [], artists: [] } },
			],
		};

		const reconciled = reconcileQueueWithServerTracks(queueState, [
			{ id: "s1", title: "Updated Title", is_local: false, duration_ms: 192000, explicit: true, cover: { small_url: "/s" }, lyrics_languages: ["ru"], artists: [{ id: "a1", name: "Art", role: "main" }] },
		]);
		assert.equal(reconciled.items[0].track.title, "Updated Title");
		assert.equal(reconciled.items[1], queueState.items[1]);

		const pruned = removeUnavailableServerTracks(reconciled, (t) => t.id === "s1");
		assert.equal(pruned.items.length, 2);
		assert.equal(pruned.currentIndex, 0);
	});

	it("хэлперы Admin Studio (мультидисковая нумерация, статус schedule и сохранение words) консистентны", () => {
		const tracks = [
			{ id: "a", disc_no: 2, track_no: 1 },
			{ id: "b", disc_no: 1, track_no: 2 },
			{ id: "c", disc_no: 1, track_no: 1 },
		];
		assert.equal(computeNextTrackNumber(tracks, 1), 3);
		assert.equal(computeNextTrackNumber(tracks, 2), 2);
		assert.equal(computeNextTrackNumber(tracks, 3), 1);
		assert.deepEqual(
			sortAlbumTracks(tracks).map((t) => `${t.disc_no}:${t.track_no}`),
			["1:1", "1:2", "2:1"],
		);

		const now = Date.UTC(2026, 4, 1);
		assert.equal(getAlbumPublicationStatus({ published_at: null }, now).key, "draft");
		assert.equal(getAlbumPublicationStatus({ published_at: "2026-05-10T00:00:00Z" }, now).key, "scheduled");
		assert.equal(getAlbumPublicationStatus({ published_at: "2026-04-20T00:00:00Z" }, now).key, "published");

		const words = [{ start_ms: 0, end_ms: 400, text: "Word" }];
		const draftLines = buildInitialLyricsLines({
			lines: [{ start_ms: 0, end_ms: 400, text: "Word", words }],
		});
		assert.deepEqual(draftLines[0].words, words);
		assert.equal(draftLines[0].originalText, "Word");
	});

	it("изолирует ключи localStorage по userId в Live-режиме", () => {
		assert.equal(getSessionStorageKey("user-1", true), "matte_obsidian_player_session:user-1");
		assert.equal(getSessionStorageKey("user-1", false), "matte_obsidian_player_session");
		assert.equal(getRecentStorageKey("user-2", true), "matte_obsidian_recently_played:user-2");
		assert.equal(getRecentStorageKey(null, true), "matte_obsidian_recently_played");
	});
});
