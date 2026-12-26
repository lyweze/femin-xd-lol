// ============================================================================
// Чистые хелперы синхронизации плеера с Live API (`playerServerSync`)
// - Учёт времени прослушивания и однократная отправка `POST /tracks/{id}/plays`
// - Ленивый кэш текстов по языкам (`mergeServerLyricsEntry`)
// - Безопасное обновление серверных треков в очереди воспроизведения
// ============================================================================

export const MIN_RECORD_PLAY_MS = 1000;

/**
 * Создаёт детерминированный трекер длительности прослушивания для активного трека.
 * Гарантирует, что `RecordPlay` (неидемпотентный на бэкенде) вызывается не более одного раза
 * на один эпизод прослушивания трека.
 */
export function createPlayReporter({ minPlayMs = MIN_RECORD_PLAY_MS, onReport } = {}) {
	let session = {
		trackId: null,
		isLocal: true,
		accumulatedMs: 0,
		startedAtMs: null,
		reported: false,
	};

	const computeTotalMs = (nowMs) => {
		const running =
			session.startedAtMs !== null ? Math.max(0, nowMs - session.startedAtMs) : 0;
		return session.accumulatedMs + running;
	};

	const flush = ({ keepalive = false, nowMs = Date.now() } = {}) => {
		if (!session.trackId || session.isLocal || session.reported) return false;
		const totalMs = computeTotalMs(nowMs);
		if (totalMs < minPlayMs) return false;

		session.reported = true;
		session.accumulatedMs = totalMs;
		session.startedAtMs = null;
		onReport?.(session.trackId, Math.round(totalMs), { keepalive });
		return true;
	};

	const syncPlayback = ({ trackId, isLocal = false, isPlaying = false, nowMs = Date.now() }) => {
		if (session.trackId !== trackId) {
			flush({ nowMs });
			session = {
				trackId: trackId ?? null,
				isLocal: Boolean(isLocal),
				accumulatedMs: 0,
				startedAtMs: trackId && isPlaying && !isLocal ? nowMs : null,
				reported: false,
			};
			return;
		}

		if (!trackId || isLocal) {
			session.startedAtMs = null;
			return;
		}

		if (isPlaying) {
			if (!session.reported && session.startedAtMs === null) {
				session.startedAtMs = nowMs;
			}
		} else if (session.startedAtMs !== null) {
			session.accumulatedMs += Math.max(0, nowMs - session.startedAtMs);
			session.startedAtMs = null;
		}
	};

	const completeRepeatCycle = (nowMs = Date.now()) => {
		if (!session.trackId || session.isLocal) return;
		flush({ nowMs });
		session = {
			trackId: session.trackId,
			isLocal: false,
			accumulatedMs: 0,
			startedAtMs: nowMs,
			reported: false,
		};
	};

	const reset = () => {
		session = {
			trackId: null,
			isLocal: true,
			accumulatedMs: 0,
			startedAtMs: null,
			reported: false,
		};
	};

	return {
		syncPlayback,
		flush,
		completeRepeatCycle,
		reset,
	};
}

/** Добавляет или обновляет языковую версию текста в кэше `lyricsByTrack` */
export function mergeServerLyricsEntry(prevMap, trackId, lyricsItem) {
	if (!trackId || !lyricsItem?.language) return prevMap;
	const existing = prevMap?.[trackId] ?? [];
	const idx = existing.findIndex((item) => item.language === lyricsItem.language);
	const nextList =
		idx >= 0
			? existing.map((item, i) => (i === idx ? lyricsItem : item))
			: [...existing, lyricsItem];
	return {
		...prevMap,
		[trackId]: nextList,
	};
}

function areArraysShallowEqual(a = [], b = [], getKey = (x) => x) {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (getKey(a[i]) !== getKey(b[i])) return false;
	}
	return true;
}

/** Обновляет метаданные серверных треков в активной очереди при обновлении каталога */
export function reconcileQueueWithServerTracks(queueState, serverTracks = []) {
	if (!serverTracks.length || !queueState?.items?.length) return queueState;
	const byId = new Map(serverTracks.map((t) => [t.id, t]));
	let changed = false;

	const nextItems = queueState.items.map((entry) => {
		if (entry.track?.is_local) return entry;
		const latest = byId.get(entry.track?.id);
		if (!latest) return entry;
		const prev = entry.track;
		if (
			prev.title === latest.title &&
			prev.album_title === latest.album_title &&
			prev.duration_ms === latest.duration_ms &&
			prev.explicit === latest.explicit &&
			prev.cover?.small_url === latest.cover?.small_url &&
			areArraysShallowEqual(prev.lyrics_languages, latest.lyrics_languages) &&
			areArraysShallowEqual(prev.artists, latest.artists, (a) => `${a.id}:${a.name}:${a.role}`)
		) {
			return entry;
		}
		changed = true;
		return { ...entry, track: latest };
	});

	return changed ? { ...queueState, items: nextItems } : queueState;
}

/** Удаляет из очереди треки, ставшие недоступными после снятия публикации или удаления */
export function removeUnavailableServerTracks(queueState, predicate) {
	if (!queueState?.items?.length) return queueState;
	let changed = false;
	const nextItems = [];
	let nextIndex = queueState.currentIndex;

	queueState.items.forEach((entry, idx) => {
		if (!entry.track?.is_local && predicate(entry.track)) {
			changed = true;
			if (idx < queueState.currentIndex) nextIndex -= 1;
			return;
		}
		nextItems.push(entry);
	});

	if (!changed) return queueState;
	if (nextItems.length === 0) {
		nextIndex = -1;
	} else if (nextIndex >= nextItems.length) {
		nextIndex = nextItems.length - 1;
	} else if (nextIndex < 0) {
		nextIndex = 0;
	}
	return { items: nextItems, currentIndex: nextIndex };
}
