// ============================================================================
// Хук управления серверным Live-каталогом плеера (`useLiveCatalog`)
// Инкапсулирует гидратацию витрины, cursor-пагинацию альбомов, подписку
// на `catalogSync`, ленивую подгрузку текстов, учёт прослушиваний и обработку 404.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from "react";
import { fetchLiveCatalogSnapshot } from "../api/musicApi.js";
import { playerApi } from "../api/playerApi.js";
import { subscribeCatalogChanges } from "../services/catalogSync.js";

/**
 * Управляет данными серверного каталога (`albums`, `tracks`, `historyItems`),
 * ленивой загрузкой текстов песен и отправкой событий прослушивания.
 */
export function useLiveCatalog({
	isLiveMode,
	isAuthenticated,
	lyricsByTrackRef,
	onLyricsLoaded,
	onLyricsInvalidated,
	onTracksUnavailable,
	onSnapshotApplied,
	onNotice,
}) {
	const [serverCatalog, setServerCatalog] = useState(() => ({
		albums: [],
		albumsNextCursor: null,
		tracks: [],
		historyItems: [],
		isLoading: Boolean(isLiveMode && isAuthenticated),
		error: null,
	}));
	const [catalogRevision, setCatalogRevision] = useState(0);
	const lyricsFetchInflightRef = useRef(new Map());

	const callbacksRef = useRef({
		onLyricsLoaded,
		onLyricsInvalidated,
		onTracksUnavailable,
		onSnapshotApplied,
		onNotice,
	});
	useEffect(() => {
		callbacksRef.current = {
			onLyricsLoaded,
			onLyricsInvalidated,
			onTracksUnavailable,
			onSnapshotApplied,
			onNotice,
		};
	});

	const refreshCatalog = useCallback(() => {
		setCatalogRevision((rev) => rev + 1);
	}, []);

	// Подписка на события инвалидации каталога из Admin Studio
	useEffect(() => {
		if (!isLiveMode || !isAuthenticated) return undefined;
		return subscribeCatalogChanges((event) => {
			setCatalogRevision((rev) => rev + 1);
			if (event.scope === "lyrics" && event.id) {
				callbacksRef.current.onLyricsInvalidated?.(event.id);
			} else if (
				event.scope === "album" &&
				(event.action === "unpublish" || event.action === "delete") &&
				event.id
			) {
				callbacksRef.current.onTracksUnavailable?.((t) => t.album_id === event.id);
			} else if (event.scope === "track" && event.action === "delete" && event.id) {
				callbacksRef.current.onTracksUnavailable?.((t) => t.id === event.id);
			}
		});
	}, [isLiveMode, isAuthenticated]);

	// Первичная гидратация и обновление витрины при росте `catalogRevision`
	useEffect(() => {
		if (!isLiveMode || !isAuthenticated) return undefined;
		const controller = new AbortController();

		fetchLiveCatalogSnapshot({ signal: controller.signal })
			.then((snapshot) => {
				if (controller.signal.aborted) return;
				setServerCatalog({
					albums: snapshot.albums,
					albumsNextCursor: snapshot.albumsNextCursor,
					tracks: snapshot.tracks,
					historyItems: snapshot.historyItems,
					isLoading: false,
					error: null,
				});
				callbacksRef.current.onSnapshotApplied?.(snapshot.tracks);
			})
			.catch((err) => {
				if (controller.signal.aborted) return;
				setServerCatalog((prev) => ({
					...prev,
					isLoading: false,
					error: err,
				}));
			});

		return () => controller.abort();
	}, [isLiveMode, isAuthenticated, catalogRevision]);

	const loadMoreAlbums = useCallback(async () => {
		if (!isLiveMode || !serverCatalog.albumsNextCursor) return;
		const page = await playerApi.listAlbums({
			limit: 20,
			cursor: serverCatalog.albumsNextCursor,
		});
		const newAlbums = page.items ?? [];
		const details = await Promise.allSettled(
			newAlbums.slice(0, 8).map((al) => playerApi.getAlbum(al.id)),
		);
		const extraTracks = [];
		for (const res of details) {
			if (res.status === "fulfilled") {
				extraTracks.push(...(res.value.tracks ?? []));
			}
		}
		setServerCatalog((prev) => {
			const albumIds = new Set(prev.albums.map((a) => a.id));
			const trackIds = new Set(prev.tracks.map((t) => t.id));
			return {
				...prev,
				albums: [...prev.albums, ...newAlbums.filter((a) => !albumIds.has(a.id))],
				albumsNextCursor: page.next_cursor ?? null,
				tracks: [...prev.tracks, ...extraTracks.filter((t) => !trackIds.has(t.id))],
			};
		});
	}, [isLiveMode, serverCatalog.albumsNextCursor]);

	// Ленивая загрузка языковых версий текста с дедупликацией параллельных запросов
	const loadTrackLyrics = useCallback(
		async (track, language = null) => {
			if (!track?.id || !isLiveMode || track.is_local || !isAuthenticated) return null;
			const langs = track.lyrics_languages ?? [];
			if (langs.length === 0) return null;

			const targetLang = language || langs[0];
			const existing = lyricsByTrackRef.current?.[track.id] ?? [];
			const cached = existing.find((item) => item.language === targetLang);
			if (cached) return cached;

			const inflightKey = `${track.id}:${targetLang}`;
			const inflight = lyricsFetchInflightRef.current.get(inflightKey);
			if (inflight) return inflight;

			const promise = playerApi
				.getTrackLyrics(track.id, language)
				.then((lyrics) => {
					if (lyrics) {
						callbacksRef.current.onLyricsLoaded?.(track.id, lyrics);
					}
					return lyrics;
				})
				.catch(() => null)
				.finally(() => {
					lyricsFetchInflightRef.current.delete(inflightKey);
				});

			lyricsFetchInflightRef.current.set(inflightKey, promise);
			return promise;
		},
		[isLiveMode, isAuthenticated, lyricsByTrackRef],
	);

	const reportPlay = useCallback(
		(trackId, msListened, { keepalive } = {}) => {
			if (!isLiveMode || !isAuthenticated) return;
			void playerApi
				.recordPlay(trackId, msListened, { keepalive })
				.then(() => {
					if (keepalive) return undefined;
					return playerApi.listHistory({ limit: 20 }).then((historyPage) => {
						setServerCatalog((prev) => ({
							...prev,
							historyItems: historyPage.items ?? prev.historyItems,
						}));
					});
				})
				.catch(() => {
					// Игнорируем ошибку записи прослушивания (например, если релиз снят с публикации)
				});
		},
		[isLiveMode, isAuthenticated],
	);

	const handleServerAudioError = useCallback(
		(trackId) => {
			if (!trackId || !isLiveMode || !isAuthenticated) {
				callbacksRef.current.onNotice?.("Не удалось воспроизвести аудиопоток");
				return;
			}
			// Проверяем 404 (unpublish/удаление) или сбой декодирования аудио
			void playerApi
				.getTrack(trackId)
				.then(() => {
					callbacksRef.current.onNotice?.("Ошибка декодирования аудиопотока");
				})
				.catch((err) => {
					if (err?.status === 404) {
						callbacksRef.current.onNotice?.("Трек снят с публикации или удалён");
						callbacksRef.current.onTracksUnavailable?.((t) => t.id === trackId);
						refreshCatalog();
					} else if (err?.status !== 401) {
						callbacksRef.current.onNotice?.("Не удалось загрузить аудиопоток");
					}
				});
		},
		[isLiveMode, isAuthenticated, refreshCatalog],
	);

	return {
		serverCatalog,
		refreshCatalog,
		loadMoreAlbums,
		loadTrackLyrics,
		reportPlay,
		handleServerAudioError,
	};
}
