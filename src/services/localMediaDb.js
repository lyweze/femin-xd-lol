// ============================================================================
// Низкоуровневое IndexedDB-хранилище медиафайлов (`localMediaDb`)
// - Схема v2 разделяет бинарное аудио (`track_audio`), обложки треков (`track_covers`)
//   и обложки плейлистов (`playlist_covers`), чтобы старт приложения никогда не читал
//   тяжёлые аудиофайлы в RAM и не забивал 5 МБ лимит `localStorage`.
// - Автоматически и потоково (через cursor) мигрирует старые записи v1 (`track_media`).
// ============================================================================

const IDB_NAME = "matte_obsidian_local_media_db";
const IDB_VERSION = 2;

const LEGACY_STORE_TRACK_MEDIA = "track_media";
const STORE_TRACK_AUDIO = "track_audio";
const STORE_TRACK_COVERS = "track_covers";
const STORE_PLAYLIST_COVERS = "playlist_covers";

// ============================================================================
// Чистые утилиты: компактные обложки и LRU-кэш для blob: URL
// ============================================================================

/**
 * Проверяет, содержит ли объект обложки встроенный `data:`-URI (загруженная пользователем картинка).
 */
export function isDataCover(cover) {
	const url =
		cover?.medium_url || cover?.small_url || cover?.large_url || cover?.single_url || "";
	return typeof url === "string" && url.startsWith("data:");
}

/**
 * Сжимает объект обложки перед сохранением: если `small/medium/large` совпадают
 * и нет отдельных fallback-полей, сохраняет строку один раз (`{ single_url }`) вместо 3 копий.
 */
export function compactCover(cover) {
	if (!cover) return null;
	if (typeof cover === "string") return { single_url: cover };
	if (cover.single_url) return { single_url: cover.single_url };

	const hasFallbacks = Boolean(
		cover.fallback_small_url || cover.fallback_medium_url || cover.fallback_large_url,
	);
	if (
		!hasFallbacks &&
		cover.small_url &&
		cover.small_url === cover.medium_url &&
		cover.medium_url === cover.large_url
	) {
		return { single_url: cover.small_url };
	}

	return cover;
}

/**
 * Разворачивает компактную обложку обратно в стандартный формат Image (`small_url`/`medium_url`/`large_url`).
 */
export function expandCover(stored) {
	if (!stored) return null;
	if (typeof stored === "string") {
		return { small_url: stored, medium_url: stored, large_url: stored };
	}
	if (stored.single_url) {
		return {
			small_url: stored.single_url,
			medium_url: stored.single_url,
			large_url: stored.single_url,
		};
	}
	return stored;
}

/**
 * Ограниченный LRU-кэш активных `blob:` URL для аудиофайлов.
 * Защищает закреплённые треки (`setPinned`, например текущий и следующий в очереди)
 * от вытеснения и освобождает старые `blob:` URL через `revokeUrl`.
 */
export function createAudioUrlLruCache({ maxEntries = 4, revokeUrl } = {}) {
	const entries = new Map(); // id -> url
	let pinnedIds = new Set();

	const evictOverflow = () => {
		if (entries.size <= maxEntries) return [];
		const evicted = [];
		for (const [id, url] of entries) {
			if (entries.size <= maxEntries) break;
			if (pinnedIds.has(id)) continue;
			entries.delete(id);
			evicted.push({ id, url });
			revokeUrl?.(url, id);
		}
		return evicted;
	};

	return {
		/** Читает URL и помечает трек как самый недавно использованный */
		get(id) {
			if (!entries.has(id)) return null;
			const url = entries.get(id);
			entries.delete(id);
			entries.set(id, url);
			return url;
		},
		/** Читает URL без изменения порядка LRU (для снимков списка) */
		peek(id) {
			return entries.get(id) ?? null;
		},
		has(id) {
			return entries.has(id);
		},
		/** Добавляет или обновляет URL, вытесняя самые старые незакреплённые записи */
		set(id, url) {
			const prev = entries.get(id);
			if (prev && prev !== url) {
				revokeUrl?.(prev, id);
			}
			entries.delete(id);
			entries.set(id, url);
			return evictOverflow();
		},
		/** Удаляет запись и освобождает её URL */
		delete(id) {
			const prev = entries.get(id);
			if (!prev) return false;
			entries.delete(id);
			revokeUrl?.(prev, id);
			return true;
		},
		/** Задаёт набор ID, которые нельзя вытеснять (текущий и следующий треки) */
		setPinned(ids) {
			pinnedIds = new Set((ids ?? []).filter(Boolean));
			return evictOverflow();
		},
		keys() {
			return Array.from(entries.keys());
		},
		size() {
			return entries.size;
		},
		clear() {
			for (const [id, url] of entries) {
				revokeUrl?.(url, id);
			}
			entries.clear();
		},
	};
}

