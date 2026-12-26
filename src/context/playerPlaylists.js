// ============================================================================
// Хранение и чистые мутации пользовательских плейлистов (`playerPlaylists`)
// Кастомные обложки выносятся в IndexedDB (`playlist_covers`), чтобы `localStorage`
// не упирался в лимит 5 МБ; при недоступности IDB используется компактный `{ single_url }`.
// ============================================================================
import { compactCover, expandCover, isDataCover } from "../services/localMediaDb.js";
import { MOCK_PLAYLISTS } from "../services/mockData.js";
import { DEFAULT_ACCENT } from "../utils/cover.js";
import { createUuid } from "../utils/id.js";
import { readStorageJson, writeStorageJson } from "../utils/storage.js";

export const PLAYLISTS_STORAGE_KEY = "matte_obsidian_user_playlists";

export function getPlaylistsStorageKey(userId = null, isLiveMode = false) {
	return isLiveMode && userId ? `${PLAYLISTS_STORAGE_KEY}:${userId}` : PLAYLISTS_STORAGE_KEY;
}

function isValidPlaylistList(value) {
	return (
		Array.isArray(value) &&
		value.every(
			(item) =>
				item &&
				typeof item === "object" &&
				typeof item.id === "string" &&
				typeof item.title === "string",
		)
	);
}

/**
 * Читает сохранённые плейлисты из `localStorage`, разворачивая компактные обложки,
 * либо клонирует стартовый `MOCK_PLAYLISTS`.
 */
export function readStoredPlaylists(userId = null, isLiveMode = false) {
	const fallback = isLiveMode
		? []
		: MOCK_PLAYLISTS.map((pl) => ({
				...pl,
				track_ids: [...(pl.track_ids ?? [])],
			}));
	const storageKey = getPlaylistsStorageKey(userId, isLiveMode);
	const stored = readStorageJson(storageKey, fallback, isValidPlaylistList);
	return stored.map((pl) => ({
		...pl,
		cover: expandCover(pl.cover),
		has_custom_cover: Boolean(pl.has_custom_cover || isDataCover(pl.cover)),
	}));
}

/**
 * Подготавливает плейлисты для записи в `localStorage`:
 * - обложки, уже сохранённые в IndexedDB (`idbCoverIds`), не дублируются в `localStorage`;
 * - остальные обложки сжимаются в `{ single_url }` (в 3 раза меньше JSON).
 */
export function serializePlaylistsForStorage(playlists, idbCoverIds = null) {
	return playlists.map((pl) => {
		const isData = isDataCover(pl.cover);
		if (isData && idbCoverIds?.has(pl.id)) {
			return {
				...pl,
				cover: null,
				has_custom_cover: true,
			};
		}
		return {
			...pl,
			cover: pl.cover ? compactCover(pl.cover) : null,
			has_custom_cover: Boolean(isData || (pl.has_custom_cover && !pl.cover)),
		};
	});
}

/**
 * Сохраняет актуальный список пользовательских плейлистов в `localStorage`.
 */
export function writeStoredPlaylists(
	playlists,
	idbCoverIds = null,
	userId = null,
	isLiveMode = false,
) {
	writeStorageJson(
		getPlaylistsStorageKey(userId, isLiveMode),
		serializePlaylistsForStorage(playlists, idbCoverIds),
	);
}

export function buildUserPlaylist({
	title,
	description = "",
	cover = null,
	track_ids,
	trackIds = [],
}) {
	const safeTitle = String(title || "").trim() || "Untitled Playlist";
	const rawIds = Array.isArray(track_ids)
		? track_ids
		: Array.isArray(trackIds)
			? trackIds
			: [];
	const safeCover = cover ?? null;
	return {
		id: createUuid(),
		title: safeTitle.slice(0, 120),
		type: "playlist",
		description: String(description || "").trim().slice(0, 300),
		cover: safeCover,
		has_custom_cover: isDataCover(safeCover),
		accent: DEFAULT_ACCENT,
		track_ids: [...rawIds],
	};
}

/**
 * Применяет патч полей (`title`, `description`, `cover`, `track_ids`) к нужному плейлисту.
 */
export function applyPlaylistPatch(playlists, playlistId, patch) {
	return playlists.map((pl) => {
		if (pl.id !== playlistId) return pl;
		const nextTitle =
			patch.title !== undefined
				? String(patch.title).trim().slice(0, 120) || pl.title
				: pl.title;
		const nextDescription =
			patch.description !== undefined
				? String(patch.description).trim().slice(0, 300)
				: pl.description;
		const nextCover = patch.cover !== undefined ? patch.cover : pl.cover;
		const nextHasCustomCover =
			patch.cover !== undefined
				? isDataCover(patch.cover)
				: Boolean(pl.has_custom_cover);
		const nextTrackIds = Array.isArray(patch.track_ids)
			? [...patch.track_ids]
			: pl.track_ids;

		return {
			...pl,
			title: nextTitle,
			description: nextDescription,
			cover: nextCover,
			has_custom_cover: nextHasCustomCover,
			track_ids: nextTrackIds,
		};
	});
}
