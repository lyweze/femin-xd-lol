// ============================================================================
// Локальное хранилище пользовательских треков (`localTracksStorage`)
// - Лёгкие метаданные хранятся в `localStorage` для мгновенного старта UI.
// - Аудиофайлы (`track_audio`) и обложки (`track_covers`) разделены в IndexedDB v2:
//   при старте подгружаются только обложки, а тяжёлые аудио-Blob читаются лениво
//   по требованию через ограниченный LRU-кэш `blob:` URL (до 4 активных треков).
// ============================================================================
import { makeImageSet } from "./mockData.js";
import {
	createAudioUrlLruCache,
	deleteTrackMediaFromIdb,
	getBrowserStorageEstimate,
	isBrowserStoragePersisted,
	pruneOrphanedTrackMediaInIdb,
	readAllTrackCoversFromIdb,
	readTrackAudioBlobFromIdb,
	requestBrowserPersistentStorage,
	saveTrackMediaInIdb,
} from "./localMediaDb.js";
import { formatBytes } from "../utils/format.js";
import { createUuid } from "../utils/id.js";
import { readStorageJson, writeStorageJson } from "../utils/storage.js";

export const LOCAL_TRACKS_STORAGE_KEY = "matte_obsidian_local_tracks";

const MAX_CACHED_AUDIO_URLS = 4;
const AUDIO_URL_REVOKE_DELAY_MS = 2000;

const ACCENT_PALETTES = [
	{ primary: "#7d4231", secondary: "#1e1a18", accent: "#c56b4e" },
	{ primary: "#3b5263", secondary: "#181d22", accent: "#7ea1b8" },
	{ primary: "#4c5f4b", secondary: "#181d18", accent: "#8aa888" },
	{ primary: "#62475e", secondary: "#1c181d", accent: "#b182aa" },
	{ primary: "#785a3a", secondary: "#1e1a16", accent: "#c79b66" },
];

export const ACCEPTED_AUDIO_EXTS = new Set([
	"mp3",
	"wav",
	"flac",
	"m4a",
	"aac",
	"ogg",
	"opus",
	"webm",
]);

function scheduleRevokeObjectUrl(url) {
	if (!url || typeof URL === "undefined") return;
	// Откладываем освобождение URL, чтобы <audio> успел переключиться без ошибки декодирования
	setTimeout(() => {
		try {
			URL.revokeObjectURL(url);
		} catch {
			// Игнорируем ошибку повторного освобождения
		}
	}, AUDIO_URL_REVOKE_DELAY_MS);
}

const audioUrlCache = createAudioUrlLruCache({
	maxEntries: MAX_CACHED_AUDIO_URLS,
	revokeUrl: scheduleRevokeObjectUrl,
});
const coverCache = new Map(); // trackId -> ImageSet | null
const audioRevisionCache = new Map(); // trackId -> string (отслеживает замену файла в другой вкладке)
const trackObjectCache = new Map(); // trackId -> { metaSig, audioUrl, coverKey, fallbackKey, fallbackCover, track }
const pendingAudioLoads = new Map(); // trackId -> Promise<string | null>
const listeners = new Set();

let cachedSnapshot = null;
let hydrationPromise = null;
let persistenceRequested = false;

function pickPalette(seedText) {
	const text = String(seedText || "local");
	let hash = 0;
	for (let i = 0; i < text.length; i += 1) {
		hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
	}
	return ACCENT_PALETTES[hash % ACCENT_PALETTES.length];
}

function makeLocalArtistId(name) {
	const slug = String(name || "local-artist")
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}_-]+/gu, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 48);
	return `local-artist:${slug || "unknown"}`;
}

function getCoverKey(cover) {
	return cover?.medium_url ?? cover?.small_url ?? cover?.large_url ?? null;
}

function getAudioRevision(meta) {
	return `${meta?.audio_updated_at || meta?.created_at || ""}:${meta?.audio_size_bytes || 0}:${meta?.audio_file_name || ""}`;
}

