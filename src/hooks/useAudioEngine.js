import { useEffect, useRef, useState, useCallback } from "react";
import { syncOsPlaybackPosition } from "../platform/osBridge.js";
import { clampUnit } from "../utils/format.js";

const PLAY_PAUSE_FADE_MS = 140;
const MIN_CROSSFADE_TRACK_GAP_SEC = 1.5;

/**
 * Плавное изменение громкости `<audio>` (через rAF на активной вкладке и setInterval в фоне).
 * Возвращает функцию отмены анимации.
 */
function runAudioFade({ fromGain, toGain, durationMs, onStep, onComplete }) {
	const safeDuration = Math.max(0, Number(durationMs) || 0);
	if (safeDuration === 0 || Math.abs(toGain - fromGain) < 0.001) {
		onStep(toGain);
		onComplete?.();
		return () => {};
	}

	let cancelled = false;
	let rafId = null;
	let timerId = null;
	const startTime = performance.now();

	const finish = () => {
		if (cancelled) return;
		cancelled = true;
		onStep(toGain);
		onComplete?.();
	};

	const tick = () => {
		if (cancelled) return;
		const elapsed = performance.now() - startTime;
		const t = Math.min(1, elapsed / safeDuration);
		// Плавная кривая ease-out для комфортного восприятия слухом
		const eased = 1 - (1 - t) * (1 - t);
		const gain = fromGain + (toGain - fromGain) * eased;
		onStep(gain);
		if (t >= 1) {
			if (timerId !== null) clearInterval(timerId);
			finish();
			return;
		}
		if (typeof document !== "undefined" && document.hidden) {
			if (timerId === null) {
				timerId = setInterval(tick, 40);
			}
		} else {
			if (timerId !== null) {
				clearInterval(timerId);
				timerId = null;
			}
			rafId = requestAnimationFrame(tick);
		}
	};

	if (typeof document !== "undefined" && document.hidden) {
		timerId = setInterval(tick, 40);
	} else {
		rafId = requestAnimationFrame(tick);
	}

	return () => {
		cancelled = true;
		if (rafId !== null) cancelAnimationFrame(rafId);
		if (timerId !== null) clearInterval(timerId);
	};
}

/**
 * Двухдековый аудио-движок на базе HTML5 `<audio>`:
 * - Мягкий Fade-in / Fade-out (140 мс) при Play / Pause без щелчков;
 * - Опциональный перекрывающийся Crossfade (`crossfadeSec`: 0 / 3 / 6 с) между треками;
 * - Восстановление стартовой позиции (`initialTrackId`, `initialPositionMs`) после F5;
 * - Изоляция ререндеров на скрытой вкладке (`document.hidden`) с мгновенной синхронизацией.
 */
