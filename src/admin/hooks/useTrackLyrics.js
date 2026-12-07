// ============================================================================
// Хук управления мультиязычными текстами трека (`useTrackLyrics`)
// ============================================================================
import { useState, useEffect, useCallback, useRef } from "react";
import { adminApi } from "../../api/adminApi.js";

/**
 * Загружает, сохраняет и удаляет языковые версии текста трека в `LyricsDrawer`.
 * Выбранный язык и загруженный список привязаны к `trackId` во избежание гонок при переключении.
 */
export function useTrackLyrics(trackId) {
	const [state, setState] = useState({
		trackId: null,
		items: [],
		error: null,
	});
	const [selectedLang, setSelectedLang] = useState({
		trackId: null,
		lang: "ru",
	});
	const [isSaving, setIsSaving] = useState(false);

	const activeTrackIdRef = useRef(trackId);
	const itemsRef = useRef(state.items);
	useEffect(() => {
		activeTrackIdRef.current = trackId;
		itemsRef.current = state.items;
	});

	useEffect(() => {
		if (!trackId) return;

		let cancelled = false;
		adminApi
			.listTrackLyrics(trackId)
			.then((data) => {
				if (cancelled) return;
				const items = data.items ?? [];
				setState({ trackId, items, error: null });
				setSelectedLang({
					trackId,
					lang: items[0]?.language ?? "ru",
				});
			})
			.catch((err) => {
				if (!cancelled) {
					setState({ trackId, items: [], error: err });
				}
			});

		return () => {
			cancelled = true;
		};
	}, [trackId]);

	const lyricsList = trackId && state.trackId === trackId ? state.items : [];
	const error = trackId && state.trackId === trackId ? state.error : null;
	const isLoading = Boolean(trackId) && state.trackId !== trackId;
	const activeLang = selectedLang.trackId === trackId ? selectedLang.lang : "ru";

	const setActiveLang = useCallback(
		(lang) => {
			setSelectedLang({ trackId, lang });
		},
		[trackId],
	);

	const currentLyrics = lyricsList.find((l) => l.language === activeLang) ?? null;

	const saveLyrics = useCallback(
		async (language, payload) => {
			if (!trackId) return null;
			setIsSaving(true);
			setState((prev) => ({ ...prev, error: null }));
			try {
				const { lyrics } = await adminApi.putTrackLyrics(trackId, language, payload);
				if (activeTrackIdRef.current !== trackId) return lyrics;
				setState((prev) => {
					const exists = prev.items.some((l) => l.language === language);
					return {
						...prev,
						items: exists
							? prev.items.map((l) => (l.language === language ? lyrics : l))
							: [...prev.items, lyrics],
					};
				});
				setSelectedLang({ trackId, lang: language });
				return lyrics;
			} catch (err) {
				if (activeTrackIdRef.current === trackId) {
					setState((prev) => ({ ...prev, error: err }));
				}
				throw err;
			} finally {
				setIsSaving(false);
			}
		},
		[trackId],
	);

	const removeLyrics = useCallback(
		async (language) => {
			if (!trackId) return;
			setState((prev) => ({ ...prev, error: null }));
			try {
				await adminApi.deleteTrackLyrics(trackId, language);
				if (activeTrackIdRef.current !== trackId) return;
				const next = itemsRef.current.filter((l) => l.language !== language);
				setState((prev) => ({
					...prev,
					items: prev.items.filter((l) => l.language !== language),
				}));
				setSelectedLang((curr) =>
					curr.trackId === trackId && curr.lang === language
						? { trackId, lang: next[0]?.language ?? "ru" }
						: curr,
				);
			} catch (err) {
				if (activeTrackIdRef.current === trackId) {
					setState((prev) => ({ ...prev, error: err }));
				}
				throw err;
			}
		},
		[trackId],
	);

	return {
		lyricsList,
		currentLyrics,
		activeLang,
		setActiveLang,
		isLoading,
		isSaving,
		error,
		saveLyrics,
		removeLyrics,
	};
}
