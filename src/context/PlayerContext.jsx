// ============================================================================
// Корневой провайдер плеера (`PlayerProvider`)
// Объединяет доменные менеджеры (медиатека, воспроизведение, UI-оверлеи, время)
// и раздаёт их через раздельные контексты для минимальных ререндеров.
// ============================================================================
import { useState, useCallback, useMemo, useRef, useEffect } from "react";
import { MOCK_TRACKS } from "../services/mockData.js";
import {
	getLyricsSnapshotForTracks,
	probeTempLyricsForTracks,
	subscribeLyricsChanges,
} from "../services/lyricsStorage.js";
import {
	ensureLocalTrackAudioUrl,
	getLocalTracksSnapshot,
	setPinnedLocalAudioIds,
} from "../services/localTracksStorage.js";
import { useAudioEngine } from "../hooks/useAudioEngine.js";
import { useSystemIntegration } from "../hooks/useSystemIntegration.js";
import { syncOsAppearance, triggerOsHaptic } from "../platform/osBridge.js";
import {
	DEFAULT_ACCENT,
	loadCoverAppearance,
	setRootAccent,
} from "../utils/cover.js";
import { clampUnit } from "../utils/format.js";
import {
	readStorageJson,
	readStorageNumber,
	writeStorageJson,
	writeStorageValue,
} from "../utils/storage.js";
import {
	LibraryStateContext,
	PlaybackStateContext,
	PlayerActionsContext,
	PlayerTimeContext,
	PlayerUiStateContext,
	PlayerVolumeContext,
} from "./playerContexts.js";
import {
	appendToQueue,
	buildQueueFromTracks,
	clearUpcomingEntries,
	insertPlayNext,
	isSameQueueContext,
	moveUpcomingItem,
	pickNextQueueOutcome,
	pickPrevQueueOutcome,
	reconcileQueueWithLocalTracks,
	removeQueueEntry,
	shuffleList,
	shuffleUpcomingQueue,
	unshuffleUpcomingQueue,
} from "./playerQueue.js";
import {
	nextCrossfadeSec,
	readStoredPlayerSession,
	readStoredRecentIds,
	recordRecentlyPlayed,
	writeStoredPlayerSession,
	writeStoredRecentIds,
} from "./playerSession.js";
import { useLocalTrackManager } from "./useLocalTrackManager.js";
import { usePlayerUiManager } from "./usePlayerUiManager.js";
import { usePlaylistsManager } from "./usePlaylistsManager.js";

const LIKED_STORAGE_KEY = "matte_obsidian_liked_tracks";
const VOLUME_STORAGE_KEY = "matte_obsidian_volume";
const RESTART_THRESHOLD_MS = 3000; // После 3 секунд кнопка «Назад» перезапускает трек с 00:00
const SESSION_SAVE_INTERVAL_MS = 3500;
const RECENT_RECORD_DELAY_MS = 1500;
const DEFAULT_VOLUME = 0.8;
const VOLUME_SAVE_DEBOUNCE_MS = 220;
const DEFAULT_LIKED_IDS = MOCK_TRACKS.slice(0, 1).map((track) => track.id);
const REPEAT_CYCLE = { off: "all", all: "one", one: "off" };

/** Планирует фоновую задачу на период простоя браузера с безопасным фолбэком на setTimeout */
function scheduleIdleTask(task, timeoutMs = 400) {
	if (typeof window !== "undefined" && typeof window.requestIdleCallback === "function") {
		const id = window.requestIdleCallback(task, { timeout: timeoutMs });
		return () => window.cancelIdleCallback?.(id);
	}
	const timer = setTimeout(task, Math.min(timeoutMs, 200));
	return () => clearTimeout(timer);
}