// ============================================================================
// Storage Manager API (квота и защита от автоочистки браузером)
// ============================================================================

/**
 * Возвращает оценку занятого и доступного объёма хранилища браузера для текущего origin.
 */
export async function getBrowserStorageEstimate() {
	if (typeof navigator === "undefined" || typeof navigator.storage?.estimate !== "function") {
		return { usage: null, quota: null, supported: false };
	}
	try {
		const est = await navigator.storage.estimate();
		const usage = Number.isFinite(est?.usage) ? est.usage : null;
		const quota = Number.isFinite(est?.quota) && est.quota > 0 ? est.quota : null;
		return { usage, quota, supported: true };
	} catch {
		return { usage: null, quota: null, supported: false };
	}
}

/**
 * Проверяет, защищено ли хранилище сайта от автоматической очистки браузером.
 */
export async function isBrowserStoragePersisted() {
	if (typeof navigator === "undefined" || typeof navigator.storage?.persisted !== "function") {
		return null;
	}
	try {
		return Boolean(await navigator.storage.persisted());
	} catch {
		return null;
	}
}

/**
 * Запрашивает у браузера постоянное хранилище (`navigator.storage.persist()`),
 * чтобы локальные треки не вытеснялись при нехватке места на диске.
 */
export async function requestBrowserPersistentStorage() {
	if (typeof navigator === "undefined" || typeof navigator.storage?.persist !== "function") {
		return false;
	}
	try {
		const already = await isBrowserStoragePersisted();
		if (already) return true;
		return Boolean(await navigator.storage.persist());
	} catch {
		return false;
	}
}

// ============================================================================
// Подключение IndexedDB и миграция v1 -> v2
// ============================================================================

function openMediaDb() {
	if (typeof indexedDB === "undefined") {
		return Promise.resolve({ ok: false, errorName: "UnsupportedError" });
	}

	return new Promise((resolve) => {
		try {
			const request = indexedDB.open(IDB_NAME, IDB_VERSION);

			request.onupgradeneeded = () => {
				const db = request.result;
				const tx = request.transaction;

				if (!db.objectStoreNames.contains(STORE_TRACK_AUDIO)) {
					db.createObjectStore(STORE_TRACK_AUDIO, { keyPath: "id" });
				}
				if (!db.objectStoreNames.contains(STORE_TRACK_COVERS)) {
					db.createObjectStore(STORE_TRACK_COVERS, { keyPath: "id" });
				}
				if (!db.objectStoreNames.contains(STORE_PLAYLIST_COVERS)) {
					db.createObjectStore(STORE_PLAYLIST_COVERS, { keyPath: "id" });
				}

				// Потоково переносим старые записи v1 (`track_media`) в раздельные сторы v2
				if (db.objectStoreNames.contains(LEGACY_STORE_TRACK_MEDIA) && tx) {
					const legacyStore = tx.objectStore(LEGACY_STORE_TRACK_MEDIA);
					const audioStore = tx.objectStore(STORE_TRACK_AUDIO);
					const coverStore = tx.objectStore(STORE_TRACK_COVERS);

					const cursorReq = legacyStore.openCursor();
					cursorReq.onsuccess = () => {
						const cursor = cursorReq.result;
						if (cursor) {
							const record = cursor.value;
							if (record?.id) {
								if (record.audioBlob) {
									audioStore.put({ id: record.id, blob: record.audioBlob });
								}
								if (record.cover) {
									coverStore.put({
										id: record.id,
										cover: compactCover(record.cover),
									});
								}
							}
							cursor.continue();
						} else {
							db.deleteObjectStore(LEGACY_STORE_TRACK_MEDIA);
						}
					};
				}
			};

			request.onsuccess = () => {
				const db = request.result;
				// Закрываем соединение, если другая вкладка запускает обновление схемы
				db.onversionchange = () => {
					try {
						db.close();
					} catch {
						// Игнорируем ошибку повторного закрытия
					}
				};
				resolve({ ok: true, db });
			};
			request.onerror = () =>
				resolve({
					ok: false,
					errorName: request.error?.name || "OpenError",
					errorMessage: request.error?.message || "",
				});
			request.onblocked = () =>
				resolve({
					ok: false,
					errorName: "BlockedError",
					errorMessage: "IndexedDB заблокирована другой вкладкой.",
				});
		} catch (err) {
			resolve({
				ok: false,
				errorName: err?.name || "OpenError",
				errorMessage: err?.message || "",
			});
		}
	});
}

