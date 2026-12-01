import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildQueueFromTracks,
	createQueueEntry,
	pickNextQueueOutcome,
	pickPrevQueueOutcome,
	removeQueueEntry,
	restoreOriginalOrder,
	shuffleUpcoming,
	startShuffledFrom,
} from "../src/context/playerQueue.js";

const makeTracks = (n) => Array.from({ length: n }, (_, i) => ({ id: `t${i + 1}` }));
const ids = (queue) => queue.map((entry) => entry.track.id);

describe("pickNextQueueOutcome", () => {
	it("идёт по очереди линейно", () => {
		const queue = buildQueueFromTracks(makeTracks(3));
		assert.deepEqual(
			pickNextQueueOutcome({ queue, currentIndex: 0, repeatMode: "off", autoAdvanced: true }),
			{ action: "select", index: 1 },
		);
	});

	it("останавливается в конце очереди при repeat off", () => {
		const queue = buildQueueFromTracks(makeTracks(3));
		assert.deepEqual(
			pickNextQueueOutcome({ queue, currentIndex: 2, repeatMode: "off", autoAdvanced: true }),
			{ action: "stop" },
		);
	});

	it("возвращается к началу при repeat all", () => {
		const queue = buildQueueFromTracks(makeTracks(3));
		assert.deepEqual(
			pickNextQueueOutcome({ queue, currentIndex: 2, repeatMode: "all", autoAdvanced: true }),
			{ action: "select", index: 0 },
		);
	});

	it("ручное «Далее» в конце очереди переходит к началу", () => {
		const queue = buildQueueFromTracks(makeTracks(3));
		assert.deepEqual(
			pickNextQueueOutcome({ queue, currentIndex: 2, repeatMode: "off", autoAdvanced: false }),
			{ action: "select", index: 0 },
		);
	});

	it("единственный трек: стоп при авто-переходе, рестарт при ручном", () => {
		const queue = buildQueueFromTracks(makeTracks(1));
		assert.equal(
			pickNextQueueOutcome({ queue, currentIndex: 0, repeatMode: "off", autoAdvanced: true }).action,
			"stop",
		);
		assert.equal(
			pickNextQueueOutcome({ queue, currentIndex: 0, repeatMode: "off", autoAdvanced: false }).action,
			"restart",
		);
	});
});

describe("pickPrevQueueOutcome", () => {
	it("после порога перезапускает трек, до порога — предыдущий", () => {
		const queue = buildQueueFromTracks(makeTracks(3));
		const base = { queue, currentIndex: 1, restartThresholdMs: 3000 };
		assert.equal(pickPrevQueueOutcome({ ...base, currentTimeMs: 5000 }).action, "restart");
		assert.deepEqual(pickPrevQueueOutcome({ ...base, currentTimeMs: 1000 }), {
			action: "select",
			index: 0,
		});
	});
});

describe("shuffle", () => {
	it("shuffleUpcoming сохраняет историю, текущий трек и состав очереди", () => {
		const queue = buildQueueFromTracks(makeTracks(10));
		const shuffled = shuffleUpcoming(queue, 3);
		assert.deepEqual(ids(shuffled.slice(0, 4)), ["t1", "t2", "t3", "t4"]);
		assert.deepEqual(ids(shuffled).sort(), ids(queue).sort());
	});

	it("shuffleUpcoming оставляет ручные «Далее» первыми", () => {
		const queue = buildQueueFromTracks(makeTracks(5));
		const manual = createQueueEntry({ id: "manual" }, "manual");
		queue.splice(1, 0, manual);
		const shuffled = shuffleUpcoming(queue, 0);
		assert.equal(shuffled[1].uid, manual.uid);
	});

	it("startShuffledFrom ставит выбранный трек первым", () => {
		const items = buildQueueFromTracks(makeTracks(6));
		const shuffled = startShuffledFrom(items, 4);
		assert.equal(shuffled[0].track.id, "t5");
		assert.equal(shuffled.length, 6);
	});

	it("restoreOriginalOrder возвращает исходный порядок вокруг текущего трека", () => {
		const queue = buildQueueFromTracks(makeTracks(6));
		const originalUids = queue.map((e) => e.uid);
		const shuffled = shuffleUpcoming(queue, 0);
		// Переходим на 3-й слот перемешанной очереди и выключаем Shuffle
		const currentUid = shuffled[2].uid;
		const restored = restoreOriginalOrder(shuffled, 2, originalUids);
		assert.deepEqual(ids(restored.queue), ids(queue));
		assert.equal(restored.queue[restored.currentIndex].uid, currentUid);
	});

	it("restoreOriginalOrder сохраняет ручные добавления сразу после текущего", () => {
		const queue = buildQueueFromTracks(makeTracks(4));
		const originalUids = queue.map((e) => e.uid);
		const manual = createQueueEntry({ id: "manual" }, "manual");
		const withManual = [queue[0], manual, ...queue.slice(1)];
		const restored = restoreOriginalOrder(withManual, 0, originalUids);
		assert.deepEqual(ids(restored.queue), ["t1", "manual", "t2", "t3", "t4"]);
	});

	it("restoreOriginalOrder без исходного порядка ничего не меняет", () => {
		const queue = buildQueueFromTracks(makeTracks(3));
		assert.deepEqual(restoreOriginalOrder(queue, 1, null), { queue, currentIndex: 1 });
	});
});

describe("removeQueueEntry", () => {
	it("сдвигает текущий индекс при удалении трека из истории", () => {
		const queue = buildQueueFromTracks(makeTracks(4));
		const res = removeQueueEntry(queue, 2, queue[0].uid);
		assert.equal(res.currentIndex, 1);
		assert.equal(res.queue[res.currentIndex].track.id, "t3");
	});

	it("возвращает -1 после удаления последнего трека", () => {
		const queue = buildQueueFromTracks(makeTracks(1));
		assert.deepEqual(removeQueueEntry(queue, 0, queue[0].uid), { queue: [], currentIndex: -1 });
	});
});
