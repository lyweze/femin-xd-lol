// ============================================================================
// Универсальный хук курсорной пагинации для списков Admin Studio
// ============================================================================
import { useState, useCallback, useEffect, useRef } from "react";

const SEARCH_DEBOUNCE_MS = 220;

/**
 * Управляет загрузкой первой страницы по фильтрам, догрузкой через `next_cursor`,
 * принудительным обновлением (`refresh`) и локальным обновлением элементов без рефетча.
 */
export function useCursorList(fetcher, initialParams = {}) {
	const [params, setParams] = useState(initialParams);
	const [refreshTick, setRefreshTick] = useState(0);
	const [isLoadingMore, setIsLoadingMore] = useState(false);

	// Ключ запроса однозначно связывает результат fetch с текущими фильтрами
	const activeKey = JSON.stringify({ params, refreshTick });
	const [state, setState] = useState({
		items: [],
		nextCursor: null,
		fetchedKey: null,
		error: null,
	});

	const requestGenRef = useRef(0);
	const prevQueryRef = useRef(params.q);

	useEffect(() => {
		let cancelled = false;
		const gen = ++requestGenRef.current;
		const queryChanged = params.q !== prevQueryRef.current;
		prevQueryRef.current = params.q;

		const runFetch = () => {
			fetcher({ ...params, cursor: null })
				.then((data) => {
					if (cancelled || requestGenRef.current !== gen) return;
					setState({
						items: data.items ?? [],
						nextCursor: data.next_cursor ?? null,
						fetchedKey: activeKey,
						error: null,
					});
				})
				.catch((err) => {
					if (cancelled || requestGenRef.current !== gen) return;
					setState((prev) => ({
						...prev,
						fetchedKey: activeKey,
						error: err,
					}));
				});
		};

		if (queryChanged) {
			const timer = setTimeout(runFetch, SEARCH_DEBOUNCE_MS);
			return () => {
				cancelled = true;
				clearTimeout(timer);
			};
		}

		runFetch();
		return () => {
			cancelled = true;
		};
	}, [fetcher, params, activeKey]);

	const setItems = useCallback((updater) => {
		setState((prev) => ({
			...prev,
			items: typeof updater === "function" ? updater(prev.items) : updater,
		}));
	}, []);

	/** Догружает следующую страницу, добавляя записи в конец текущего списка */
	const loadMore = useCallback(async () => {
		if (!state.nextCursor || isLoadingMore) return;
		const gen = requestGenRef.current;
		setIsLoadingMore(true);
		try {
			const data = await fetcher({ ...params, cursor: state.nextCursor });
			if (requestGenRef.current !== gen) return;
			setState((prev) => ({
				...prev,
				items: [...prev.items, ...(data.items ?? [])],
				nextCursor: data.next_cursor ?? null,
				error: null,
			}));
		} catch (err) {
			if (requestGenRef.current !== gen) return;
			setState((prev) => ({ ...prev, error: err }));
		} finally {
			if (requestGenRef.current === gen) {
				setIsLoadingMore(false);
			}
		}
	}, [fetcher, params, state.nextCursor, isLoadingMore]);

	const updateFilters = useCallback((patch) => {
		setParams((prev) => ({ ...prev, ...patch }));
	}, []);

	const refresh = useCallback(() => {
		setRefreshTick((t) => t + 1);
	}, []);

	return {
		items: state.items,
		setItems,
		params,
		hasMore: Boolean(state.nextCursor),
		isLoading: isLoadingMore || state.fetchedKey !== activeKey,
		error: state.error,
		loadMore,
		updateFilters,
		refresh,
	};
}