async function withMediaStores(storeNames, mode, runRequest) {
	const opened = await openMediaDb();
	if (!opened.ok) {
		return {
			ok: false,
			errorName: opened.errorName,
			errorMessage: opened.errorMessage || "",
		};
	}

	const { db } = opened;
	return new Promise((resolve) => {
		let settled = false;
		const finish = (result) => {
			if (settled) return;
			settled = true;
			try {
				db.close();
			} catch {
				// Игнорируем ошибку повторного закрытия
			}
			resolve(result);
		};

		try {
			const tx = db.transaction(storeNames, mode);
			const stores = {};
			for (const name of storeNames) {
				stores[name] = tx.objectStore(name);
			}

			tx.onabort = () =>
				finish({
					ok: false,
					errorName: tx.error?.name || "AbortError",
					errorMessage: tx.error?.message || "",
				});
			tx.onerror = () =>
				finish({
					ok: false,
					errorName: tx.error?.name || "TransactionError",
					errorMessage: tx.error?.message || "",
				});

			runRequest(stores, tx, finish);
		} catch (err) {
			finish({
				ok: false,
				errorName: err?.name || "TransactionError",
				errorMessage: err?.message || "",
			});
		}
	});
}

// ============================================================================
// CRUD операции с аудио, обложками треков и обложками плейлистов
// ============================================================================

/**
 * Атомарно сохраняет аудиофайл и/или обложку трека в соответствующие сторы IndexedDB.
 * Затрагивает только те хранилища, данные которых реально изменились.
 */
export async function saveTrackMediaInIdb(
	id,
	{ audioBlob, cover, updateAudio = false, updateCover = false },
) {
	const storeNames = [];
	if (updateAudio) storeNames.push(STORE_TRACK_AUDIO);
	if (updateCover) storeNames.push(STORE_TRACK_COVERS);
	if (storeNames.length === 0) return { ok: true, value: true };

	return withMediaStores(storeNames, "readwrite", (stores, tx, finish) => {
		if (updateAudio) {
			if (audioBlob) {
				stores[STORE_TRACK_AUDIO].put({ id, blob: audioBlob });
			} else {
				stores[STORE_TRACK_AUDIO].delete(id);
			}
		}
		if (updateCover) {
			if (cover) {
				stores[STORE_TRACK_COVERS].put({ id, cover: compactCover(cover) });
			} else {
				stores[STORE_TRACK_COVERS].delete(id);
			}
		}
		tx.oncomplete = () => finish({ ok: true, value: true });
	});
}

/**
 * Читает бинарный аудиофайл одного трека по требованию (не затрагивая остальные треки).
 */
export async function readTrackAudioBlobFromIdb(id) {
	const res = await withMediaStores([STORE_TRACK_AUDIO], "readonly", (stores, _tx, finish) => {
		const req = stores[STORE_TRACK_AUDIO].get(id);
		req.onsuccess = () => {
			const record = req.result;
			finish({ ok: true, value: record?.blob ?? record?.audioBlob ?? null });
		};
		req.onerror = () =>
			finish({
				ok: false,
				errorName: req.error?.name || "ReadError",
				errorMessage: req.error?.message || "",
			});
	});
	return res.ok ? res.value : null;
}

/**
 * Читает все сохранённые обложки локальных треков (лёгкие ~30–60 КБ, без аудио).
 */
export async function readAllTrackCoversFromIdb() {
	const res = await withMediaStores([STORE_TRACK_COVERS], "readonly", (stores, _tx, finish) => {
		const req = stores[STORE_TRACK_COVERS].getAll();
		req.onsuccess = () => {
			const map = new Map();
			for (const record of req.result ?? []) {
				if (record?.id && record.cover) {
					map.set(record.id, expandCover(record.cover));
				}
			}
			finish({ ok: true, value: map });
		};
		req.onerror = () =>
			finish({
				ok: false,
				errorName: req.error?.name || "ReadError",
				errorMessage: req.error?.message || "",
			});
	});
	return res.ok ? res.value : new Map();
}