function isValidLocalTrackMeta(value) {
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

function readStoredMetaList() {
	return readStorageJson(LOCAL_TRACKS_STORAGE_KEY, [], isValidLocalTrackMeta);
}

function writeStoredMetaList(list) {
	writeStorageJson(LOCAL_TRACKS_STORAGE_KEY, list);
	cachedSnapshot = null;
}

function notifyLocalTracksChanged() {
	cachedSnapshot = null;
	listeners.forEach((listener) => listener());
}

/** Проверяет, подходит ли выбранный файл как поддерживаемое аудио */
export function isSupportedAudioFile(file) {
	if (!file) return false;
	const ext = file.name?.split(".").pop()?.toLowerCase() || "";
	return Boolean(file.type?.startsWith("audio/") || ACCEPTED_AUDIO_EXTS.has(ext));
}

/**
 * Извлекает подсказки названия трека и артиста из имени аудиофайла
 * (например, `"Artist - Song Title.mp3"` -> `{ artist: "Artist", title: "Song Title" }`).
 */
export function parseAudioFilename(fileName) {
	const raw = String(fileName || "").trim();
	const withoutExt = raw.replace(/\.[^/.]+$/, "").trim();
	const normalized = withoutExt.includes(" ")
		? withoutExt
		: withoutExt.replace(/_/g, " ");

	const dashParts = normalized.split(/\s+[—–-]\s+/);
	if (dashParts.length === 2 && dashParts[0] && dashParts[1]) {
		return {
			artist: dashParts[0].trim(),
			title: dashParts[1].trim(),
		};
	}

	return {
		artist: "",
		title: normalized,
	};
}

/**
 * Определяет длительность локального аудиофайла в миллисекундах через `<audio preload="metadata">`.
 */
export function probeAudioDurationMs(file) {
	if (!file || typeof document === "undefined" || typeof URL === "undefined") {
		return Promise.resolve(0);
	}

	return new Promise((resolve) => {
		const objectUrl = URL.createObjectURL(file);
		const audio = document.createElement("audio");
		audio.preload = "metadata";
		let settled = false;

		const cleanup = (ms) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeoutId);
			audio.removeAttribute("src");
			audio.load();
			URL.revokeObjectURL(objectUrl);
			resolve(ms);
		};

		const timeoutId = setTimeout(() => cleanup(0), 5000);

		audio.onloadedmetadata = () => {
			const ms =
				Number.isFinite(audio.duration) && audio.duration > 0
					? Math.floor(audio.duration * 1000)
					: 0;
			cleanup(ms);
		};

		audio.onerror = () => cleanup(0);
		audio.src = objectUrl;
	});
}

/**
 * Проверяет перед записью, поместится ли файл в текущую квоту браузера.
 */
async function assertQuotaFits(extraBytes) {
	if (!Number.isFinite(extraBytes) || extraBytes <= 0) return;
	const { usage, quota } = await getBrowserStorageEstimate();
	if (quota && usage !== null) {
		const freeBytes = Math.max(0, quota - usage);
		// Оставляем небольшой запас (2 МБ) на служебные метаданные IndexedDB
		if (extraBytes > Math.max(0, freeBytes - 2 * 1024 * 1024)) {
			throw new Error(
				`Недостаточно места в хранилище браузера: нужно ${formatBytes(extraBytes)}, доступно ${formatBytes(freeBytes)}. Удалите старые треки.`,
			);
		}
	}
}

function buildIdbWriteError(result, fallbackMessage) {
	if (result?.errorName === "QuotaExceededError") {
		return new Error(
			"Хранилище браузера заполнено (QuotaExceededError). Удалите лишние локальные треки или освободите место на диске.",
		);
	}
	if (result?.errorName === "BlockedError") {
		return new Error(
			"База данных временно заблокирована другой вкладкой приложения. Закройте лишние вкладки и попробуйте снова.",
		);
	}
	return new Error(fallbackMessage);
}

// ============================================================================
// Статистика и защита хранилища (Storage Manager API)
// ============================================================================

/**
 * Возвращает сводку по локальному хранилищу: объём треков, квоту браузера и статус persistence.
 */
