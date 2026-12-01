import { useEffect, useRef, useState, useCallback } from "react";
import { syncOsPlaybackPosition } from "../platform/osBridge.js";
import { clampUnit } from "../utils/format.js";

/**
 * Аудио-движок на базе единого экземпляра HTML5 `<audio>` в `useRef`.
 *
 * Оптимизации нагрузки:
 * - Когда вкладка скрыта (`document.hidden`), `timeupdate` не вызывает ререндеры React;
 *   при возвращении пользователя позиция мгновенно синхронизируется по `visibilitychange`.
 * - Все внешние коллбэки и текущие параметры синхронизированы через рефы, поэтому
 *   методы `seekToMs` и `restart` сохраняют стабильные ссылки навсегда.
 * - При отсутствии реального `audio_url` (или ошибке декодирования) автоматически
 *   включается лёгкий таймер-симулятор прогресса с шагом 500мс.
 */
export function useAudioEngine({
	currentTrack,
	isPlaying,
	repeatOne,
	volume,
	isMuted,
	onEnded,
	onDurationDetected,
	onExternalPlay,
	onExternalPause,
}) {
	const trackId = currentTrack?.id ?? null;
	const trackDurationFallback = currentTrack?.duration_ms ?? 0;

	const [playbackTime, setPlaybackTime] = useState({ trackId: null, ms: 0 });
	const [detectedDuration, setDetectedDuration] = useState({
		trackId: null,
		ms: 0,
	});
	const [failedTrackId, setFailedTrackId] = useState(null);

	// Значения привязываются к trackId, чтобы при переключении трека UI сразу видел 0 без лишнего setState
	const currentTimeMs = playbackTime.trackId === trackId ? playbackTime.ms : 0;
	const durationMs =
		detectedDuration.trackId === trackId
			? detectedDuration.ms
			: trackDurationFallback;
	const audioFailed = failedTrackId === trackId;
	const useRealAudio = Boolean(currentTrack?.audio_url) && !audioFailed;

	const audioRef = useRef(null);
	const onEndedRef = useRef(onEnded);
	const onDurationRef = useRef(onDurationDetected);
	const repeatOneRef = useRef(repeatOne);
	const isPlayingRef = useRef(isPlaying);
	const trackIdRef = useRef(trackId);
	const durationMsRef = useRef(durationMs);
	const useRealAudioRef = useRef(useRealAudio);
	const lastOsPosSyncRef = useRef(0);
	const onExternalPlayRef = useRef(onExternalPlay);
	const onExternalPauseRef = useRef(onExternalPause);
	// true между вызовом `audio.play()` и его завершением: паузы в этот момент — следствие
	// смены источника самим движком, а не действия пользователя или ОС
	const pendingPlayRef = useRef(false);

	useEffect(() => {
		onEndedRef.current = onEnded;
		onDurationRef.current = onDurationDetected;
		onExternalPlayRef.current = onExternalPlay;
		onExternalPauseRef.current = onExternalPause;
		repeatOneRef.current = repeatOne;
		isPlayingRef.current = isPlaying;
		trackIdRef.current = trackId;
		durationMsRef.current = durationMs;
		useRealAudioRef.current = useRealAudio;
	});

	/**
	 * Безопасно запускает `audio.play()`:
	 * - `NotSupportedError` помечает трек проблемным (переключение на симулятор);
	 * - `NotAllowedError` (браузер заблокировал автозапуск без жеста пользователя)
	 *   возвращает UI в состояние паузы, чтобы он не показывал «играет» в тишине.
	 */
	const safePlay = useCallback((targetTrackId) => {
		const audio = audioRef.current;
		if (!audio) return;
		pendingPlayRef.current = true;
		audio
			.play()
			.then(() => {
				pendingPlayRef.current = false;
			})
			.catch((err) => {
				pendingPlayRef.current = false;
				if (err?.name === "NotSupportedError") {
					setFailedTrackId(targetTrackId ?? trackIdRef.current);
				} else if (err?.name === "NotAllowedError") {
					onExternalPauseRef.current?.();
				}
			});
	}, []);

	// 1. Инициализация единого экземпляра <audio> на весь жизненный цикл провайдера
	useEffect(() => {
		const audio = new Audio();
		audio.preload = "metadata";
		audioRef.current = audio;

		const syncTimeFromAudio = () => {
			if (!trackIdRef.current) return;
			setPlaybackTime({
				trackId: trackIdRef.current,
				ms: Math.floor(audio.currentTime * 1000),
			});
		};

		const handleTimeUpdate = () => {
			if (document.hidden) return;
			syncTimeFromAudio();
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
			if (!document.hidden && useRealAudioRef.current) {
				syncTimeFromAudio();
			}
		};

		const handleLoadedMetadata = () => {
			if (!Number.isFinite(audio.duration) || audio.duration <= 0) return;
			const detectedMs = Math.floor(audio.duration * 1000);
			const activeId = trackIdRef.current;
			if (!activeId) return;
			setDetectedDuration({ trackId: activeId, ms: detectedMs });
			onDurationRef.current?.(activeId, detectedMs);
			lastOsPosSyncRef.current = performance.now();
			syncOsPlaybackPosition({
				durationMs: detectedMs,
				positionMs: Math.floor((audio.currentTime || 0) * 1000),
				isPlaying: isPlayingRef.current,
			});
		};

		const handleEnded = () => {
			if (repeatOneRef.current) {
				audio.currentTime = 0;
				setPlaybackTime({ trackId: trackIdRef.current, ms: 0 });
				safePlay(trackIdRef.current);
				return;
			}
			onEndedRef.current?.();
		};

		const handleError = () => {
			setFailedTrackId(trackIdRef.current);
		};

		// Браузер/ОС сами запустили или остановили звук (медиа-клавиши, звонок,
		// отключение наушников, прерывание другим приложением) — синхронизируем UI.
		const handlePlay = () => {
			if (!isPlayingRef.current) onExternalPlayRef.current?.();
		};

		const handlePause = () => {
			// Конец трека обрабатывает `ended`, а паузы без источника или во время
			// запуска нового трека — внутренние действия самого движка
			if (audio.ended || pendingPlayRef.current || !audio.getAttribute("src")) return;
			if (isPlayingRef.current) onExternalPauseRef.current?.();
		};

		audio.addEventListener("timeupdate", handleTimeUpdate);
		audio.addEventListener("loadedmetadata", handleLoadedMetadata);
		audio.addEventListener("ended", handleEnded);
		audio.addEventListener("error", handleError);
		audio.addEventListener("play", handlePlay);
		audio.addEventListener("pause", handlePause);
		document.addEventListener("visibilitychange", handleVisibilityChange);

		return () => {
			// Сначала снимаем слушатели, чтобы остановка при размонтировании не дёргала коллбэки
			audio.removeEventListener("timeupdate", handleTimeUpdate);
			audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
			audio.removeEventListener("ended", handleEnded);
			audio.removeEventListener("error", handleError);
			audio.removeEventListener("play", handlePlay);
			audio.removeEventListener("pause", handlePause);
			document.removeEventListener("visibilitychange", handleVisibilityChange);
			audio.pause();
			audio.removeAttribute("src");
			audio.load();
		};
	}, [safePlay]);

	// 2. Нативный loop для бесшовного повтора текущего трека
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio) return;
		audio.loop = Boolean(repeatOne);
	}, [repeatOne]);

	// 3. Синхронизация громкости и режима mute
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio) return;
		audio.volume = clampUnit(volume);
		audio.muted = Boolean(isMuted);
	}, [volume, isMuted]);

	// 4. Смена источника при переключении трека
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio) return;

		if (currentTrack?.audio_url) {
			audio.src = currentTrack.audio_url;
			audio.currentTime = 0;
			audio.loop = Boolean(repeatOneRef.current);
			if (isPlayingRef.current) {
				safePlay(currentTrack.id);
			}
		} else {
			audio.pause();
			audio.removeAttribute("src");
		}
	}, [currentTrack?.id, currentTrack?.audio_url, safePlay]);

	// 5. Управление Play / Pause для реального HTMLAudioElement
	useEffect(() => {
		const audio = audioRef.current;
		if (!audio || !useRealAudio) return;

		if (isPlaying) {
			if (audio.ended) {
				audio.currentTime = 0;
				setPlaybackTime({ trackId: trackIdRef.current, ms: 0 });
			}
			safePlay(trackIdRef.current);
		} else {
			audio.pause();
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
	}, [isPlaying, useRealAudio, safePlay]);

	// 6. Симуляция прогресса (активируется только для мок-треков без рабочего audio_url)
	useEffect(() => {
		if (useRealAudio || !isPlaying || !currentTrack) return;

		const total = currentTrack.duration_ms || 180000;
		const activeId = currentTrack.id;
		let lastTick = performance.now();

		const timerId = setInterval(() => {
			const now = performance.now();
			const delta = now - lastTick;
			lastTick = now;

			setPlaybackTime((prev) => {
				const base = prev.trackId === activeId ? prev.ms : 0;
				const next = base + delta;
				if (next >= total) {
					if (repeatOneRef.current) {
						return { trackId: activeId, ms: 0 };
					}
					// Выносим вызов onEnded из updater-функции setState
					setTimeout(() => onEndedRef.current?.(), 0);
					return { trackId: activeId, ms: total };
				}
				return { trackId: activeId, ms: next };
			});
		}, 500);

		return () => clearInterval(timerId);
	}, [useRealAudio, isPlaying, currentTrack]);

	/** Перемотка на указанную позицию в миллисекундах */
	const seekToMs = useCallback((targetMs) => {
		const safeTotal = durationMsRef.current || 0;
		const clamped = Math.max(0, Math.min(safeTotal, Math.floor(targetMs)));
		setPlaybackTime({ trackId: trackIdRef.current, ms: clamped });

		const audio = audioRef.current;
		if (audio && useRealAudioRef.current && Number.isFinite(audio.duration)) {
			audio.currentTime = clamped / 1000;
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
			setPlaybackTime({ trackId: trackIdRef.current, ms: 0 });
			const audio = audioRef.current;
			if (audio && useRealAudioRef.current) {
				audio.currentTime = 0;
				if (autoPlay) {
					safePlay(trackIdRef.current);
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
		[safePlay],
	);

	return {
		currentTimeMs,
		durationMs,
		seekToMs,
		restart,
	};
}
