// ============================================================================
// Хук статистики локального хранилища браузера (`useLocalStorageStats`)
// Отображает занятый треками объём, доступную квоту и статус `storage.persist()`.
// ============================================================================
import { useCallback, useEffect, useState } from "react";
import {
	getLocalStorageStats,
	requestLocalStoragePersistence,
} from "../services/localTracksStorage.js";

export function useLocalStorageStats(triggerKey, { enabled = true } = {}) {
	const [stats, setStats] = useState(null);
	const [isRequestingPersistence, setIsRequestingPersistence] = useState(false);

	useEffect(() => {
		if (!enabled) return;
		let cancelled = false;

		getLocalStorageStats().then((nextStats) => {
			if (!cancelled) {
				setStats(nextStats);
			}
		});

		return () => {
			cancelled = true;
		};
	}, [enabled, triggerKey]);

	const requestPersistence = useCallback(async () => {
		setIsRequestingPersistence(true);
		try {
			await requestLocalStoragePersistence();
			const updated = await getLocalStorageStats();
			setStats(updated);
			return Boolean(updated.persisted);
		} finally {
			setIsRequestingPersistence(false);
		}
	}, []);

	return {
		stats,
		requestPersistence,
		isRequestingPersistence,
	};
}
