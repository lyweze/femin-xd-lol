// ============================================================================
// Хук управления UI-оверлеями плеера (`usePlayerUiManager`)
// Изолирует полноэкранный режим, контекстное меню трека и всплывающие уведомления.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from "react";

const FULLSCREEN_EXIT_MS = 380; // Синхронизировано с плавной CSS-анимацией fsModalExit (340–360ms)
const QUEUE_NOTICE_MS = 1800;

export function usePlayerUiManager() {
	const [fullscreenPhase, setFullscreenPhase] = useState("closed"); // 'closed' | 'open' | 'closing'
	const [fullscreenPane, setFullscreenPane] = useState("lyrics"); // 'cover' | 'lyrics' | 'queue'
	const [trackMenuState, setTrackMenuState] = useState(null); // { track, queueTracks, anchorRect }
	const [queueNotice, setQueueNotice] = useState(null); // { id, message }

	const fullscreenPhaseRef = useRef(fullscreenPhase);
	const fullscreenCloseTimerRef = useRef(null);
	const queueNoticeTimerRef = useRef(null);

	useEffect(() => {
		fullscreenPhaseRef.current = fullscreenPhase;
	});

	useEffect(() => {
		return () => {
			if (fullscreenCloseTimerRef.current) {
				clearTimeout(fullscreenCloseTimerRef.current);
			}
			if (queueNoticeTimerRef.current) {
				clearTimeout(queueNoticeTimerRef.current);
			}
		};
	}, []);

	/** Короткое уведомление о действиях с очередью или локальными треками */
	const showQueueNotice = useCallback((message) => {
		if (queueNoticeTimerRef.current) {
			clearTimeout(queueNoticeTimerRef.current);
		}
		setQueueNotice({ id: Date.now(), message });
		queueNoticeTimerRef.current = setTimeout(() => {
			queueNoticeTimerRef.current = null;
			setQueueNotice(null);
		}, QUEUE_NOTICE_MS);
	}, []);

	/** Открывает полноэкранный плеер в заданном режиме (`"cover" | "lyrics" | "queue"` или boolean) */
	const openFullscreen = useCallback((targetPane = null) => {
		if (fullscreenCloseTimerRef.current) {
			clearTimeout(fullscreenCloseTimerRef.current);
			fullscreenCloseTimerRef.current = null;
		}
		if (targetPane === true || targetPane === "lyrics") {
			setFullscreenPane("lyrics");
		} else if (targetPane === "queue" || targetPane === "cover") {
			setFullscreenPane(targetPane);
		} else if (targetPane === false) {
			setFullscreenPane((prev) => (prev === "queue" ? "cover" : prev));
		}
		setFullscreenPhase("open");
	}, []);

	/** Плавно закрывает полноэкранный плеер */
	const closeFullscreen = useCallback(() => {
		if (fullscreenPhaseRef.current !== "open") return;
		setFullscreenPhase("closing");
		if (fullscreenCloseTimerRef.current) {
			clearTimeout(fullscreenCloseTimerRef.current);
		}
		fullscreenCloseTimerRef.current = setTimeout(() => {
			fullscreenCloseTimerRef.current = null;
			setFullscreenPhase("closed");
		}, FULLSCREEN_EXIT_MS);
	}, []);

	/** Мгновенно закрывает полноэкранный плеер (например, при полном опустошении очереди) */
	const resetFullscreen = useCallback(() => {
		if (fullscreenCloseTimerRef.current) {
			clearTimeout(fullscreenCloseTimerRef.current);
			fullscreenCloseTimerRef.current = null;
		}
		setFullscreenPhase("closed");
	}, []);

	const toggleFullscreen = useCallback(() => {
		if (fullscreenPhaseRef.current === "open") {
			closeFullscreen();
		} else {
			openFullscreen("cover");
		}
	}, [closeFullscreen, openFullscreen]);

	const toggleShowLyrics = useCallback(() => {
		setFullscreenPane((prev) => (prev === "lyrics" ? "cover" : "lyrics"));
	}, []);

	const toggleQueuePane = useCallback(() => {
		setFullscreenPane((prev) => (prev === "queue" ? "cover" : "queue"));
	}, []);

	const openQueueFromOs = useCallback(() => {
		if (fullscreenPhaseRef.current !== "open") {
			openFullscreen("queue");
			return;
		}
		toggleQueuePane();
	}, [openFullscreen, toggleQueuePane]);

	const openLyricsFromOs = useCallback(() => {
		if (fullscreenPhaseRef.current !== "open") {
			openFullscreen("lyrics");
			return;
		}
		toggleShowLyrics();
	}, [openFullscreen, toggleShowLyrics]);

	const openTrackMenu = useCallback((track, queueTracks = null, anchorRect = null) => {
		if (!track) return;
		setTrackMenuState({ track, queueTracks, anchorRect });
	}, []);

	const closeTrackMenu = useCallback(() => {
		setTrackMenuState(null);
	}, []);

	return {
		fullscreenPhase,
		fullscreenPane,
		isFullscreenOpen: fullscreenPhase === "open",
		isFullscreenMounted: fullscreenPhase !== "closed",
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
	};
}
