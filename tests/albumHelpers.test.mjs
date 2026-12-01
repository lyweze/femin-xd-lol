import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildTrackOrderItems, getNextTrackNo } from "../src/admin/utils/albumHelpers.js";

describe("getNextTrackNo", () => {
	it("берёт максимальный номер на диске + 1, а не количество треков", () => {
		// Трек №2 удалён: следующий номер должен быть 4, а не 3 (занят)
		const tracks = [
			{ disc_no: 1, track_no: 1 },
			{ disc_no: 1, track_no: 3 },
		];
		assert.equal(getNextTrackNo(tracks, 1), 4);
	});

	it("нумерует второй диск с 1", () => {
		const tracks = [
			{ disc_no: 1, track_no: 1 },
			{ disc_no: 1, track_no: 2 },
		];
		assert.equal(getNextTrackNo(tracks, 2), 1);
	});

	it("для пустого альбома возвращает 1", () => {
		assert.equal(getNextTrackNo([], 1), 1);
	});
});

describe("buildTrackOrderItems", () => {
	it("нумерует треки подряд внутри каждого диска", () => {
		const ordered = [
			{ id: "a", disc_no: 1 },
			{ id: "b", disc_no: 2 },
			{ id: "c", disc_no: 1 },
			{ id: "d", disc_no: 2 },
		];
		assert.deepEqual(buildTrackOrderItems(ordered), [
			{ track_id: "a", disc_no: 1, track_no: 1 },
			{ track_id: "b", disc_no: 2, track_no: 1 },
			{ track_id: "c", disc_no: 1, track_no: 2 },
			{ track_id: "d", disc_no: 2, track_no: 2 },
		]);
	});
});
