// ============================================================================
// Движок очереди воспроизведения в духе Apple Music (`playerQueue`)
// Каждая позиция в очереди оборачивается в уникальный слот `{ uid, track, source }`,
// что позволяет добавлять один и тот же трек повторно, переставлять «Далее» и
// хранить историю без конфликтов индексов и ключей.
// ============================================================================

let nextQueueUid = 1;

/**
 * Создаёт уникальный элемент очереди (`source`: `"context"` | `"manual"`).
 */
export function createQueueEntry(track, source = "context", order = null) {
	return {
		uid: `q-${nextQueueUid++}`,
		track,
		source,
		order,
	};
}

/**
 * Преобразует массив треков каталога в список слотов очереди, сохраняя исходный порядок (`order`).
 */
export function buildQueueFromTracks(tracks = [], source = "context") {
	return tracks
		.filter(Boolean)
		.map((track, idx) => createQueueEntry(track, source, source === "context" ? idx : null));
}

/**
 * Возвращает перемешанную копию массива (алгоритм Фишера — Йетса).
 */
export function shuffleList(list) {
	const copy = [...list];
	for (let i = copy.length - 1; i > 0; i -= 1) {
		const j = Math.floor(Math.random() * (i + 1));
		[copy[i], copy[j]] = [copy[j], copy[i]];
	}
	return copy;
}

/**
 * Перемешивает предстоящие контекстные треки после `currentIndex`,
 * сохраняя текущий трек, историю и добавленные вручную (`manual`) слоты наверху.
 */
export function shuffleUpcomingQueue(queue, currentIndex) {
	if (!queue.length) return queue;
	const splitAt = currentIndex >= 0 ? currentIndex + 1 : 0;
	const prefix = queue.slice(0, splitAt);
	const upcoming = queue.slice(splitAt);
	const manual = upcoming.filter((entry) => entry.source === "manual");
	const context = upcoming.filter((entry) => entry.source !== "manual");
	return [...prefix, ...manual, ...shuffleList(context)];
}

/**
 * Восстанавливает исходный порядок предстоящих контекстных треков после выключения Shuffle.
 */
export function unshuffleUpcomingQueue(queue, currentIndex) {
	if (!queue.length) return queue;
	const splitAt = currentIndex >= 0 ? currentIndex + 1 : 0;
	const prefix = queue.slice(0, splitAt);
	const upcoming = queue.slice(splitAt);
	const manual = upcoming.filter((entry) => entry.source === "manual");
	const context = upcoming
		.filter((entry) => entry.source !== "manual")
		.sort((a, b) => (a.order ?? Number.MAX_SAFE_INTEGER) - (b.order ?? Number.MAX_SAFE_INTEGER));
	return [...prefix, ...manual, ...context];
}

/**
 * Проверяет, соответствует ли контекстная часть текущей очереди переданному списку треков.
 */
export function isSameQueueContext(queue, tracks) {
	if (!Array.isArray(tracks) || tracks.length === 0) return false;
	const contextIds = queue
		.filter((entry) => entry.source !== "manual")
		.map((entry) => entry.track?.id);
	if (contextIds.length !== tracks.length) return false;
	const expectedSet = new Set(tracks.map((t) => t?.id));
	return contextIds.every((id) => expectedSet.has(id));
}

/**
 * Вставляет трек сразу после текущей композиции («Воспроизвести следующим»).
 * Если очередь пуста, запускает трек с индекса `0`.
 */
export function insertPlayNext(queue, currentIndex, track) {
	const entry = createQueueEntry(track, "manual");
	if (!queue.length || currentIndex < 0) {
		return { queue: [entry], currentIndex: 0, shouldPlay: true };
	}

	const nextQueue = [...queue];
	nextQueue.splice(currentIndex + 1, 0, entry);
	return { queue: nextQueue, currentIndex, shouldPlay: false };
}

/**
 * Добавляет трек в конец очереди («Добавить в очередь»).
 */
export function appendToQueue(queue, currentIndex, track) {
	const entry = createQueueEntry(track, "manual");
	if (!queue.length || currentIndex < 0) {
		return { queue: [entry], currentIndex: 0, shouldPlay: true };
	}

	return {
		queue: [...queue, entry],
		currentIndex,
		shouldPlay: false,
	};
}

/**
 * Перемещает элемент внутри предстоящей части очереди (`currentIndex + 1 .. end`).
 * Индексы передаются относительно списка предстоящих треков (`upcoming`).
 */
