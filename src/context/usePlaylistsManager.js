// ============================================================================
// Хук управления пользовательскими плейлистами и их обложками (`usePlaylistsManager`)
// Синхронизирует структуру плейлистов с `localStorage`, а тяжёлые кастомные обложки
// выносит в IndexedDB (`playlist_covers`) с автоматической миграцией старых записей.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from "react";
import {
	deletePlaylistCoverFromIdb,
	isDataCover,
	pruneOrphanedPlaylistCoversInIdb,
	readAllPlaylistCoversFromIdb,
	savePlaylistCoverInIdb,
} from "../services/localMediaDb.js";
import {
	applyPlaylistPatch,
	buildUserPlaylist,
	readStoredPlaylists,
	writeStoredPlaylists,
} from "./playerPlaylists.js";

export function usePlaylistsManager({ userId = null, isLiveMode = false } = {}) {
	const [playlists, setPlaylists] = useState(() => readStoredPlaylists(userId, isLiveMode));
	const playlistsRef = useRef(playlists);
	const idbCoverIdsRef = useRef(new Set());
	const coverOpSeqRef = useRef(new Map());

	useEffect(() => {
		playlistsRef.current = playlists;
		writeStoredPlaylists(playlists, idbCoverIdsRef.current, userId, isLiveMode);
	}, [playlists, userId, isLiveMode]);

	// Гидратация обложек из IndexedDB + одноразовая миграция старых data-URI из localStorage
	useEffect(() => {
		let cancelled = false;

		(async () => {
			const currentList = playlistsRef.current;
			const activeIds = new Set(currentList.map((pl) => pl.id));
			const coversFromIdb = await readAllPlaylistCoversFromIdb();
			if (cancelled) return;

			for (const id of coversFromIdb.keys()) {
				if (activeIds.has(id)) {
					idbCoverIdsRef.current.add(id);
				}
			}

			let migratedAny = false;
			for (const pl of currentList) {
				if (isDataCover(pl.cover) && !coversFromIdb.has(pl.id)) {
					const saved = await savePlaylistCoverInIdb(pl.id, pl.cover);
					if (cancelled) return;
					if (saved) {
						idbCoverIdsRef.current.add(pl.id);
						migratedAny = true;
					}
				}
			}

			if (migratedAny) {
				writeStoredPlaylists(
					playlistsRef.current,
					idbCoverIdsRef.current,
					userId,
					isLiveMode,
				);
			}

			if (coversFromIdb.size > 0) {
				setPlaylists((prev) => {
					let changed = false;
					const next = prev.map((pl) => {
						if (pl.cover) return pl;
						const idbCover = coversFromIdb.get(pl.id);
						if (!idbCover) return pl;
						changed = true;
						return { ...pl, cover: idbCover, has_custom_cover: true };
					});
					return changed ? next : prev;
				});
			}

			void pruneOrphanedPlaylistCoversInIdb(activeIds);
		})();

		return () => {
			cancelled = true;
		};
	}, [userId, isLiveMode]);

	const persistCoverAsync = useCallback((playlistId, cover) => {
		const seq = (coverOpSeqRef.current.get(playlistId) ?? 0) + 1;
		coverOpSeqRef.current.set(playlistId, seq);

		if (!cover) {
			idbCoverIdsRef.current.delete(playlistId);
			void deletePlaylistCoverFromIdb(playlistId);
			return;
		}
		if (!isDataCover(cover)) {
			idbCoverIdsRef.current.delete(playlistId);
			return;
		}

		savePlaylistCoverInIdb(playlistId, cover).then((saved) => {
			if (!saved || coverOpSeqRef.current.get(playlistId) !== seq) return;
			idbCoverIdsRef.current.add(playlistId);
			writeStoredPlaylists(
				playlistsRef.current,
				idbCoverIdsRef.current,
				userId,
				isLiveMode,
			);
		});
	}, [userId, isLiveMode]);

	const createPlaylist = useCallback(
		(payload) => {
			const created = buildUserPlaylist(payload);
			setPlaylists((prev) => [...prev, created]);
			if (isDataCover(created.cover)) {
				persistCoverAsync(created.id, created.cover);
			}
			return created;
		},
		[persistCoverAsync],
	);

	const updatePlaylist = useCallback(
		(playlistId, patch) => {
			setPlaylists((prev) => applyPlaylistPatch(prev, playlistId, patch));
			if (patch.cover !== undefined) {
				persistCoverAsync(playlistId, patch.cover);
			}
		},
		[persistCoverAsync],
	);

	const deletePlaylist = useCallback(
		(playlistId) => {
			setPlaylists((prev) => prev.filter((pl) => pl.id !== playlistId));
			persistCoverAsync(playlistId, null);
		},
		[persistCoverAsync],
	);

	const removeTrackFromPlaylists = useCallback((trackId) => {
		setPlaylists((prev) => {
			let modified = false;
			const next = prev.map((pl) => {
				if (!pl.track_ids?.includes(trackId)) return pl;
				modified = true;
				return { ...pl, track_ids: pl.track_ids.filter((id) => id !== trackId) };
			});
			return modified ? next : prev;
		});
	}, []);

	/** Добавляет или удаляет трек из указанного плейлиста, возвращая результат для тоста */
	const toggleTrackInPlaylist = useCallback((playlistId, trackId) => {
		if (!playlistId || !trackId) return null;
		const target = playlistsRef.current.find((pl) => pl.id === playlistId);
		if (!target) return null;
		const exists = (target.track_ids ?? []).includes(trackId);
		setPlaylists((prev) =>
			prev.map((pl) => {
				if (pl.id !== playlistId) return pl;
				const ids = pl.track_ids ?? [];
				const nextIds = ids.includes(trackId)
					? ids.filter((id) => id !== trackId)
					: [...ids, trackId];
				return { ...pl, track_ids: nextIds };
			}),
		);
		return { added: !exists, playlistTitle: target.title };
	}, []);

	return {
		playlists,
		createPlaylist,
		updatePlaylist,
		deletePlaylist,
		removeTrackFromPlaylists,
		toggleTrackInPlaylist,
	};
}