/**
 * Удаляет аудио и обложку трека из IndexedDB одной транзакцией.
 */
export async function deleteTrackMediaFromIdb(id) {
	const res = await withMediaStores(
		[STORE_TRACK_AUDIO, STORE_TRACK_COVERS],
		"readwrite",
		(stores, tx, finish) => {
			stores[STORE_TRACK_AUDIO].delete(id);
			stores[STORE_TRACK_COVERS].delete(id);
			tx.oncomplete = () => finish({ ok: true, value: true });
		},
	);
	return res.ok;
}

/**
 * Удаляет «осиротевшие» аудиофайлы и обложки треков в IndexedDB, которых нет в `activeTrackIds`.
 * Использует только `getAllKeys()`, не читая бинарные Blob в оперативную память.
 */
export async function pruneOrphanedTrackMediaInIdb(activeTrackIds) {
	const res = await withMediaStores(
		[STORE_TRACK_AUDIO, STORE_TRACK_COVERS],
		"readwrite",
		(stores, tx, finish) => {
			let removed = 0;
			const pruneStore = (store) => {
				const keysReq = store.getAllKeys();
				keysReq.onsuccess = () => {
					for (const key of keysReq.result ?? []) {
						if (!activeTrackIds.has(key)) {
							store.delete(key);
							removed += 1;
						}
					}
				};
			};
			pruneStore(stores[STORE_TRACK_AUDIO]);
			pruneStore(stores[STORE_TRACK_COVERS]);
			tx.oncomplete = () => finish({ ok: true, value: removed });
		},
	);
	return res.ok ? res.value : 0;
}

/**
 * Сохраняет кастомную обложку плейлиста в IndexedDB (чтобы не занимать лимит `localStorage`).
 */
export async function savePlaylistCoverInIdb(playlistId, cover) {
	if (!playlistId || !cover) return false;
	const res = await withMediaStores(
		[STORE_PLAYLIST_COVERS],
		"readwrite",
		(stores, tx, finish) => {
			stores[STORE_PLAYLIST_COVERS].put({
				id: playlistId,
				cover: compactCover(cover),
			});
			tx.oncomplete = () => finish({ ok: true, value: true });
		},
	);
	return res.ok;
}

/**
 * Читает все сохранённые в IndexedDB обложки плейлистов (`Map<playlistId, ImageSet>`).
 */
export async function readAllPlaylistCoversFromIdb() {
	const res = await withMediaStores(
		[STORE_PLAYLIST_COVERS],
		"readonly",
		(stores, _tx, finish) => {
			const req = stores[STORE_PLAYLIST_COVERS].getAll();
			req.onsuccess = () => {
				const map = new Map();
				for (const record of req.result ?? []) {
					if (record?.id && record.cover) {
						map.set(record.id, expandCover(record.cover));
					}
				}
				finish({ ok: true, value: map });
			};
			req.onerror = () =>
				finish({
					ok: false,
					errorName: req.error?.name || "ReadError",
					errorMessage: req.error?.message || "",
				});
		},
	);
	return res.ok ? res.value : new Map();
}

/**
 * Удаляет обложку плейлиста из IndexedDB.
 */
export async function deletePlaylistCoverFromIdb(playlistId) {
	if (!playlistId) return false;
	const res = await withMediaStores(
		[STORE_PLAYLIST_COVERS],
		"readwrite",
		(stores, tx, finish) => {
			stores[STORE_PLAYLIST_COVERS].delete(playlistId);
			tx.oncomplete = () => finish({ ok: true, value: true });
		},
	);
	return res.ok;
}

/**
 * Удаляет из IndexedDB обложки удалённых плейлистов.
 */
export async function pruneOrphanedPlaylistCoversInIdb(activePlaylistIds) {
	const res = await withMediaStores(
		[STORE_PLAYLIST_COVERS],
		"readwrite",
		(stores, tx, finish) => {
			let removed = 0;
			const keysReq = stores[STORE_PLAYLIST_COVERS].getAllKeys();
			keysReq.onsuccess = () => {
				for (const key of keysReq.result ?? []) {
					if (!activePlaylistIds.has(key)) {
						stores[STORE_PLAYLIST_COVERS].delete(key);
						removed += 1;
					}
				}
			};
			tx.oncomplete = () => finish({ ok: true, value: removed });
		},
	);
	return res.ok ? res.value : 0;
}