export async function getLocalStorageStats() {
	const metaList = readStoredMetaList();
	let localTracksBytes = 0;
	for (const item of metaList) {
		if (Number.isFinite(item.audio_size_bytes) && item.audio_size_bytes > 0) {
			localTracksBytes += item.audio_size_bytes;
		}
	}

	const [estimate, persisted] = await Promise.all([
		getBrowserStorageEstimate(),
		isBrowserStoragePersisted(),
	]);

	const originUsageBytes = estimate.usage;
	const originQuotaBytes = estimate.quota;
	const availableBytes =
		originQuotaBytes !== null && originUsageBytes !== null
			? Math.max(0, originQuotaBytes - originUsageBytes)
			: null;

	return {
		localTracksCount: metaList.length,
		localTracksBytes,
		originUsageBytes,
		originQuotaBytes,
		availableBytes,
		persisted,
		canPersist:
			typeof navigator !== "undefined" && typeof navigator.storage?.persist === "function",
	};
}

/**
 * Запрашивает у браузера защиту хранилища от автоматической очистки (`navigator.storage.persist()`).
 */
export async function requestLocalStoragePersistence() {
	persistenceRequested = true;
	return requestBrowserPersistentStorage();
}

function maybeRequestPersistenceInBackground() {
	if (persistenceRequested) return;
	persistenceRequested = true;
	void requestBrowserPersistentStorage();
}

// ============================================================================
// Подписка, лёгкая гидратация обложек и ленивая загрузка аудио
// ============================================================================

const handleWindowStorage = (e) => {
	if (e.key !== LOCAL_TRACKS_STORAGE_KEY) return;

	const metaList = readStoredMetaList();
	const activeById = new Map(metaList.map((m) => [m.id, m]));

	// Сбрасываем кэш удалённых треков и тех, у кого аудиофайл был заменён в другой вкладке
	for (const cachedId of audioUrlCache.keys()) {
		const meta = activeById.get(cachedId);
		if (!meta || audioRevisionCache.get(cachedId) !== getAudioRevision(meta)) {
			audioUrlCache.delete(cachedId);
			audioRevisionCache.delete(cachedId);
		}
	}
	for (const cachedId of Array.from(coverCache.keys())) {
		if (!activeById.has(cachedId)) {
			coverCache.delete(cachedId);
		}
	}

	hydrationPromise = null;
	void hydrateLocalTracksMedia();
	notifyLocalTracksChanged();
};

/** Подписка на добавление, редактирование, удаление и загрузку медиа локальных треков */
export function subscribeLocalTracksChanges(listener) {
	const wasEmpty = listeners.size === 0;
	listeners.add(listener);
	if (wasEmpty && typeof window !== "undefined") {
		window.addEventListener("storage", handleWindowStorage);
	}
	return () => {
		listeners.delete(listener);
		if (listeners.size === 0 && typeof window !== "undefined") {
			window.removeEventListener("storage", handleWindowStorage);
		}
	};
}

/**
 * Закрепляет ID активных треков (текущий и следующий в очереди) в LRU-кэше `blob:` URL,
 * чтобы они никогда не вытеснялись во время воспроизведения.
 */
export function setPinnedLocalAudioIds(trackIds) {
	const evicted = audioUrlCache.setPinned(trackIds);
	if (evicted.length > 0) {
		notifyLocalTracksChanged();
	}
}

/**
 * Лениво загружает бинарный аудиофайл конкретного трека из IndexedDB и создаёт `blob:` URL.
 * Повторные/параллельные вызовы для одного `trackId` дедуплицируются.
 * Возвращает `blob:` URL или `null`, если файл отсутствует в IndexedDB.
 */
export function ensureLocalTrackAudioUrl(trackId) {
	if (!trackId) return Promise.resolve(null);

	const cachedUrl = audioUrlCache.get(trackId);
	if (cachedUrl) {
		return Promise.resolve(cachedUrl);
	}

	const inflight = pendingAudioLoads.get(trackId);
	if (inflight) {
		return inflight;
	}

	const promise = (async () => {
		try {
			const blob = await readTrackAudioBlobFromIdb(trackId);
			if (!blob || typeof URL === "undefined") {
				return null;
			}
			// Проверяем, что трек не удалили, пока шло чтение из IndexedDB
			const meta = readStoredMetaList().find((item) => item.id === trackId);
			if (!meta) {
				return null;
			}

			const url = URL.createObjectURL(blob);
			audioUrlCache.set(trackId, url);
			audioRevisionCache.set(trackId, getAudioRevision(meta));
			notifyLocalTracksChanged();
			return url;
		} finally {
			pendingAudioLoads.delete(trackId);
		}
	})();

	pendingAudioLoads.set(trackId, promise);
	return promise;
}

