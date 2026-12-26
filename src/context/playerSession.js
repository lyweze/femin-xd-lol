// ============================================================================
// Сохранение и восстановление сессии плеера (`playerSession`) и истории прослушиваний
// Хранит только компактные ID и примитивы (без дублирования объектов треков).
// ============================================================================
import { readStorageJson, writeStorageJson } from "../utils/storage.js";
import { createQueueEntry } from "./playerQueue.js";

export const SESSION_STORAGE_KEY = "matte_obsidian_player_session";
export const RECENT_STORAGE_KEY = "matte_obsidian_recently_played";

export function getSessionStorageKey(userId = null, isLiveMode = false) {
	return isLiveMode && userId ? `${SESSION_STORAGE_KEY}:${userId}` : SESSION_STORAGE_KEY;
}

export function getRecentStorageKey(userId = null, isLiveMode = false) {
	return isLiveMode && userId ? `${RECENT_STORAGE_KEY}:${userId}` : RECENT_STORAGE_KEY;
}

export const CROSSFADE_OPTIONS = [0, 3, 6];
export const MAX_RECENT_TRACKS = 16;
const MAX_SAVED_QUEUE_ITEMS = 200;
const VALID_REPEAT_MODES = new Set(["off", "all", "one"]);

/**
 * Переключает длительность кроссфейда по кругу (`0 -> 3 -> 6 -> 0`).
 */
export function nextCrossfadeSec(current) {
	const idx = CROSSFADE_OPTIONS.indexOf(Number(current));
	return CROSSFADE_OPTIONS[(idx + 1) % CROSSFADE_OPTIONS.length];
}

function normalizeCrossfadeSec(value) {
	const num = Number(value);
	return CROSSFADE_OPTIONS.includes(num) ? num : 0;
}

/**
 * Добавляет `trackId` в начало истории прослушиваний без дубликатов (до `max` элементов).
 */
export function recordRecentlyPlayed(prevIds = [], trackId, max = MAX_RECENT_TRACKS) {
	if (!trackId) return prevIds;
	if (prevIds[0] === trackId && prevIds.length <= max) return prevIds;
	const filtered = prevIds.filter((id) => id !== trackId);
	return [trackId, ...filtered].slice(0, max);
}

export function readStoredRecentIds(userId = null, isLiveMode = false) {
	return readStorageJson(
		getRecentStorageKey(userId, isLiveMode),
		[],
		(val) => Array.isArray(val) && val.every((id) => typeof id === "string"),
	);
}

export function writeStoredRecentIds(ids, userId = null, isLiveMode = false) {
	writeStorageJson(
		getRecentStorageKey(userId, isLiveMode),
		Array.isArray(ids) ? ids.slice(0, MAX_RECENT_TRACKS) : [],
	);
}

/**
 * Сериализует активную сессию плеера в компактный JSON-снимок.
 */
export function serializePlayerSession({
	queue = [],
	currentIndex = -1,
	positionMs = 0,
	isShuffle = false,
	repeatMode = "off",
	crossfadeSec = 0,
}) {
	const trimmedQueue = queue.slice(0, MAX_SAVED_QUEUE_ITEMS);
	const safeIndex =
		currentIndex >= 0 && currentIndex < trimmedQueue.length ? currentIndex : -1;

	return {
		queue: trimmedQueue
			.filter((entry) => entry?.track?.id)
			.map((entry) => ({
				trackId: entry.track.id,
				source: entry.source === "manual" ? "manual" : "context",
				order: typeof entry.order === "number" ? entry.order : null,
			})),
		currentIndex: safeIndex,
		positionMs: Number.isFinite(positionMs) && positionMs > 0 ? Math.floor(positionMs) : 0,
		isShuffle: Boolean(isShuffle),
		repeatMode: VALID_REPEAT_MODES.has(repeatMode) ? repeatMode : "off",
		crossfadeSec: normalizeCrossfadeSec(crossfadeSec),
	};
}

/**
 * Восстанавливает сессию плеера, сопоставляя сохранённые `trackId` с актуальным каталогом.
 * Удалённые треки аккуратно отбрасываются с пересчётом `currentIndex`.
 */
export function restorePlayerSession(rawSession, catalogTracks = []) {
	if (!rawSession || typeof rawSession !== "object" || !Array.isArray(rawSession.queue)) {
		return null;
	}

	const trackById = new Map(catalogTracks.filter((t) => t?.id).map((t) => [t.id, t]));
	const savedIndex = Number.isInteger(rawSession.currentIndex) ? rawSession.currentIndex : -1;

	const items = [];
	let restoredIndex = -1;
	let matchedSavedCurrent = false;

	rawSession.queue.forEach((slot, idx) => {
		const track = trackById.get(slot?.trackId);
		if (!track) return;
		const nextIdx = items.length;
		const source = slot.source === "manual" ? "manual" : "context";
		const order =
			typeof slot.order === "number"
				? slot.order
				: source === "context"
					? nextIdx
					: null;
		items.push(createQueueEntry(track, source, order));

		if (idx === savedIndex) {
			restoredIndex = nextIdx;
			matchedSavedCurrent = true;
		} else if (!matchedSavedCurrent && idx > savedIndex && savedIndex >= 0 && restoredIndex === -1) {
			restoredIndex = nextIdx;
		}
	});

	if (items.length === 0) {
		return null;
	}

	if (savedIndex >= 0 && restoredIndex === -1) {
		restoredIndex = items.length - 1;
	} else if (savedIndex < 0) {
		restoredIndex = 0;
	}

	const activeTrack = items[restoredIndex]?.track;
	const maxDuration = activeTrack?.duration_ms || 0;
	let positionMs =
		matchedSavedCurrent && Number.isFinite(rawSession.positionMs) && rawSession.positionMs > 0
			? Math.floor(rawSession.positionMs)
			: 0;
	if (maxDuration > 0 && positionMs >= maxDuration - 1000) {
		positionMs = 0;
	}

	return {
		items,
		currentIndex: restoredIndex,
		positionMs,
		isShuffle: Boolean(rawSession.isShuffle),
		repeatMode: VALID_REPEAT_MODES.has(rawSession.repeatMode) ? rawSession.repeatMode : "off",
		crossfadeSec: normalizeCrossfadeSec(rawSession.crossfadeSec),
	};
}

export function readStoredPlayerSession(catalogTracks, userId = null, isLiveMode = false) {
	const raw = readStorageJson(
		getSessionStorageKey(userId, isLiveMode),
		null,
		(val) => Boolean(val && typeof val === "object" && Array.isArray(val.queue)),
	);
	return restorePlayerSession(raw, catalogTracks);
}

export function writeStoredPlayerSession(snapshot, userId = null, isLiveMode = false) {
	writeStorageJson(getSessionStorageKey(userId, isLiveMode), serializePlayerSession(snapshot));
}
