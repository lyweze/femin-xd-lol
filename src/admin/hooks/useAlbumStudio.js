// ============================================================================
// Хук студии релиза (`useAlbumStudio`): метаданные, обложка, треклист и публикация
// ============================================================================
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { adminApi } from "../../api/adminApi.js";
import { emitCatalogChanged } from "../../services/catalogSync.js";
import {
	computeNextTrackNumber,
	getAlbumPublicationStatus,
	sortAlbumTracks,
} from "../utils/albumHelpers.js";

const STUDIO_POLL_INTERVAL_MS = 3000;

/**
 * Инкапсулирует полный жизненный цикл редактирования альбома:
 * - загрузку карточки альбома и треклиста;
 * - фоновый поллинг статусов треков во время транскодинга;
 * - чеклист готовности к публикации (обложка + >= 1 трек + все `ready`);
 * - оптимистичное перетаскивание треков (`reorderTracks`) с откатом при ошибке.
 */
export function useAlbumStudio(albumId) {
	const [refreshTick, setRefreshTick] = useState(0);
	const [state, setState] = useState(() => ({
		album: null,
		tracks: [],
		fetchedKey: null,
		loadedAtMs: Date.now(),
		error: null,
	}));
	const [isUploadingCover, setIsUploadingCover] = useState(false);
	const [uploadingTrackIds, setUploadingTrackIds] = useState({});
	const [isPublishing, setIsPublishing] = useState(false);

	const activeKey = albumId ? `${albumId}:${refreshTick}` : null;
	const tracksRef = useRef(state.tracks);
	const pendingMutationsRef = useRef(0);

	useEffect(() => {
		tracksRef.current = state.tracks;
	}, [state.tracks]);

	const runMutation = useCallback(async (fn) => {
		pendingMutationsRef.current += 1;
		try {
			return await fn();
		} finally {
			pendingMutationsRef.current -= 1;
		}
	}, []);

	const applyAlbumData = useCallback((key, data) => {
		setState({
			album: data.album,
			tracks: sortAlbumTracks(data.tracks ?? []),
			fetchedKey: key,
			loadedAtMs: Date.now(),
			error: null,
		});
	}, []);

	useEffect(() => {
		if (!albumId || !activeKey) return;
		let cancelled = false;

		adminApi
			.getAlbum(albumId)
			.then((data) => {
				if (!cancelled) applyAlbumData(activeKey, data);
			})
			.catch((err) => {
				if (!cancelled) {
					setState((prev) => ({
						...prev,
						fetchedKey: activeKey,
						error: err,
					}));
				}
			});

		return () => {
			cancelled = true;
		};
	}, [albumId, activeKey, applyAlbumData]);

	const hasProcessingTracks = useMemo(
		() => state.tracks.some((t) => t.status === "processing"),
		[state.tracks],
	);

	// Тихий поллинг каждые 3 с, пока хотя бы один трек находится в обработке
	useEffect(() => {
		if (!albumId || !hasProcessingTracks) return;
		let cancelled = false;

		const timer = setInterval(() => {
			if (pendingMutationsRef.current > 0) return;
			adminApi
				.getAlbum(albumId)
				.then((data) => {
					if (!cancelled && pendingMutationsRef.current === 0) {
						const prevById = new Map(tracksRef.current.map((t) => [t.id, t.status]));
						const statusChanged = (data.tracks ?? []).some(
							(t) => prevById.get(t.id) === "processing" && t.status !== "processing",
						);
						applyAlbumData(activeKey, data);
						if (statusChanged) {
							emitCatalogChanged({ scope: "album", id: albumId, action: "status" });
						}
					}
				})
				.catch(() => {
					// Игнорируем разовые сетевые сбои фонового опроса, чтобы не затирать UI
				});
		}, STUDIO_POLL_INTERVAL_MS);

		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [albumId, hasProcessingTracks, activeKey, applyAlbumData]);

	const { album, tracks, loadedAtMs, error } = state;
	const isLoading = Boolean(albumId) && state.fetchedKey !== activeKey;
	const publicationStatus = getAlbumPublicationStatus(album, loadedAtMs);

	const publishChecklist = useMemo(() => {
		const hasCover = Boolean(album?.cover);
		const hasTracks = tracks.length > 0;
		const allReady = hasTracks && tracks.every((t) => t.status === "ready");
		return {
			hasCover,
			hasTracks,
			allReady,
			canPublish: hasCover && hasTracks && allReady,
		};
	}, [album, tracks]);

	const setTracks = useCallback((updater) => {
		setState((prev) => ({
			...prev,
			tracks: typeof updater === "function" ? updater(prev.tracks) : updater,
		}));
	}, []);

	const setAlbum = useCallback((updater) => {
		setState((prev) => ({
			...prev,
			album: typeof updater === "function" ? updater(prev.album) : updater,
		}));
	}, []);

	const updateAlbum = useCallback(
		async (payload) =>
			runMutation(async () => {
				const { album: updated } = await adminApi.updateAlbum(albumId, payload);
				setAlbum(updated);
				return updated;
			}),
		[albumId, runMutation, setAlbum],
	);

	const uploadCover = useCallback(
		async (file) =>
			runMutation(async () => {
				setIsUploadingCover(true);
				try {
					const { album: updated } = await adminApi.uploadAlbumCover(albumId, file);
					setAlbum(updated);
					return updated;
				} finally {
					setIsUploadingCover(false);
				}
			}),
		[albumId, runMutation, setAlbum],
	);

	const addTrack = useCallback(
		async (payload) =>
			runMutation(async () => {
				const discNo = Math.max(1, Number(payload.disc_no) || 1);
				const trackNo =
					payload.track_no || computeNextTrackNumber(tracksRef.current, discNo);
				const { track } = await adminApi.createTrack({
					album_id: albumId,
					...payload,
					disc_no: discNo,
					track_no: trackNo,
				});
				setState((prev) => ({
					...prev,
					tracks: sortAlbumTracks([...prev.tracks, track]),
					album: prev.album
						? { ...prev.album, track_count: prev.album.track_count + 1 }
						: prev.album,
				}));
				return track;
			}),
		[albumId, runMutation],
	);

	const updateTrack = useCallback(
		async (trackId, payload) =>
			runMutation(async () => {
				const { track } = await adminApi.updateTrack(trackId, payload);
				setTracks((prev) => prev.map((t) => (t.id === trackId ? track : t)));
				return track;
			}),
		[runMutation, setTracks],
	);

	const removeTrack = useCallback(
		async (trackId) =>
			runMutation(async () => {
				await adminApi.deleteTrack(trackId);
				setState((prev) => ({
					...prev,
					tracks: prev.tracks.filter((t) => t.id !== trackId),
					album: prev.album
						? { ...prev.album, track_count: Math.max(0, prev.album.track_count - 1) }
						: prev.album,
				}));
			}),
		[runMutation],
	);

	const uploadTrackAudio = useCallback(
		async (trackId, file) =>
			runMutation(async () => {
				setUploadingTrackIds((prev) => ({ ...prev, [trackId]: true }));
				try {
					const { track } = await adminApi.uploadTrackAudio(trackId, file);
					setTracks((prev) => prev.map((t) => (t.id === trackId ? track : t)));
					return track;
				} finally {
					setUploadingTrackIds((prev) => ({ ...prev, [trackId]: false }));
				}
			}),
		[runMutation, setTracks],
	);

	const reprocessTrack = useCallback(
		async (trackId) =>
			runMutation(async () => {
				const { track } = await adminApi.reprocessTrack(trackId);
				setTracks((prev) => prev.map((t) => (t.id === trackId ? track : t)));
				return track;
			}),
		[runMutation, setTracks],
	);

	const reorderTracks = useCallback(
		async (orderedTracks) =>
			runMutation(async () => {
				const previous = tracksRef.current;
				// Нумеруем треки последовательно внутри каждого диска
				const discCounters = new Map();
				const items = [];
				const optimisticTracks = orderedTracks.map((t) => {
					const discNo = Math.max(1, Number(t.disc_no) || 1);
					const nextNo = (discCounters.get(discNo) ?? 0) + 1;
					discCounters.set(discNo, nextNo);
					items.push({
						track_id: t.id,
						disc_no: discNo,
						track_no: nextNo,
					});
					return { ...t, disc_no: discNo, track_no: nextNo };
				});
				setTracks(sortAlbumTracks(optimisticTracks));
				try {
					const data = await adminApi.setAlbumTrackOrder(albumId, items);
					setTracks(sortAlbumTracks(data?.tracks ?? []));
				} catch (err) {
					// При ошибке API откатываем визуальный порядок обратно
					setTracks(previous);
					throw err;
				}
			}),
		[albumId, runMutation, setTracks],
	);

	const publish = useCallback(
		async (publishedAt = null) =>
			runMutation(async () => {
				setIsPublishing(true);
				try {
					const { album: updated } = await adminApi.publishAlbum(albumId, publishedAt);
					setState((prev) => ({
						...prev,
						album: updated,
						loadedAtMs: Date.now(),
					}));
				} finally {
					setIsPublishing(false);
				}
			}),
		[albumId, runMutation],
	);

	const unpublish = useCallback(
		async () =>
			runMutation(async () => {
				setIsPublishing(true);
				try {
					const { album: updated } = await adminApi.unpublishAlbum(albumId);
					setAlbum(updated);
				} finally {
					setIsPublishing(false);
				}
			}),
		[albumId, runMutation, setAlbum],
	);

	const refresh = useCallback(() => {
		setRefreshTick((t) => t + 1);
	}, []);

	return {
		album,
		tracks,
		isLoading,
		isUploadingCover,
		uploadingTrackIds,
		isPublishing,
		publicationStatus,
		isPublished: publicationStatus.isPublished,
		error,
		publishChecklist,
		refresh,
		updateAlbum,
		uploadCover,
		addTrack,
		updateTrack,
		removeTrack,
		uploadTrackAudio,
		reprocessTrack,
		reorderTracks,
		publish,
		unpublish,
	};
}