/**
 * Подгружает из IndexedDB только лёгкие обложки локальных треков (без чтения аудио-Blob)
 * и очищает «осиротевшие» записи в базе.
 */
export function hydrateLocalTracksMedia() {
	if (hydrationPromise) return hydrationPromise;

	hydrationPromise = (async () => {
		const metaList = readStoredMetaList();
		const activeIds = new Set(metaList.map((m) => m.id));
		let didChange = false;

		for (const cachedId of audioUrlCache.keys()) {
			if (!activeIds.has(cachedId)) {
				audioUrlCache.delete(cachedId);
				audioRevisionCache.delete(cachedId);
				didChange = true;
			}
		}
		for (const cachedId of Array.from(coverCache.keys())) {
			if (!activeIds.has(cachedId)) {
				coverCache.delete(cachedId);
				didChange = true;
			}
		}

		// Фоновая сборка мусора в IndexedDB по ключам (0 байт аудио не читается в RAM)
		void pruneOrphanedTrackMediaInIdb(activeIds);

		if (metaList.length === 0) {
			if (didChange) notifyLocalTracksChanged();
			return;
		}

		const coversMap = await readAllTrackCoversFromIdb();
		for (const [id, cover] of coversMap) {
			if (!activeIds.has(id)) continue;
			const prevCover = coverCache.get(id) ?? null;
			if (getCoverKey(prevCover) === getCoverKey(cover)) continue;
			coverCache.set(id, cover);
			didChange = true;
		}

		if (didChange) {
			notifyLocalTracksChanged();
		}
	})();

	return hydrationPromise;
}

function getMetaFingerprint(meta) {
	const artist = meta.artists?.[0];
	return [
		meta.title || "",
		meta.album_title || "",
		artist?.id || "",
		artist?.name || "",
		meta.duration_ms || 0,
		meta.explicit ? 1 : 0,
		meta.has_cover ? 1 : 0,
		meta.audio_file_name || "",
		meta.audio_size_bytes || 0,
		meta.audio_updated_at || meta.created_at || "",
		meta.palette?.primary || "",
		meta.palette?.secondary || "",
		meta.accent || "",
	].join("\0");
}

/**
 * Возвращает актуальный массив локальных треков с подключёнными обложками
 * и активными (загруженными в LRU-кэш) `audio_url`.
 * Переиспользует ссылки объектов для неизменившихся треков, чтобы не сбивать `memo(TrackRow)`.
 */
export function getLocalTracksSnapshot() {
	if (cachedSnapshot) return cachedSnapshot;

	const metaList = readStoredMetaList();
	const activeIds = new Set();

	cachedSnapshot = metaList.map((meta) => {
		activeIds.add(meta.id);
		const audioUrl = audioUrlCache.peek(meta.id);
		const storedCover = coverCache.get(meta.id) ?? null;
		const coverKey = getCoverKey(storedCover);
		const metaSig = getMetaFingerprint(meta);

		const prev = trackObjectCache.get(meta.id);
		if (
			prev &&
			prev.metaSig === metaSig &&
			prev.audioUrl === audioUrl &&
			prev.coverKey === coverKey
		) {
			return prev.track;
		}

		const palette =
			meta.palette ||
			pickPalette(`${meta.title}:${meta.artists?.[0]?.name || "local"}`);
		const fallbackKey = `${palette.primary}\0${palette.secondary}\0${meta.title}`;
		const fallbackCover =
			meta.fallback_cover ||
			(prev && prev.fallbackKey === fallbackKey
				? prev.fallbackCover
				: makeImageSet(palette.primary, palette.secondary, meta.title));

		const track = {
			...meta,
			audio_url: audioUrl,
			cover: storedCover ?? fallbackCover,
		};

		trackObjectCache.set(meta.id, {
			metaSig,
			audioUrl,
			coverKey,
			fallbackKey,
			fallbackCover,
			track,
		});
		return track;
	});

	for (const cachedId of Array.from(trackObjectCache.keys())) {
		if (!activeIds.has(cachedId)) {
			trackObjectCache.delete(cachedId);
		}
	}

	return cachedSnapshot;
}