export function useAudioEngine({
	currentTrack,
	isPlaying,
	isAudioLoading = false,
	repeatOne,
	volume,
	isMuted,
	crossfadeSec = 0,
	canAutoAdvance = false,
	initialTrackId = null,
	initialPositionMs = 0,
	onEnded,
	onRepeatLoop,
	onDurationDetected,
	onPlayStateSync,
	onAudioError,
}) {
	const trackId = currentTrack?.id ?? null;
	const trackAudioUrl = currentTrack?.audio_url ?? null;
	const isLocalTrack = Boolean(currentTrack?.is_local);
	const trackDurationFallback = currentTrack?.duration_ms ?? 0;
	const audioSourceKey = trackId && trackAudioUrl ? `${trackId}::${trackAudioUrl}` : null;

	const [playbackTime, setPlaybackTime] = useState(() => ({
		trackId: initialTrackId,
		ms: initialPositionMs > 0 ? initialPositionMs : 0,
	}));
	const [detectedDuration, setDetectedDuration] = useState({
		sourceKey: null,
		ms: 0,
	});
	const [failedSourceKey, setFailedSourceKey] = useState(null);

	const currentTimeMs = playbackTime.trackId === trackId ? playbackTime.ms : 0;
	const durationMs =
		detectedDuration.sourceKey === audioSourceKey
			? detectedDuration.ms
			: trackDurationFallback;
	const audioFailed = Boolean(audioSourceKey) && failedSourceKey === audioSourceKey;
	const useRealAudio = Boolean(trackAudioUrl) && !audioFailed;

	const audioRef = useRef(null);
	const outgoingAudioRef = useRef(null);
	const activeGainRef = useRef(1);
	const outgoingGainRef = useRef(0);
	const cancelActiveFadeRef = useRef(() => {});
	const cancelOutgoingFadeRef = useRef(() => {});
	const attachListenersRef = useRef(() => {});
	const detachListenersRef = useRef(() => {});

	const onEndedRef = useRef(onEnded);
	const onRepeatLoopRef = useRef(onRepeatLoop);
	const onDurationRef = useRef(onDurationDetected);
	const onPlayStateSyncRef = useRef(onPlayStateSync);
	const onAudioErrorRef = useRef(onAudioError);
	const repeatOneRef = useRef(repeatOne);
	const isPlayingRef = useRef(isPlaying);
	const volumeRef = useRef(volume);
	const isMutedRef = useRef(isMuted);
	const crossfadeSecRef = useRef(crossfadeSec);
	const canAutoAdvanceRef = useRef(canAutoAdvance);
	const trackIdRef = useRef(trackId);
	const audioSourceKeyRef = useRef(audioSourceKey);
	const durationMsRef = useRef(durationMs);
	const useRealAudioRef = useRef(useRealAudio);
	const playbackTimeRef = useRef(playbackTime);
	const hasSourceRef = useRef(false);
	const handledPlayForKeyRef = useRef(null);
	const pendingSeekMsRef = useRef(
		initialTrackId && initialPositionMs > 0 ? initialPositionMs : null,
	);
	const initialRestoreTrackIdRef = useRef(
		initialTrackId && initialPositionMs > 0 ? initialTrackId : null,
	);
	const pendingCrossfadeInSecRef = useRef(0);
	const crossfadeTriggeredKeyRef = useRef(null);
	const suppressNativeSyncUntilRef = useRef(0);
	const lastOsPosSyncRef = useRef(0);

	useEffect(() => {
		onEndedRef.current = onEnded;
		onRepeatLoopRef.current = onRepeatLoop;
		onDurationRef.current = onDurationDetected;
		onPlayStateSyncRef.current = onPlayStateSync;
		onAudioErrorRef.current = onAudioError;
		repeatOneRef.current = repeatOne;
		isPlayingRef.current = isPlaying;
		volumeRef.current = volume;
		isMutedRef.current = isMuted;
		crossfadeSecRef.current = crossfadeSec;
		canAutoAdvanceRef.current = canAutoAdvance;
		trackIdRef.current = trackId;
		audioSourceKeyRef.current = audioSourceKey;
		durationMsRef.current = durationMs;
		useRealAudioRef.current = useRealAudio;
		playbackTimeRef.current = playbackTime;
	});

	const getTargetVolume = useCallback(
		() => (isMutedRef.current ? 0 : clampUnit(volumeRef.current)),
		[],
	);

	const applyAudioVolume = useCallback(
		(audio, gain) => {
			if (!audio) return;
			audio.muted = Boolean(isMutedRef.current);
			audio.volume = clampUnit(gain * getTargetVolume());
		},
		[getTargetVolume],
	);

	const stopOutgoingDeck = useCallback(() => {
		cancelOutgoingFadeRef.current();
		cancelOutgoingFadeRef.current = () => {};
		const outgoing = outgoingAudioRef.current;
		if (outgoing) {
			outgoingAudioRef.current = null;
			outgoingGainRef.current = 0;
			outgoing.pause();
			outgoing.removeAttribute("src");
			outgoing.load();
		}
	}, []);

	/**
	 * Безопасно запускает `audio.play()` с мягким Fade-in (140 мс или длина кроссфейда).
	 */
	const safePlay = useCallback(
		(targetSourceKey, { fadeMs = PLAY_PAUSE_FADE_MS } = {}) => {
			const audio = audioRef.current;
			if (!audio || !hasSourceRef.current) return;

			cancelActiveFadeRef.current();
			cancelActiveFadeRef.current = () => {};

			const shouldFade = fadeMs > 0 && !isMutedRef.current && getTargetVolume() > 0;
			const startGain = shouldFade ? (audio.paused ? 0 : activeGainRef.current) : 1;
			activeGainRef.current = startGain;
			applyAudioVolume(audio, startGain);

			audio
				.play()
				.then(() => {
					if (audioRef.current !== audio || !isPlayingRef.current) {
						// Если пауза или смена деки случилась до завершения play() — гарантированно глушим
						if (audioRef.current === audio) {
							audio.pause();
						}
						return;
					}
					if (shouldFade && startGain < 1) {
						cancelActiveFadeRef.current = runAudioFade({
							fromGain: startGain,
							toGain: 1,
							durationMs: fadeMs,
							onStep: (gain) => {
								activeGainRef.current = gain;
								applyAudioVolume(audio, gain);
							},
						});
					} else {
						activeGainRef.current = 1;
						applyAudioVolume(audio, 1);
					}
				})
				.catch((err) => {
					if (audioRef.current !== audio) return;
					if (err?.name === "NotSupportedError") {
						const failedKey = targetSourceKey ?? audioSourceKeyRef.current;
						setFailedSourceKey(failedKey);
						onPlayStateSyncRef.current?.(false);
						onAudioErrorRef.current?.(trackIdRef.current, failedKey);
					} else if (err?.name === "NotAllowedError") {
						onPlayStateSyncRef.current?.(false);
					}
				});
		},
		[applyAudioVolume, getTargetVolume],
	);

	// 1. Инициализация двухдекового `<audio>` и слушателей событий
	useEffect(() => {
		const syncTimeFromAudio = (audio) => {
			if (!trackIdRef.current || !hasSourceRef.current || audioRef.current !== audio) return;
			setPlaybackTime({
				trackId: trackIdRef.current,
				ms: Math.floor(audio.currentTime * 1000),
			});
		};

		const beginCrossfadeToNext = (currentAudio, remainingSec) => {
			stopOutgoingDeck();
			cancelActiveFadeRef.current();
			cancelActiveFadeRef.current = () => {};

			// Отвязываем старую деку от основных событий и переводим в плавное затухание
			detachListenersRef.current(currentAudio);
			outgoingAudioRef.current = currentAudio;
			const startOutGain = activeGainRef.current;
			outgoingGainRef.current = startOutGain;

			cancelOutgoingFadeRef.current = runAudioFade({
				fromGain: startOutGain,
				toGain: 0,
				durationMs: Math.max(250, Math.floor(remainingSec * 1000)),
				onStep: (gain) => {
					outgoingGainRef.current = gain;
					applyAudioVolume(currentAudio, gain);
				},
				onComplete: () => {
					if (outgoingAudioRef.current === currentAudio) {
						outgoingAudioRef.current = null;
					}
					outgoingGainRef.current = 0;
					currentAudio.pause();
					currentAudio.removeAttribute("src");
					currentAudio.load();
				},
			});

			// Создаём свежую активную деку для входящего трека
			const freshAudio = new Audio();
			freshAudio.preload = "metadata";
			freshAudio.muted = Boolean(isMutedRef.current);
			freshAudio.volume = 0;
			attachListenersRef.current(freshAudio);
			audioRef.current = freshAudio;
			hasSourceRef.current = false;
			activeGainRef.current = 0;
			pendingCrossfadeInSecRef.current = Math.min(crossfadeSecRef.current, remainingSec);

			onEndedRef.current?.();
		};

		const handleTimeUpdate = (event) => {
			const audio = event.currentTarget;
			if (audioRef.current !== audio || !hasSourceRef.current) return;

			// Проверяем старт кроссфейда даже на скрытой вкладке
			const fadeSec = crossfadeSecRef.current;
			if (
				fadeSec > 0 &&
				isPlayingRef.current &&
				canAutoAdvanceRef.current &&
				!repeatOneRef.current &&
				Number.isFinite(audio.duration) &&
				audio.duration > fadeSec + MIN_CROSSFADE_TRACK_GAP_SEC
			) {
				const remainingSec = audio.duration - audio.currentTime;
				const activeKey = audioSourceKeyRef.current;
				if (
					remainingSec <= fadeSec &&
					remainingSec > 0.15 &&
					activeKey &&
					crossfadeTriggeredKeyRef.current !== activeKey
				) {
					crossfadeTriggeredKeyRef.current = activeKey;
					beginCrossfadeToNext(audio, remainingSec);
					return;
				}
			}

			if (document.hidden) return;
			syncTimeFromAudio(audio);
			const now = performance.now();
			if (
				now - lastOsPosSyncRef.current >= 1500 &&
				Number.isFinite(audio.duration) &&
				audio.duration > 0
			) {
				lastOsPosSyncRef.current = now;
				syncOsPlaybackPosition({
					durationMs: Math.floor(audio.duration * 1000),
					positionMs: Math.floor(audio.currentTime * 1000),
					isPlaying: isPlayingRef.current,
				});
			}
		};

		const handleVisibilityChange = () => {
			const audio = audioRef.current;
			if (!document.hidden && audio && useRealAudioRef.current && hasSourceRef.current) {
				syncTimeFromAudio(audio);
			}
		};

		const handleLoadedMetadata = (event) => {
			const audio = event.currentTarget;
			if (
				audioRef.current !== audio ||
				!hasSourceRef.current ||
				!Number.isFinite(audio.duration) ||
				audio.duration <= 0
			) {
				return;
			}
			const detectedMs = Math.floor(audio.duration * 1000);
			const activeId = trackIdRef.current;
			const activeKey = audioSourceKeyRef.current;
			if (!activeId || !activeKey) return;

			if (pendingSeekMsRef.current !== null) {
				const targetMs = Math.max(0, Math.min(detectedMs, pendingSeekMsRef.current));
				pendingSeekMsRef.current = null;
				audio.currentTime = targetMs / 1000;
				setPlaybackTime({ trackId: activeId, ms: targetMs });
			}

			setFailedSourceKey((prev) => (prev === activeKey ? null : prev));
			setDetectedDuration({ sourceKey: activeKey, ms: detectedMs });
			onDurationRef.current?.(activeId, detectedMs);
			lastOsPosSyncRef.current = performance.now();
			syncOsPlaybackPosition({
				durationMs: detectedMs,
				positionMs: Math.floor((audio.currentTime || 0) * 1000),
				isPlaying: isPlayingRef.current,
			});
		};

		const handleEnded = (event) => {
			const audio = event.currentTarget;
			if (audioRef.current !== audio || !hasSourceRef.current) return;
			if (repeatOneRef.current) {
				onRepeatLoopRef.current?.();
				audio.currentTime = 0;
				setPlaybackTime({ trackId: trackIdRef.current, ms: 0 });
				safePlay(audioSourceKeyRef.current, { fadeMs: 0 });
				return;
			}
			onEndedRef.current?.();
		};

		const handleError = (event) => {
			const audio = event.currentTarget;
			if (audioRef.current !== audio || !hasSourceRef.current) return;
			const failedKey = audioSourceKeyRef.current;
			setFailedSourceKey(failedKey);
			if (isPlayingRef.current) {
				onPlayStateSyncRef.current?.(false);
			}
			onAudioErrorRef.current?.(trackIdRef.current, failedKey);
		};

		const handleNativePause = (event) => {
			const audio = event.currentTarget;
			if (
				audioRef.current !== audio ||
				!hasSourceRef.current ||
				!isPlayingRef.current ||
				audio.ended ||
				audio.readyState === 0 ||
				performance.now() < suppressNativeSyncUntilRef.current
			) {
				return;
			}
			onPlayStateSyncRef.current?.(false);
		};

		const handleNativePlay = (event) => {
			const audio = event.currentTarget;
			if (
				audioRef.current !== audio ||
				!hasSourceRef.current ||
				isPlayingRef.current ||
				performance.now() < suppressNativeSyncUntilRef.current
			) {
				return;
			}
			onPlayStateSyncRef.current?.(true);
		};

		attachListenersRef.current = (audio) => {
			audio.addEventListener("timeupdate", handleTimeUpdate);
			audio.addEventListener("loadedmetadata", handleLoadedMetadata);
			audio.addEventListener("ended", handleEnded);
			audio.addEventListener("error", handleError);
			audio.addEventListener("pause", handleNativePause);
			audio.addEventListener("play", handleNativePlay);
		};

		detachListenersRef.current = (audio) => {
			audio.removeEventListener("timeupdate", handleTimeUpdate);
			audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
			audio.removeEventListener("ended", handleEnded);
			audio.removeEventListener("error", handleError);
			audio.removeEventListener("pause", handleNativePause);
			audio.removeEventListener("play", handleNativePlay);
		};

		const audio = new Audio();
		audio.preload = "metadata";
		audioRef.current = audio;
		attachListenersRef.current(audio);
		document.addEventListener("visibilitychange", handleVisibilityChange);

		return () => {
			hasSourceRef.current = false;
			cancelActiveFadeRef.current();
			stopOutgoingDeck();
			const current = audioRef.current;
			if (current) {
				current.pause();
				current.removeAttribute("src");
				current.load();
				detachListenersRef.current(current);
			}
			document.removeEventListener("visibilitychange", handleVisibilityChange);
		};
	}, [applyAudioVolume, safePlay, stopOutgoingDeck]);

	// 2. Нативный loop для бесшовного повтора текущего трека
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio) return;
		audio.loop = Boolean(repeatOne);
	}, [repeatOne]);

	// 3. Синхронизация громкости и режима mute (включая активный и затухающий треки)
	useEffect(() => {
		applyAudioVolume(audioRef.current, activeGainRef.current);
		if (outgoingAudioRef.current) {
			applyAudioVolume(outgoingAudioRef.current, outgoingGainRef.current);
		}
	}, [volume, isMuted, applyAudioVolume]);

	// 4. Смена источника при переключении трека или обновлении audio_url
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio) return;

		// Если это локальный трек, который ещё догружается из IndexedDB во время кроссфейда —
		// сохраняем pendingCrossfadeInSecRef и не обрываем затухание предыдущего трека
		if (!trackAudioUrl && isLocalTrack && isAudioLoading) {
			hasSourceRef.current = false;
			handledPlayForKeyRef.current = null;
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
			return;
		}

		const isCrossfadeArrival = pendingCrossfadeInSecRef.current > 0;
		const fadeInMs = isCrossfadeArrival
			? Math.floor(pendingCrossfadeInSecRef.current * 1000)
			: PLAY_PAUSE_FADE_MS;
		pendingCrossfadeInSecRef.current = 0;

		// При ручном переключении трека сразу останавливаем старый кроссфейд, если он шёл
		if (!isCrossfadeArrival) {
			stopOutgoingDeck();
		}

		cancelActiveFadeRef.current();
		cancelActiveFadeRef.current = () => {};
		crossfadeTriggeredKeyRef.current = null;

		// Сохраняем восстановленную позицию после F5 только для первого стартового трека
		if (initialRestoreTrackIdRef.current && initialRestoreTrackIdRef.current === trackId) {
			if (trackAudioUrl) {
				initialRestoreTrackIdRef.current = null;
			}
		} else {
			pendingSeekMsRef.current = null;
		}

		suppressNativeSyncUntilRef.current = performance.now() + 220;

		if (trackAudioUrl) {
			hasSourceRef.current = true;
			audio.src = trackAudioUrl;
			audio.currentTime = 0;
			audio.loop = Boolean(repeatOneRef.current);
			if (isPlayingRef.current) {
				handledPlayForKeyRef.current = audioSourceKey;
				safePlay(audioSourceKey, { fadeMs: fadeInMs });
			} else {
				handledPlayForKeyRef.current = null;
				activeGainRef.current = 1;
				applyAudioVolume(audio, 1);
			}
		} else {
			hasSourceRef.current = false;
			handledPlayForKeyRef.current = null;
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
		}
	}, [
		trackId,
		trackAudioUrl,
		audioSourceKey,
		isLocalTrack,
		isAudioLoading,
		applyAudioVolume,
		safePlay,
		stopOutgoingDeck,
	]);

	// 5. Управление Play / Pause с мягким Fade-in / Fade-out (140 мс)
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio || !useRealAudio || !hasSourceRef.current) return;

		if (isPlaying) {
			// Если эффект #4 уже запустил этот источник в текущем рендере (в т.ч. с кроссфейдом) — не перебиваем fadeMs
			if (handledPlayForKeyRef.current === audioSourceKeyRef.current) {
				handledPlayForKeyRef.current = null;
				return;
			}
			suppressNativeSyncUntilRef.current = performance.now() + 260;
			if (audio.ended) {
				audio.currentTime = 0;
				setPlaybackTime({ trackId: trackIdRef.current, ms: 0 });
			}
			safePlay(audioSourceKeyRef.current, { fadeMs: PLAY_PAUSE_FADE_MS });
		} else {
			handledPlayForKeyRef.current = null;
			suppressNativeSyncUntilRef.current = performance.now() + 260;
			stopOutgoingDeck();
			cancelActiveFadeRef.current();
			cancelActiveFadeRef.current = () => {};

			const shouldFadeOut =
				!audio.paused && !audio.ended && !isMutedRef.current && getTargetVolume() > 0;

			if (shouldFadeOut) {
				const startGain = activeGainRef.current;
				cancelActiveFadeRef.current = runAudioFade({
					fromGain: startGain,
					toGain: 0,
					durationMs: PLAY_PAUSE_FADE_MS,
					onStep: (gain) => {
						activeGainRef.current = gain;
						applyAudioVolume(audio, gain);
					},
					onComplete: () => {
						if (audioRef.current !== audio || isPlayingRef.current) return;
						suppressNativeSyncUntilRef.current = performance.now() + 120;
						audio.pause();
						activeGainRef.current = 1;
						applyAudioVolume(audio, 1);
					},
				});
			} else {
				audio.pause();
				activeGainRef.current = 1;
				applyAudioVolume(audio, 1);
			}
		}

		const dur =
			Number.isFinite(audio.duration) && audio.duration > 0
				? Math.floor(audio.duration * 1000)
				: durationMsRef.current;
		if (dur > 0) {
			lastOsPosSyncRef.current = performance.now();
			syncOsPlaybackPosition({
				durationMs: dur,
				positionMs: Math.floor((audio.currentTime || 0) * 1000),
				isPlaying,
			});
		}
	}, [isPlaying, useRealAudio, applyAudioVolume, getTargetVolume, safePlay, stopOutgoingDeck]);

	// 6. Симуляция прогресса (только для демо-треков без audio_url; при ошибке реального потока не имитируем воспроизведение)
	useEffect(() => {
		if (trackAudioUrl || useRealAudio || isAudioLoading || isLocalTrack || !isPlaying || !trackId) {
			return;
		}

		const total = trackDurationFallback || 180000;
		const activeId = trackId;
		let lastTick = performance.now();
		let elapsed =
			playbackTimeRef.current.trackId === activeId ? playbackTimeRef.current.ms : 0;

		const timerId = setInterval(() => {
			const now = performance.now();
			const delta = now - lastTick;
			lastTick = now;

			elapsed += delta;
			if (elapsed >= total) {
				if (repeatOneRef.current) {
					elapsed = 0;
					setPlaybackTime({ trackId: activeId, ms: 0 });
					return;
				}
				clearInterval(timerId);
				setPlaybackTime({ trackId: activeId, ms: total });
				onEndedRef.current?.();
				return;
			}
			setPlaybackTime({ trackId: activeId, ms: elapsed });
		}, 500);

		return () => clearInterval(timerId);
	}, [trackAudioUrl, useRealAudio, isAudioLoading, isLocalTrack, isPlaying, trackId, trackDurationFallback]);

	/** Перемотка на указанную позицию в миллисекундах */
	const seekToMs = useCallback((targetMs) => {
		const safeTotal = durationMsRef.current || 0;
		const clamped = Math.max(0, Math.min(safeTotal, Math.floor(targetMs)));
		setPlaybackTime({ trackId: trackIdRef.current, ms: clamped });

		const audio = audioRef.current;
		if (audio && useRealAudioRef.current && hasSourceRef.current) {
			if (Number.isFinite(audio.duration) && audio.duration > 0) {
				pendingSeekMsRef.current = null;
				audio.currentTime = clamped / 1000;
				// Если отмотали назад от зоны кроссфейда — разрешаем кроссфейд снова
				if (audio.duration - clamped / 1000 > crossfadeSecRef.current + 0.5) {
					crossfadeTriggeredKeyRef.current = null;
				}
			} else {
				pendingSeekMsRef.current = clamped;
			}
		}
		if (safeTotal > 0) {
			lastOsPosSyncRef.current = performance.now();
			syncOsPlaybackPosition({
				durationMs: safeTotal,
				positionMs: clamped,
				isPlaying: isPlayingRef.current,
			});
		}
	}, []);

	/** Перезапуск текущего трека с 00:00 */
	const restart = useCallback(
		(autoPlay = true) => {
			setFailedSourceKey(null);
			pendingSeekMsRef.current = null;
			crossfadeTriggeredKeyRef.current = null;
			stopOutgoingDeck();
			setPlaybackTime({ trackId: trackIdRef.current, ms: 0 });
			const audio = audioRef.current;
			if (audio && useRealAudioRef.current && hasSourceRef.current) {
				audio.currentTime = 0;
				if (autoPlay) {
					safePlay(audioSourceKeyRef.current, { fadeMs: PLAY_PAUSE_FADE_MS });
				}
			}
			if (durationMsRef.current > 0) {
				lastOsPosSyncRef.current = performance.now();
				syncOsPlaybackPosition({
					durationMs: durationMsRef.current,
					positionMs: 0,
					isPlaying: Boolean(autoPlay || isPlayingRef.current),
				});
			}
		},
		[safePlay, stopOutgoingDeck],
	);

	return {
		currentTimeMs,
		durationMs,
		seekToMs,
		restart,
	};
}
