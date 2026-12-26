// ============================================================================
// Хук асинхронной загрузки серверного ресурса с автообновлением по `catalogSync`
// Гарантирует отсутствие гонок (`AbortController`) и синхронного setState в эффекте.
// ============================================================================
import { useCallback, useEffect, useRef, useState } from "react";
import { subscribeCatalogChanges } from "../services/catalogSync.js";

/**
 * Загружает ресурс в Live-режиме по `resourceKey` и обновляет его при событиях `catalogSync`.
 *
 * @param {string|null} resourceKey - Уникальный ключ запроса; при falsy-значении загрузка не запускается
 * @param {(signal: AbortSignal) => Promise<any>} fetcher - Функция загрузки данных
 * @param {Object} [options]
 * @param {boolean} [options.enabled=true] - Включает загрузку и подписку на `catalogSync`
 * @param {any} [options.initialData=null] - Значение по умолчанию, пока ресурс не загружен
 * @param {(event: Object) => boolean} [options.shouldRefreshOnEvent] - Фильтр событий `catalogSync`
 */
export function useLiveResource(
	resourceKey,
	fetcher,
	{ enabled = true, initialData = null, shouldRefreshOnEvent = null } = {},
) {
	const [syncTick, setSyncTick] = useState(0);
	const [state, setState] = useState(() => ({
		key: null,
		data: initialData,
		error: null,
	}));

	const shouldRefreshRef = useRef(shouldRefreshOnEvent);
	useEffect(() => {
		shouldRefreshRef.current = shouldRefreshOnEvent;
	});

	useEffect(() => {
		if (!enabled) return undefined;
		return subscribeCatalogChanges((event) => {
			if (!shouldRefreshRef.current || shouldRefreshRef.current(event)) {
				setSyncTick((tick) => tick + 1);
			}
		});
	}, [enabled]);

	const activeKey = enabled && resourceKey ? `${resourceKey}::${syncTick}` : null;

	useEffect(() => {
		if (!activeKey) return undefined;
		const controller = new AbortController();

		fetcher(controller.signal)
			.then((data) => {
				if (!controller.signal.aborted) {
					setState({ key: activeKey, data, error: null });
				}
			})
			.catch((err) => {
				if (!controller.signal.aborted) {
					setState({ key: activeKey, data: initialData, error: err });
				}
			});

		return () => controller.abort();
	}, [activeKey, fetcher, initialData]);

	const refresh = useCallback(() => {
		setSyncTick((tick) => tick + 1);
	}, []);

	const isMatched = Boolean(activeKey && state.key === activeKey);
	return {
		data: isMatched ? state.data : initialData,
		error: isMatched ? state.error : null,
		isLoading: Boolean(activeKey && !isMatched),
		refresh,
	};
}