// ============================================================================
// Создание, редактирование и удаление локальных треков
// ============================================================================

/**
 * Сохраняет новый локальный трек с аудиофайлом и опциональной обложкой.
 */
export async function saveLocalTrack({
	title,
	artistName = "",
	albumTitle = "",
	explicit = false,
	durationMs = 0,
	audioFile,
	cover = null,
}) {
	if (!audioFile) {
		throw new Error("Не выбран аудиофайл трека.");
	}

	await assertQuotaFits(Number(audioFile.size) || 0);

	const cleanTitle = String(title || "").trim() || "Untitled Track";
	const cleanArtist = String(artistName || "").trim() || "Local Artist";
	const cleanAlbum = String(albumTitle || "").trim();
	const palette = pickPalette(`${cleanTitle}:${cleanArtist}`);
	const id = createUuid();
	const detectedMs =
		Number(durationMs) > 0 ? Math.floor(durationMs) : await probeAudioDurationMs(audioFile);

	const writeRes = await saveTrackMediaInIdb(id, {
		audioBlob: audioFile,
		cover: cover ?? null,
		updateAudio: true,
		updateCover: Boolean(cover),
	});
	if (!writeRes.ok) {
		throw buildIdbWriteError(
			writeRes,
			"Не удалось сохранить аудиофайл в IndexedDB (проверьте свободное место или приватный режим).",
		);
	}

	maybeRequestPersistenceInBackground();

	const nowIso = new Date().toISOString();
	const fallbackCover = makeImageSet(palette.primary, palette.secondary, cleanTitle);
	const audioUrl = typeof URL !== "undefined" ? URL.createObjectURL(audioFile) : null;

	const meta = {
		id,
		title: cleanTitle.slice(0, 140),
		album_id: null,
		album_title: cleanAlbum.slice(0, 140) || null,
		disc_no: 1,
		track_no: 1,
		duration_ms: detectedMs,
		explicit: Boolean(explicit),
		accent: palette.accent,
		palette: { primary: palette.primary, secondary: palette.secondary },
		has_cover: Boolean(cover),
		audio_file_name: audioFile.name || "audio.mp3",
		audio_size_bytes: Number(audioFile.size) || 0,
		artists: [
			{
				id: makeLocalArtistId(cleanArtist),
				name: cleanArtist.slice(0, 120),
				role: "main",
			},
		],
		lyrics_languages: [],
		is_local: true,
		created_at: nowIso,
		audio_updated_at: nowIso,
	};

	if (audioUrl) {
		audioUrlCache.set(id, audioUrl);
		audioRevisionCache.set(id, getAudioRevision(meta));
	}
	if (cover) {
		coverCache.set(id, cover);
	}

	const existing = readStoredMetaList();
	writeStoredMetaList([meta, ...existing]);
	notifyLocalTracksChanged();

	return {
		...meta,
		audio_url: audioUrl,
		cover: cover ?? fallbackCover,
	};
}

/**
 * Обновляет метаданные, обложку или аудиофайл существующего локального трека.
 * Если аудиофайл не меняется, хранилище `track_audio` вообще не затрагивается.
 */