export function moveUpcomingItem(queue, currentIndex, fromUpcomingIdx, toUpcomingIdx) {
	const base = Math.max(0, currentIndex + 1);
	const fromIdx = base + fromUpcomingIdx;
	const toIdx = base + toUpcomingIdx;
	if (
		fromUpcomingIdx === toUpcomingIdx ||
		fromIdx < base ||
		toIdx < base ||
		fromIdx >= queue.length ||
		toIdx >= queue.length
	) {
		return queue;
	}

	const next = [...queue];
	const [moved] = next.splice(fromIdx, 1);
	next.splice(toIdx, 0, moved);
	return next;
}

/**
 * Удаляет конкретный слот по `uid`, корректно корректируя `currentIndex`.
 */
export function removeQueueEntry(queue, currentIndex, targetUid) {
	const targetIdx = queue.findIndex((item) => item.uid === targetUid);
	if (targetIdx === -1) return { queue, currentIndex };

	const nextQueue = queue.filter((item) => item.uid !== targetUid);
	if (!nextQueue.length) {
		return { queue: [], currentIndex: -1 };
	}

	let nextIndex = currentIndex;
	if (targetIdx < currentIndex) {
		nextIndex = currentIndex - 1;
	} else if (targetIdx === currentIndex) {
		nextIndex = Math.min(currentIndex, nextQueue.length - 1);
	}

	return { queue: nextQueue, currentIndex: nextIndex };
}

/**
 * Удаляет все предстоящие треки после текущего (`currentIndex + 1 .. end`).
 */
export function clearUpcomingEntries(queue, currentIndex) {
	if (currentIndex < 0) return [];
	return queue.slice(0, currentIndex + 1);
}

/**
 * Вычисляет исход перехода к следующему треку:
 * - `{ action: "none" }` — очередь пуста;
 * - `{ action: "restart" }` — повторить единственный трек с 00:00;
 * - `{ action: "select", index }` — переключиться на индекс `index`;
 * - `{ action: "stop" }` — дошли до конца очереди при выключенном `repeat`.
 */
export function pickNextQueueOutcome({
	queue,
	currentIndex,
	repeatMode,
	autoAdvanced,
}) {
	if (!queue.length) return { action: "none" };

	if (queue.length === 1) {
		return !autoAdvanced || repeatMode !== "off"
			? { action: "restart" }
			: { action: "stop" };
	}

	const safeIdx = currentIndex >= 0 && currentIndex < queue.length ? currentIndex : 0;
	const nextIdx = safeIdx + 1;
	if (nextIdx < queue.length) {
		return { action: "select", index: nextIdx };
	}

	if (repeatMode === "all" || !autoAdvanced) {
		return { action: "select", index: 0 };
	}

	return { action: "stop" };
}

/**
 * Вычисляет исход перехода назад:
 * - если трек проигран дольше `restartThresholdMs` или он единственный — сброс на 00:00;
 * - иначе переход на `currentIndex - 1` по кольцу.
 */
export function pickPrevQueueOutcome({
	queue,
	currentIndex,
	currentTimeMs,
	restartThresholdMs,
}) {
	if (!queue.length) return { action: "none" };

	if (currentTimeMs > restartThresholdMs || queue.length === 1) {
		return { action: "restart" };
	}

	const safeIdx = currentIndex >= 0 && currentIndex < queue.length ? currentIndex : 0;
	const prevIdx = safeIdx > 0 ? safeIdx - 1 : queue.length - 1;
	return { action: "select", index: prevIdx };
}

function areTrackArtistsEqual(a = [], b = []) {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		if (a[i]?.id !== b[i]?.id || a[i]?.name !== b[i]?.name || a[i]?.role !== b[i]?.role) {
			return false;
		}
	}
	return true;
}

/**
 * Синхронизирует снимок локальных треков в активной очереди (обновляет гидрированные
 * `audio_url` / `cover` / метаданные и удаляет слоты удалённых локальных треков).
 */
export function reconcileQueueWithLocalTracks(queueState, localTracks) {
	const byId = new Map(localTracks.map((t) => [t.id, t]));
	let changed = false;
	const nextItems = [];
	let nextIndex = queueState.currentIndex;

	queueState.items.forEach((entry, idx) => {
		if (!entry.track?.is_local) {
			nextItems.push(entry);
			return;
		}
		const latest = byId.get(entry.track.id);
		if (!latest) {
			changed = true;
			if (idx < queueState.currentIndex) nextIndex -= 1;
			return;
		}
		if (
			entry.track.audio_url !== latest.audio_url ||
			entry.track.cover !== latest.cover ||
			entry.track.title !== latest.title ||
			entry.track.album_title !== latest.album_title ||
			entry.track.duration_ms !== latest.duration_ms ||
			entry.track.explicit !== latest.explicit ||
			!areTrackArtistsEqual(entry.track.artists, latest.artists)
		) {
			changed = true;
			nextItems.push({ ...entry, track: latest });
		} else {
			nextItems.push(entry);
		}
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