export function PlayerProvider({ children }) {
	const [initialSession] = useState(() => {
		const initialTracks = [...getLocalTracksSnapshot(), ...MOCK_TRACKS];
		const restored = readStoredPlayerSession(initialTracks);
		if (restored) return restored;
		return {
			items: buildQueueFromTracks(initialTracks, "context"),
			currentIndex: initialTracks.length > 0 ? 0 : -1,
			positionMs: 0,
			isShuffle: false,
			repeatMode: "off",
			crossfadeSec: 0,
		};
	});

	const [queueState, setQueueState] = useState(() => ({
		items: initialSession.items,
		currentIndex: initialSession.currentIndex,
	}));
	const [isPlaying, setIsPlaying] = useState(false);
	const [isShuffle, setIsShuffle] = useState(initialSession.isShuffle);
	const [repeatMode, setRepeatMode] = useState(initialSession.repeatMode);
	const [crossfadeSec, setCrossfadeSec] = useState(initialSession.crossfadeSec);
	const [volume, setVolumeState] = useState(() =>
		readStorageNumber(VOLUME_STORAGE_KEY, DEFAULT_VOLUME, 0, 1),
	);
	const [isMuted, setIsMuted] = useState(false);
	const [likedIds, setLikedIds] = useState(() =>
		readStorageJson(LIKED_STORAGE_KEY, DEFAULT_LIKED_IDS, Array.isArray),
	);
	const [recentlyPlayedIds, setRecentlyPlayedIds] = useState(readStoredRecentIds);
	const [lyricsByTrack, setLyricsByTrack] = useState(() =>
		getLyricsSnapshotForTracks([...getLocalTracksSnapshot(), ...MOCK_TRACKS]),
	);
	const [durationOverrides, setDurationOverrides] = useState({});
	const [missingLocalAudioIds, setMissingLocalAudioIds] = useState(() => new Set());

	const {
		playlists,
		createPlaylist: createPlaylistRaw,
		updatePlaylist,
		deletePlaylist,
		removeTrackFromPlaylists,
		toggleTrackInPlaylist: togglePlaylistTrackRaw,
	} = usePlaylistsManager();

	const {
		fullscreenPhase,
		fullscreenPane,
		isFullscreenOpen,
		isFullscreenMounted,
		trackMenuState,
		queueNotice,
		showQueueNotice,
		openFullscreen,
		closeFullscreen,
		resetFullscreen,
		toggleFullscreen,
		toggleShowLyrics,
		toggleQueuePane,
		setFullscreenPane,
		openQueueFromOs,
		openLyricsFromOs,
		openTrackMenu,
		closeTrackMenu,
	} = usePlayerUiManager();

	const queue = queueState.items;
	const currentQueueIndex = queueState.currentIndex;
	const currentTrack =
		currentQueueIndex >= 0 && currentQueueIndex < queue.length
			? queue[currentQueueIndex].track
			: null;
	const nextQueueTrack =
		currentQueueIndex >= 0 && currentQueueIndex + 1 < queue.length
			? queue[currentQueueIndex + 1].track
			: null;

	// Рефы дублируют актуальное состояние, чтобы экшены сохраняли стабильные ссылки
	const queueStateRef = useRef(queueState);
	const currentTrackRef = useRef(currentTrack);
	const isPlayingRef = useRef(isPlaying);
	const isShuffleRef = useRef(isShuffle);
	const repeatModeRef = useRef(repeatMode);
	const crossfadeSecRef = useRef(crossfadeSec);
	const volumeRef = useRef(volume);
	const missingLocalAudioIdsRef = useRef(missingLocalAudioIds);
	const currentTimeRef = useRef(initialSession.positionMs);
	const durationRef = useRef(0);
	const restartRef = useRef(() => {});

	const coverUrl = currentTrack?.cover?.small_url ?? null;
	const fallbackAccent = currentTrack?.accent || DEFAULT_ACCENT;

	useEffect(() => {
		let cancelled = false;
		if (!coverUrl) {
			setRootAccent(fallbackAccent);
			syncOsAppearance({ accentHex: fallbackAccent });
			return;
		}
		loadCoverAppearance(coverUrl, fallbackAccent).then(({ accentHex }) => {
			if (!cancelled) {
				setRootAccent(accentHex);
				syncOsAppearance({ accentHex });
			}
		});
		return () => {
			cancelled = true;
		};
	}, [coverUrl, fallbackAccent]);

	const nextCoverUrl = nextQueueTrack?.cover?.small_url ?? null;
	const nextFallbackAccent = nextQueueTrack?.accent || DEFAULT_ACCENT;

	// В фоне прогреваем ambient-текстуру следующего трека, чтобы смена трека происходила мгновенно
	useEffect(() => {
		if (!nextCoverUrl || nextCoverUrl === coverUrl) return undefined;
		return scheduleIdleTask(() => {
			void loadCoverAppearance(nextCoverUrl, nextFallbackAccent);
		}, 900);
	}, [nextCoverUrl, nextFallbackAccent, coverUrl]);

	useEffect(() => {
		writeStorageJson(LIKED_STORAGE_KEY, likedIds);
	}, [likedIds]);

	useEffect(() => {
		writeStoredRecentIds(recentlyPlayedIds);
	}, [recentlyPlayedIds]);

	// Сохраняем громкость с дебаунсом, чтобы перетаскивание слайдера не блокировало main thread записью в localStorage
	const isVolumeFirstRunRef = useRef(true);
	useEffect(() => {
		if (isVolumeFirstRunRef.current) {
			isVolumeFirstRunRef.current = false;
			return undefined;
		}
		const timer = setTimeout(() => {
			writeStorageValue(VOLUME_STORAGE_KEY, volume);
		}, VOLUME_SAVE_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [volume]);

	useEffect(() => {
		const refreshLyrics = () => {
			setLyricsByTrack(
				getLyricsSnapshotForTracks([...getLocalTracksSnapshot(), ...MOCK_TRACKS]),
			);
		};
		const unsubscribe = subscribeLyricsChanges(refreshLyrics);
		const cancelIdleProbe = scheduleIdleTask(() => {
			void probeTempLyricsForTracks(MOCK_TRACKS);
		}, 350);
		return () => {
			cancelIdleProbe();
			unsubscribe();
		};
	}, []);

	const handleDurationDetected = useCallback((trackId, detectedMs) => {
		setDurationOverrides((prev) =>
			prev[trackId] === detectedMs ? prev : { ...prev, [trackId]: detectedMs },
		);
	}, []);

	const handleLocalTrackUpdated = useCallback((trackId, updatedTrack) => {
		setMissingLocalAudioIds((prev) => {
			if (!prev.has(trackId)) return prev;
			const next = new Set(prev);
			next.delete(trackId);
			return next;
		});
		setDurationOverrides((prev) => {
			if (!(trackId in prev)) return prev;
			const next = { ...prev };
			if (updatedTrack?.duration_ms > 0) {
				next[trackId] = updatedTrack.duration_ms;
			} else {
				delete next[trackId];
			}
			return next;
		});
	}, []);

	/** Запускает трек в контексте переданного списка (или ставит на паузу активный) */
	const playTrack = useCallback((track, nextQueue = null) => {
		if (!track) return;

		if (Array.isArray(nextQueue) && nextQueue.length > 0) {
			if (
				currentTrackRef.current?.id === track.id &&
				isSameQueueContext(queueStateRef.current.items, nextQueue)
			) {
				setIsPlaying((prev) => !prev);
				return;
			}
			const baseItems = buildQueueFromTracks(nextQueue, "context");
			const foundIdx = baseItems.findIndex((item) => item.track.id === track.id);
			const targetIndex = foundIdx >= 0 ? foundIdx : 0;
			const items = isShuffleRef.current
				? shuffleUpcomingQueue(baseItems, targetIndex)
				: baseItems;
			setQueueState({ items, currentIndex: targetIndex });
			setIsPlaying(true);
			return;
		}

		if (currentTrackRef.current?.id === track.id) {
			setIsPlaying((prev) => !prev);
			return;
		}

		const items = queueStateRef.current.items;
		const existingIdx = items.findIndex((item) => item.track.id === track.id);
		if (existingIdx >= 0) {
			setQueueState((prev) => ({ ...prev, currentIndex: existingIdx }));
		} else {
			setQueueState((prev) => ({
				items: [...prev.items, ...buildQueueFromTracks([track], "context")],
				currentIndex: prev.items.length,
			}));
		}
		setIsPlaying(true);
	}, []);

	/** Заменяет очередь коллекцией и запускает воспроизведение с первой позиции */
	const playQueue = useCallback((tracks, { shuffle = false } = {}) => {
		if (!Array.isArray(tracks) || tracks.length === 0) return;
		const built = buildQueueFromTracks(tracks, "context");
		const items = shuffle ? shuffleList(built) : built;
		setIsShuffle(shuffle);

		const restartingSame = currentTrackRef.current?.id === items[0]?.track?.id;
		setQueueState({ items, currentIndex: 0 });
		if (restartingSame) {
			restartRef.current(true);
		}
		setIsPlaying(true);
	}, []);

	/** Мгновенный переход к конкретной позиции в очереди по индексу */
	const playQueueIndex = useCallback((targetIndex) => {
		const { items, currentIndex } = queueStateRef.current;
		if (targetIndex < 0 || targetIndex >= items.length) return;
		if (targetIndex === currentIndex) {
			setIsPlaying((prev) => !prev);
			return;
		}
		setQueueState((prev) => ({ ...prev, currentIndex: targetIndex }));
		setIsPlaying(true);
	}, []);

	/** Вставляет трек следующим сразу после текущего (`Play Next`) */
	const playTrackNext = useCallback(
		(track) => {
			if (!track) return;
			triggerOsHaptic("light");
			const result = insertPlayNext(
				queueStateRef.current.items,
				queueStateRef.current.currentIndex,
				track,
			);
			setQueueState({ items: result.queue, currentIndex: result.currentIndex });
			if (result.shouldPlay) {
				setIsPlaying(true);
			}
			showQueueNotice(`Playing next: ${track.title}`);
		},
		[showQueueNotice],
	);

	/** Добавляет трек в конец очереди (`Add to Queue`) */
	const enqueueTrack = useCallback(
		(track) => {
			if (!track) return;
			triggerOsHaptic("light");
			const result = appendToQueue(
				queueStateRef.current.items,
				queueStateRef.current.currentIndex,
				track,
			);
			setQueueState({ items: result.queue, currentIndex: result.currentIndex });
			if (result.shouldPlay) {
				setIsPlaying(true);
			}
			showQueueNotice(`Added to queue: ${track.title}`);
		},
		[showQueueNotice],
	);

	/** Меняет порядок предстоящих треков в блоке «Далее» */
	const moveQueueItem = useCallback((fromUpcomingIdx, toUpcomingIdx) => {
		setQueueState((prev) => ({
			...prev,
			items: moveUpcomingItem(
				prev.items,
				prev.currentIndex,
				fromUpcomingIdx,
				toUpcomingIdx,
			),
		}));
	}, []);

	/** Удаляет слот очереди по его уникальному `uid` */
	const removeFromQueue = useCallback(
		(targetUid) => {
			const prev = queueStateRef.current;
			const res = removeQueueEntry(prev.items, prev.currentIndex, targetUid);
			setQueueState({ items: res.queue, currentIndex: res.currentIndex });
			if (res.currentIndex < 0) {
				setIsPlaying(false);
				resetFullscreen();
			}
		},
		[resetFullscreen],
	);

	/** Очищает все предстоящие треки, оставляя текущий и историю */
	const clearUpcomingQueue = useCallback(() => {
		setQueueState((prev) => ({
			...prev,
			items: clearUpcomingEntries(prev.items, prev.currentIndex),
		}));
	}, []);

	/** Переключает Play / Pause */
	const togglePlay = useCallback(() => {
		const { items, currentIndex } = queueStateRef.current;
		if (currentIndex < 0 && items.length > 0) {
			const firstTrack = items[0]?.track;
			if (firstTrack?.is_local && missingLocalAudioIdsRef.current.has(firstTrack.id)) {
				showQueueNotice("Audio file not found in local storage");
				return;
			}
			triggerOsHaptic("medium");
			setQueueState((prev) => ({ ...prev, currentIndex: 0 }));
			setIsPlaying(true);
			return;
		}
		if (!items.length) return;
		const active = items[currentIndex]?.track;
		if (
			!isPlayingRef.current &&
			active?.is_local &&
			missingLocalAudioIdsRef.current.has(active.id)
		) {
			showQueueNotice("Audio file not found in local storage");
			return;
		}
		triggerOsHaptic("medium");
		setIsPlaying((prev) => !prev);
	}, [showQueueNotice]);

	/** Переход к следующему треку по очереди */
	const nextTrack = useCallback((autoAdvanced = false) => {
		if (!autoAdvanced) {
			triggerOsHaptic("light");
		}
		const outcome = pickNextQueueOutcome({
			queue: queueStateRef.current.items,
			currentIndex: queueStateRef.current.currentIndex,
			repeatMode: repeatModeRef.current,
			autoAdvanced,
		});

		if (outcome.action === "restart") {
			restartRef.current(true);
			setIsPlaying(true);
		} else if (outcome.action === "select") {
			setQueueState((prev) => ({ ...prev, currentIndex: outcome.index }));
			setIsPlaying(true);
		} else if (outcome.action === "stop") {
			setIsPlaying(false);
		}
	}, []);

	/** Возврат к 00:00 (> 3 с) или переход к предыдущему слоту очереди */
	const prevTrack = useCallback(() => {
		triggerOsHaptic("light");
		const outcome = pickPrevQueueOutcome({
			queue: queueStateRef.current.items,
			currentIndex: queueStateRef.current.currentIndex,
			currentTimeMs: currentTimeRef.current,
			restartThresholdMs: RESTART_THRESHOLD_MS,
		});

		if (outcome.action === "restart") {
			restartRef.current(true);
			setIsPlaying(true);
		} else if (outcome.action === "select") {
			setQueueState((prev) => ({ ...prev, currentIndex: outcome.index }));
			setIsPlaying(true);
		}
	}, []);

	const handleTrackEnded = useCallback(() => {
		nextTrack(true);
	}, [nextTrack]);

	const currentTrackId = currentTrack?.id ?? null;
	const currentTrackIsLocal = Boolean(currentTrack?.is_local);
	const currentTrackHasAudioUrl = Boolean(currentTrack?.audio_url);
	const nextTrackId = nextQueueTrack?.id ?? null;
	const nextTrackIsLocal = Boolean(nextQueueTrack?.is_local);
	const nextTrackHasAudioUrl = Boolean(nextQueueTrack?.audio_url);
	const isCurrentLocalAudioMissing =
		currentTrackIsLocal && currentTrackId
			? missingLocalAudioIds.has(currentTrackId)
			: false;
	const isAudioLoading =
		currentTrackIsLocal && !currentTrackHasAudioUrl && !isCurrentLocalAudioMissing;

	// Ленивая подгрузка аудио текущего локального трека и предзагрузка следующего из IndexedDB
	useEffect(() => {
		let cancelled = false;

		const pinned = [];
		if (currentTrackIsLocal && currentTrackId) pinned.push(currentTrackId);
		if (nextTrackIsLocal && nextTrackId) pinned.push(nextTrackId);
		setPinnedLocalAudioIds(pinned);

		if (
			currentTrackIsLocal &&
			currentTrackId &&
			!currentTrackHasAudioUrl &&
			!isCurrentLocalAudioMissing
		) {
			ensureLocalTrackAudioUrl(currentTrackId).then((url) => {
				if (cancelled || url) return;
				setMissingLocalAudioIds((prev) => {
					if (prev.has(currentTrackId)) return prev;
					const next = new Set(prev);
					next.add(currentTrackId);
					return next;
				});
				if (isPlayingRef.current) {
					setIsPlaying(false);
					showQueueNotice("Audio file not found in local storage");
				}
			});
		}

		if (
			nextTrackIsLocal &&
			nextTrackId &&
			!nextTrackHasAudioUrl &&
			!missingLocalAudioIds.has(nextTrackId)
		) {
			void ensureLocalTrackAudioUrl(nextTrackId);
		}

		return () => {
			cancelled = true;
		};
	}, [
		currentTrackId,
		currentTrackIsLocal,
		currentTrackHasAudioUrl,
		isCurrentLocalAudioMissing,
		nextTrackId,
		nextTrackIsLocal,
		nextTrackHasAudioUrl,
		missingLocalAudioIds,
		showQueueNotice,
	]);

	const canAutoAdvance =
		queue.length > 1 &&
		(currentQueueIndex + 1 < queue.length || repeatMode === "all");

	const initialTrackId =
		initialSession.currentIndex >= 0
			? (initialSession.items[initialSession.currentIndex]?.track?.id ?? null)
			: null;

	const { currentTimeMs, durationMs, seekToMs, restart } = useAudioEngine({
		currentTrack,
		isPlaying,
		isAudioLoading,
		repeatOne: repeatMode === "one",
		volume,
		isMuted,
		crossfadeSec,
		canAutoAdvance,
		initialTrackId,
		initialPositionMs: initialSession.positionMs,
		onEnded: handleTrackEnded,
		onDurationDetected: handleDurationDetected,
		onPlayStateSync: setIsPlaying,
	});

	useEffect(() => {
		queueStateRef.current = queueState;
		currentTrackRef.current = currentTrack;
		isPlayingRef.current = isPlaying;
		isShuffleRef.current = isShuffle;
		repeatModeRef.current = repeatMode;
		crossfadeSecRef.current = crossfadeSec;
		volumeRef.current = volume;
		missingLocalAudioIdsRef.current = missingLocalAudioIds;
		currentTimeRef.current = currentTimeMs;
		durationRef.current = durationMs;
		restartRef.current = restart;
	});

	// Сохранение сессии плеера (очередь, активный трек, позиция, shuffle/repeat/crossfade)
	const persistSessionNow = useCallback(() => {
		writeStoredPlayerSession({
			queue: queueStateRef.current.items,
			currentIndex: queueStateRef.current.currentIndex,
			positionMs: currentTimeRef.current,
			isShuffle: isShuffleRef.current,
			repeatMode: repeatModeRef.current,
			crossfadeSec: crossfadeSecRef.current,
		});
	}, []);

	useEffect(() => {
		persistSessionNow();
	}, [queueState, isShuffle, repeatMode, crossfadeSec, isPlaying, persistSessionNow]);

	useEffect(() => {
		if (!isPlaying) return;
		const timer = setInterval(persistSessionNow, SESSION_SAVE_INTERVAL_MS);
		return () => clearInterval(timer);
	}, [isPlaying, persistSessionNow]);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const flushAll = () => {
			persistSessionNow();
			writeStorageValue(VOLUME_STORAGE_KEY, volumeRef.current);
		};
		const onVisibilityChange = () => {
			if (document.hidden) flushAll();
		};
		window.addEventListener("pagehide", flushAll);
		document.addEventListener("visibilitychange", onVisibilityChange);
		return () => {
			window.removeEventListener("pagehide", flushAll);
			document.removeEventListener("visibilitychange", onVisibilityChange);
		};
	}, [persistSessionNow]);

	// Фиксируем трек в «Recently Played» после 1.5 с реального воспроизведения (не засоряем при быстром перелистывании)
	useEffect(() => {
		if (!isPlaying || !currentTrackId) return;
		const timer = setTimeout(() => {
			setRecentlyPlayedIds((prev) => recordRecentlyPlayed(prev, currentTrackId));
		}, RECENT_RECORD_DELAY_MS);
		return () => clearTimeout(timer);
	}, [isPlaying, currentTrackId]);

	const seekToRatio = useCallback(
		(ratio) => {
			const clamped = clampUnit(ratio);
			const total = durationRef.current || currentTrackRef.current?.duration_ms || 0;
			seekToMs(clamped * total);
		},
		[seekToMs],
	);

	const seekByMs = useCallback(
		(deltaMs) => {
			seekToMs(currentTimeRef.current + deltaMs);
		},
		[seekToMs],
	);

	const setVolume = useCallback((value) => {
		const clamped = clampUnit(value);
		setVolumeState(clamped);
		if (clamped > 0) setIsMuted(false);
	}, []);

	const toggleMute = useCallback(() => {
		setIsMuted((prev) => !prev);
	}, []);

	const toggleShuffle = useCallback(() => {
		const nextShuffle = !isShuffleRef.current;
		setIsShuffle(nextShuffle);
		setQueueState((prev) => ({
			...prev,
			items: nextShuffle
				? shuffleUpcomingQueue(prev.items, prev.currentIndex)
				: unshuffleUpcomingQueue(prev.items, prev.currentIndex),
		}));
	}, []);

	const cycleRepeat = useCallback(() => {
		setRepeatMode((prev) => REPEAT_CYCLE[prev] ?? "off");
	}, []);

	const cycleCrossfade = useCallback(() => {
		const next = nextCrossfadeSec(crossfadeSecRef.current);
		setCrossfadeSec(next);
		showQueueNotice(next > 0 ? `Crossfade: ${next}s` : "Crossfade: Off");
	}, [showQueueNotice]);

	const toggleLike = useCallback((trackId) => {
		triggerOsHaptic("light");
		setLikedIds((prev) =>
			prev.includes(trackId)
				? prev.filter((id) => id !== trackId)
				: [trackId, ...prev],
		);
	}, []);

	const createPlaylist = useCallback(
		(payload) => {
			const created = createPlaylistRaw(payload);
			if (created && Array.isArray(payload?.track_ids) && payload.track_ids.length > 0) {
				triggerOsHaptic("light");
				showQueueNotice(`Added to "${created.title}"`);
			}
			return created;
		},
		[createPlaylistRaw, showQueueNotice],
	);

	const toggleTrackInPlaylist = useCallback(
		(playlistId, trackId) => {
			const res = togglePlaylistTrackRaw(playlistId, trackId);
			if (!res) return null;
			triggerOsHaptic("light");
			showQueueNotice(
				res.added
					? `Added to "${res.playlistTitle}"`
					: `Removed from "${res.playlistTitle}"`,
			);
			return res;
		},
		[togglePlaylistTrackRaw, showQueueNotice],
	);

	const syncLocalQueue = useCallback(
		(nextLocal) => {
			const prev = queueStateRef.current;
			const next = reconcileQueueWithLocalTracks(prev, nextLocal);
			if (next === prev) return;
			setQueueState(next);
			if (next.currentIndex < 0) {
				setIsPlaying(false);
				resetFullscreen();
			}
		},
		[resetFullscreen],
	);

	const removeLocalTrackReferences = useCallback(
		(trackId) => {
			setLikedIds((prev) =>
				prev.includes(trackId) ? prev.filter((id) => id !== trackId) : prev,
			);
			setRecentlyPlayedIds((prev) =>
				prev.includes(trackId) ? prev.filter((id) => id !== trackId) : prev,
			);
			removeTrackFromPlaylists(trackId);
			setDurationOverrides((prev) => {
				if (!(trackId in prev)) return prev;
				const next = { ...prev };
				delete next[trackId];
				return next;
			});
			setMissingLocalAudioIds((prev) => {
				if (!prev.has(trackId)) return prev;
				const next = new Set(prev);
				next.delete(trackId);
				return next;
			});
		},
		[removeTrackFromPlaylists],
	);

	const {
		localTracks,
		catalogTracks,
		trackEditorState,
		openTrackUploader,
		openTrackEditor,
		closeTrackEditor,
		createLocalTrack,
		editLocalTrack,
		removeLocalTrack,
	} = useLocalTrackManager({
		onLocalTracksSync: syncLocalQueue,
		onPlayCreated: playTrack,
		onTrackUpdated: handleLocalTrackUpdated,
		onRemoveReferences: removeLocalTrackReferences,
		onNotice: showQueueNotice,
	});

	/** Включает указанный трек (если ещё не активен) и сразу открывает экран текста */
	const openTrackLyrics = useCallback(
		(track, nextQueue = null) => {
			if (!track) return;
			if (currentTrackRef.current?.id !== track.id) {
				playTrack(track, nextQueue);
			}
			openFullscreen("lyrics");
		},
		[openFullscreen, playTrack],
	);

	useSystemIntegration({
		currentTrack,
		isPlaying,
		canGoNext: queue.length > 0,
		canGoPrev: queue.length > 0,
		volume,
		isFullscreenOpen,
		togglePlay,
		nextTrack,
		prevTrack,
		seekToMs,
		seekByMs,
		setVolume,
		toggleMute,
		toggleShowLyrics,
		toggleQueuePane,
		onOpenQueue: openQueueFromOs,
		onOpenLyrics: openLyricsFromOs,
		onOpenUploader: openTrackUploader,
		closeFullscreen,
		toggleFullscreen,
	});

	const libraryStateValue = useMemo(
		() => ({
			localTracks,
			catalogTracks,
			likedIds,
			recentlyPlayedIds,
			playlists,
			lyricsByTrack,
		}),
		[localTracks, catalogTracks, likedIds, recentlyPlayedIds, playlists, lyricsByTrack],
	);

	const playbackStateValue = useMemo(
		() => ({
			currentTrack,
			queue,
			currentQueueIndex,
			isPlaying,
			isShuffle,
			repeatMode,
			crossfadeSec,
			durationOverrides,
		}),
		[
			currentTrack,
			queue,
			currentQueueIndex,
			isPlaying,
			isShuffle,
			repeatMode,
			crossfadeSec,
			durationOverrides,
		],
	);

	const volumeStateValue = useMemo(
		() => ({ volume, isMuted }),
		[volume, isMuted],
	);

	const uiStateValue = useMemo(
		() => ({
			fullscreenPhase,
			fullscreenPane,
			isFullscreenOpen,
			isFullscreenMounted,
			showLyrics: fullscreenPane === "lyrics",
			trackMenuState,
			trackEditorState,
			queueNotice,
		}),
		[
			fullscreenPhase,
			fullscreenPane,
			isFullscreenOpen,
			isFullscreenMounted,
			trackMenuState,
			trackEditorState,
			queueNotice,
		],
	);

	const timeValue = useMemo(
		() => ({
			currentTimeMs,
			durationMs,
			progress: durationMs > 0 ? Math.min(1, currentTimeMs / durationMs) : 0,
		}),
		[currentTimeMs, durationMs],
	);

	const actionsValue = useMemo(
		() => ({
			playTrack,
			playQueue,
			playQueueIndex,
			playTrackNext,
			enqueueTrack,
			moveQueueItem,
			removeFromQueue,
			clearUpcomingQueue,
			togglePlay,
			nextTrack,
			prevTrack,
			seekToMs,
			seekToRatio,
			setVolume,
			toggleMute,
			toggleShuffle,
			cycleRepeat,
			cycleCrossfade,
			toggleLike,
			createPlaylist,
			updatePlaylist,
			deletePlaylist,
			toggleTrackInPlaylist,
			openTrackUploader,
			openTrackEditor,
			closeTrackEditor,
			createLocalTrack,
			editLocalTrack,
			removeLocalTrack,
			openFullscreen,
			openTrackLyrics,
			openTrackMenu,
			closeTrackMenu,
			closeFullscreen,
			toggleFullscreen,
			toggleShowLyrics,
			toggleQueuePane,
			setFullscreenPane,
		}),
		[
			playTrack,
			playQueue,
			playQueueIndex,
			playTrackNext,
			enqueueTrack,
			moveQueueItem,
			removeFromQueue,
			clearUpcomingQueue,
			togglePlay,
			nextTrack,
			prevTrack,
			seekToMs,
			seekToRatio,
			setVolume,
			toggleMute,
			toggleShuffle,
			cycleRepeat,
			cycleCrossfade,
			toggleLike,
			createPlaylist,
			updatePlaylist,
			deletePlaylist,
			toggleTrackInPlaylist,
			openTrackUploader,
			openTrackEditor,
			closeTrackEditor,
			createLocalTrack,
			editLocalTrack,
			removeLocalTrack,
			openFullscreen,
			openTrackLyrics,
			openTrackMenu,
			closeTrackMenu,
			closeFullscreen,
			toggleFullscreen,
			toggleShowLyrics,
			toggleQueuePane,
			setFullscreenPane,
		],
	);

	return (
		<PlayerActionsContext.Provider value={actionsValue}>
			<LibraryStateContext.Provider value={libraryStateValue}>
				<PlaybackStateContext.Provider value={playbackStateValue}>
					<PlayerVolumeContext.Provider value={volumeStateValue}>
						<PlayerUiStateContext.Provider value={uiStateValue}>
							<PlayerTimeContext.Provider value={timeValue}>
								{children}
							</PlayerTimeContext.Provider>
						</PlayerUiStateContext.Provider>
					</PlayerVolumeContext.Provider>
				</PlaybackStateContext.Provider>
			</LibraryStateContext.Provider>
		</PlayerActionsContext.Provider>
	);
}