export async function updateLocalTrack(
	trackId,
	{
		title,
		artistName,
		albumTitle,
		explicit,
		durationMs,
		audioFile = null,
		cover,
		clearCover = false,
	},
) {
	const list = readStoredMetaList();
	const existingMeta = list.find((item) => item.id === trackId);
	if (!existingMeta) return null;

	const prevCover = coverCache.get(trackId) ?? null;
	let nextCover = prevCover;
	let shouldUpdateCover = false;

	if (clearCover) {
		nextCover = null;
		shouldUpdateCover = Boolean(prevCover || existingMeta.has_cover);
	} else if (cover !== undefined) {
		nextCover = cover;
		shouldUpdateCover = getCoverKey(cover) !== getCoverKey(prevCover);
	}

	let nextAudioName = existingMeta.audio_file_name;
	let nextAudioSize = existingMeta.audio_size_bytes;
	let nextDurationMs = existingMeta.duration_ms;
	let nextAudioUpdatedAt = existingMeta.audio_updated_at || existingMeta.created_at;

	if (audioFile) {
		const sizeDelta = Math.max(0, (Number(audioFile.size) || 0) - (existingMeta.audio_size_bytes || 0));
		await assertQuotaFits(sizeDelta);
		nextAudioName = audioFile.name || nextAudioName;
		nextAudioSize = Number(audioFile.size) || nextAudioSize;
		nextDurationMs =
			Number(durationMs) > 0
				? Math.floor(durationMs)
				: await probeAudioDurationMs(audioFile);
		nextAudioUpdatedAt = new Date().toISOString();
	} else if (Number(durationMs) > 0) {
		nextDurationMs = Math.floor(durationMs);
	}

	if (audioFile || shouldUpdateCover) {
		const writeRes = await saveTrackMediaInIdb(trackId, {
			audioBlob: audioFile,
			cover: nextCover,
			updateAudio: Boolean(audioFile),
			updateCover: shouldUpdateCover,
		});
		if (!writeRes.ok) {
			throw buildIdbWriteError(
				writeRes,
				"Не удалось обновить медиафайлы трека в IndexedDB.",
			);
		}
	}

	const cleanTitle =
		title !== undefined
			? String(title).trim().slice(0, 140) || existingMeta.title
			: existingMeta.title;
	const cleanArtist =
		artistName !== undefined
			? String(artistName).trim().slice(0, 120) || "Local Artist"
			: existingMeta.artists?.[0]?.name || "Local Artist";
	const cleanAlbum =
		albumTitle !== undefined
			? String(albumTitle).trim().slice(0, 140) || null
			: existingMeta.album_title;

	const updatedMeta = {
		...existingMeta,
		title: cleanTitle,
		album_title: cleanAlbum,
		explicit: explicit !== undefined ? Boolean(explicit) : existingMeta.explicit,
		duration_ms: nextDurationMs,
		has_cover: Boolean(nextCover),
		audio_file_name: nextAudioName,
		audio_size_bytes: nextAudioSize,
		audio_updated_at: nextAudioUpdatedAt,
		artists: [
			{
				id: makeLocalArtistId(cleanArtist),
				name: cleanArtist,
				role: "main",
			},
		],
	};

	let nextAudioUrl = audioUrlCache.peek(trackId);
	if (audioFile && typeof URL !== "undefined") {
		nextAudioUrl = URL.createObjectURL(audioFile);
		audioUrlCache.set(trackId, nextAudioUrl);
		audioRevisionCache.set(trackId, getAudioRevision(updatedMeta));
	}

	if (shouldUpdateCover) {
		if (nextCover) coverCache.set(trackId, nextCover);
		else coverCache.delete(trackId);
	}

	writeStoredMetaList(list.map((item) => (item.id === trackId ? updatedMeta : item)));
	notifyLocalTracksChanged();

	const palette =
		updatedMeta.palette || pickPalette(`${updatedMeta.title}:${cleanArtist}`);
	const fallbackCover =
		updatedMeta.fallback_cover ||
		makeImageSet(palette.primary, palette.secondary, updatedMeta.title);

	return {
		...updatedMeta,
		audio_url: nextAudioUrl,
		cover: nextCover ?? fallbackCover,
	};
}

/**
 * Удаляет локальный трек из `localStorage`, кэшей в RAM и IndexedDB.
 */
export async function deleteLocalTrack(trackId) {
	const list = readStoredMetaList();
	const exists = list.some((item) => item.id === trackId);
	if (!exists) return false;

	audioUrlCache.delete(trackId);
	audioRevisionCache.delete(trackId);
	coverCache.delete(trackId);
	trackObjectCache.delete(trackId);

	writeStoredMetaList(list.filter((item) => item.id !== trackId));
	await deleteTrackMediaFromIdb(trackId);
	notifyLocalTracksChanged();
	return true;
}
