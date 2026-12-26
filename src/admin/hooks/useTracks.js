// ============================================================================
// Хук очереди треков и мониторинга фонового аудио-воркера
// ============================================================================
import { useState, useCallback, useEffect, useMemo } from "react";
import { adminApi } from "../../api/adminApi.js";
import { emitCatalogChanged } from "../../services/catalogSync.js";
import { useCursorList } from "./useCursorList.js";

const WORKER_POLL_INTERVAL_MS = 3500;

/**
 * Управляет списком треков, загрузкой аудио, перезапуском упавших задач и автополлингом,
 * пока в таблице есть треки со статусом `processing`.
 */
export function useTracks(initialFilters = {}) {
	const list = useCursorList(adminApi.listTracks, initialFilters);
	const { items, setItems } = list;
	const [uploadingIds, setUploadingIds] = useState({});

	const processingIdsKey = useMemo(
		() =>
			items
				.filter((t) => t.status === "processing")
				.map((t) => t.id)
				.join(","),
		[items],
	);

	// Тихо опрашиваем только треки в статусе processing, не сбрасывая пагинацию и фильтры
	useEffect(() => {
		if (!processingIdsKey) return;
		let cancelled = false;
		const ids = processingIdsKey.split(",");

		const timer = setInterval(async () => {
			const settled = await Promise.allSettled(ids.map((id) => adminApi.getTrack(id)));
			if (cancelled) return;
			const updatedById = new Map();
			let finishedProcessing = false;
			for (const res of settled) {
				if (res.status === "fulfilled" && res.value?.track) {
					updatedById.set(res.value.track.id, res.value.track);
					if (res.value.track.status !== "processing") {
						finishedProcessing = true;
					}
				}
			}
			if (updatedById.size > 0) {
				setItems((prev) => prev.map((t) => updatedById.get(t.id) ?? t));
			}
			if (finishedProcessing) {
				emitCatalogChanged({ scope: "track", action: "status" });
			}
		}, WORKER_POLL_INTERVAL_MS);

		return () => {
			cancelled = true;
			clearInterval(timer);
		};
	}, [processingIdsKey, setItems]);

	const uploadAudio = useCallback(
		async (trackId, file) => {
			setUploadingIds((prev) => ({ ...prev, [trackId]: true }));
			try {
				const { track } = await adminApi.uploadTrackAudio(trackId, file);
				setItems((prev) => prev.map((t) => (t.id === trackId ? track : t)));
				return track;
			} finally {
				setUploadingIds((prev) => ({ ...prev, [trackId]: false }));
			}
		},
		[setItems],
	);

	const reprocessTrack = useCallback(
		async (trackId) => {
			const { track } = await adminApi.reprocessTrack(trackId);
			setItems((prev) => prev.map((t) => (t.id === trackId ? track : t)));
			return track;
		},
		[setItems],
	);

	const deleteTrack = useCallback(
		async (trackId) => {
			await adminApi.deleteTrack(trackId);
			setItems((prev) => prev.filter((t) => t.id !== trackId));
		},
		[setItems],
	);

	return {
		...list,
		uploadingIds,
		uploadAudio,
		reprocessTrack,
		deleteTrack,
	};
}
