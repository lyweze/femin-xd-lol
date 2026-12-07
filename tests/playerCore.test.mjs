// ============================================================================
// Модульные тесты чистых модулей плеера: очередь (`playerQueue`) и LRC (`lrc`).
// ============================================================================
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	buildQueueFromTracks,
	insertPlayNext,
	isSameQueueContext,
	pickNextQueueOutcome,
	reconcileQueueWithLocalTracks,
	shuffleUpcomingQueue,
	unshuffleUpcomingQueue,
} from "../src/context/playerQueue.js";
import {
	nextCrossfadeSec,
	recordRecentlyPlayed,
	restorePlayerSession,
	serializePlayerSession,
} from "../src/context/playerSession.js";
import {
	compactCover,
	createAudioUrlLruCache,
	expandCover,
	isDataCover,
} from "../src/services/localMediaDb.js";
import { formatLyricsAsLrc, parseLrcDocument } from "../src/utils/lrc.js";

const makeTrack = (id, overrides = {}) => ({
	id,
	title: `Track ${id}`,
	album_title: "Album",
	duration_ms: 180_000,
	explicit: false,
	artists: [{ id: "a1", name: "Artist", role: "main" }],
	...overrides,
});

describe("playerQueue", () => {
	it("перемешивает и восстанавливает предстоящий контекст, сохраняя manual-слоты", () => {
		const tracks = ["t1", "t2", "t3", "t4", "t5"].map((id) => makeTrack(id));
		let queue = buildQueueFromTracks(tracks);
		const inserted = insertPlayNext(queue, 0, makeTrack("m1"));
		queue = inserted.queue;

		const shuffled = shuffleUpcomingQueue(queue, 0);
		assert.equal(shuffled[0].track.id, "t1", "текущий трек на месте");
		assert.equal(shuffled[1].track.id, "m1", "manual-слот остаётся сразу после текущего");
		assert.equal(shuffled[1].source, "manual");
		assert.deepEqual(
			new Set(shuffled.slice(2).map((e) => e.track.id)),
			new Set(["t2", "t3", "t4", "t5"]),
		);

		const restored = unshuffleUpcomingQueue(shuffled, 0);
		assert.deepEqual(
			restored.map((e) => e.track.id),
			["t1", "m1", "t2", "t3", "t4", "t5"],
		);
	});

	it("сравнивает контекст очереди независимо от перемешивания и manual-слотов", () => {
		const tracks = ["t1", "t2", "t3"].map((id) => makeTrack(id));
		let queue = buildQueueFromTracks(tracks);
		queue = insertPlayNext(queue, 0, makeTrack("extra")).queue;
		queue = shuffleUpcomingQueue(queue, 0);

		assert.equal(isSameQueueContext(queue, tracks), true);
		assert.equal(isSameQueueContext(queue, tracks.slice(0, 2)), false);
	});

	it("останавливается в конце очереди при repeatMode='off' и autoAdvanced=true", () => {
		const queue = buildQueueFromTracks(["t1", "t2"].map((id) => makeTrack(id)));
		assert.deepEqual(
			pickNextQueueOutcome({
				queue,
				currentIndex: 0,
				repeatMode: "off",
				autoAdvanced: true,
			}),
			{ action: "select", index: 1 },
		);
		assert.deepEqual(
			pickNextQueueOutcome({
				queue,
				currentIndex: 1,
				repeatMode: "off",
				autoAdvanced: true,
			}),
			{ action: "stop" },
		);
		assert.deepEqual(
			pickNextQueueOutcome({
				queue,
				currentIndex: 1,
				repeatMode: "all",
				autoAdvanced: true,
			}),
			{ action: "select", index: 0 },
		);
		assert.deepEqual(
			pickNextQueueOutcome({
				queue,
				currentIndex: 1,
				repeatMode: "off",
				autoAdvanced: false,
			}),
			{ action: "select", index: 0 },
		);
	});

	it("обновляет метаданные и удаляет исчезнувшие локальные треки в очереди", () => {
		const local1 = makeTrack("loc-1", { is_local: true, album_title: "Old Album" });
		const local2 = makeTrack("loc-2", { is_local: true });
		const catalog = makeTrack("cat-1", { is_local: false });
		const state = {
			items: buildQueueFromTracks([local1, local2, catalog]),
			currentIndex: 2,
		};

		const updatedLocal1 = {
			...local1,
			album_title: "New Album",
			artists: [{ id: "a2", name: "Renamed", role: "main" }],
		};

		const next = reconcileQueueWithLocalTracks(state, [updatedLocal1]);
		assert.equal(next.items.length, 2);
		assert.equal(next.currentIndex, 1, "currentIndex сдвигается после удаления local2");
		assert.equal(next.items[0].track.album_title, "New Album");
		assert.equal(next.items[0].track.artists[0].name, "Renamed");
		assert.equal(next.items[1].track.id, "cat-1");
	});
});

describe("lrc", () => {
	it("поддерживает несколько таймкодов в строке и сортирует по времени", () => {
		const raw = [
			"[la:ru]",
			"[offset:-250]",
			"[00:12.00][01:05.30] Припев",
			"[00:05.50] Куплет",
		].join("\n");

		const doc = parseLrcDocument(raw);
		assert.equal(doc.synced, true);
		assert.equal(doc.language, "ru");
		assert.equal(doc.offsetMs, -250);
		assert.deepEqual(doc.lines, [
			{ start_ms: 5500, end_ms: null, text: "Куплет" },
			{ start_ms: 12000, end_ms: null, text: "Припев" },
			{ start_ms: 65300, end_ms: null, text: "Припев" },
		]);
	});

	it("помечает [00:00.00] как synced и поддерживает 3-значные минуты", () => {
		const doc = parseLrcDocument("[00:00.00] Интро\n[105:02.50] Финал");
		assert.equal(doc.synced, true);
		assert.equal(doc.lines[0].start_ms, 0);
		assert.equal(doc.lines[1].start_ms, 105 * 60000 + 2500);
	});

	it("сериализует и обратно парсит LRC без потери данных", () => {
		const formatted = formatLyricsAsLrc({
			language: "en",
			synced: true,
			offset_ms: 120,
			lines: [
				{ start_ms: 0, text: "Opening" },
				{ start_ms: 14350, text: "Chorus" },
			],
		});
		const parsed = parseLrcDocument(formatted);
		assert.equal(parsed.synced, true);
		assert.equal(parsed.language, "en");
		assert.equal(parsed.offsetMs, 120);
		assert.deepEqual(parsed.lines, [
			{ start_ms: 0, end_ms: null, text: "Opening" },
			{ start_ms: 14350, end_ms: null, text: "Chorus" },
		]);
	});
});

describe("localMediaDb", () => {
	it("сжимает и разворачивает однородные обложки без 3-кратного дублирования", () => {
		const dataUrl = "data:image/webp;base64,AAAA";
		const uniform = { small_url: dataUrl, medium_url: dataUrl, large_url: dataUrl };
		const compacted = compactCover(uniform);
		assert.deepEqual(compacted, { single_url: dataUrl });
		assert.deepEqual(expandCover(compacted), uniform);
		assert.equal(isDataCover(compacted), true);
		assert.equal(isDataCover({ small_url: "/temp/cover.jpg" }), false);

		const multiSize = {
			small_url: "/s.jpg",
			medium_url: "/m.jpg",
			large_url: "/l.jpg",
		};
		assert.deepEqual(compactCover(multiSize), multiSize);
	});

	it("LRU-кэш blob: URL вытесняет старые записи, но защищает закреплённые треки", () => {
		const revoked = [];
		const cache = createAudioUrlLruCache({
			maxEntries: 2,
			revokeUrl: (url, id) => revoked.push({ id, url }),
		});

		cache.setPinned(["t1"]);
		cache.set("t1", "blob:1");
		cache.set("t2", "blob:2");
		// peek не должен менять порядок LRU
		assert.equal(cache.peek("t2"), "blob:2");
		cache.set("t3", "blob:3");

		// t1 закреплён, поэтому вытесняется t2, а не t1
		assert.equal(cache.has("t1"), true);
		assert.equal(cache.has("t2"), false);
		assert.equal(cache.has("t3"), true);
		assert.deepEqual(revoked, [{ id: "t2", url: "blob:2" }]);

		// Обновляем URL существующего трека — старый blob освобождается
		cache.set("t3", "blob:3-new");
		assert.deepEqual(revoked[1], { id: "t3", url: "blob:3" });

		// Снимаем закрепление и добавляем новый трек — вытесняется самый старый (t1)
		cache.setPinned([]);
		cache.get("t3");
		cache.set("t4", "blob:4");
		assert.equal(cache.has("t1"), false);
		assert.equal(cache.has("t3"), true);
		assert.equal(cache.has("t4"), true);
		assert.deepEqual(revoked[2], { id: "t1", url: "blob:1" });
	});
});

describe("playerSession", () => {
	it("сохраняет и восстанавливает сессию, корректно сдвигая currentIndex при удалении треков", () => {
		const catalog = ["t1", "t2", "t3", "t4"].map((id) => makeTrack(id));
		const queue = buildQueueFromTracks(catalog);
		const saved = serializePlayerSession({
			queue,
			currentIndex: 2,
			positionMs: 42500,
			isShuffle: true,
			repeatMode: "all",
			crossfadeSec: 3,
		});

		// Полное совпадение каталога — позиция и индекс сохраняются
		const full = restorePlayerSession(saved, catalog);
		assert.equal(full.currentIndex, 2);
		assert.equal(full.items[2].track.id, "t3");
		assert.equal(full.positionMs, 42500);
		assert.equal(full.isShuffle, true);
		assert.equal(full.repeatMode, "all");
		assert.equal(full.crossfadeSec, 3);

		// Удалён трек t1 (до текущего) — currentIndex сдвигается с 2 на 1, но трек t3 и позиция сохраняются
		const withoutFirst = restorePlayerSession(saved, catalog.slice(1));
		assert.equal(withoutFirst.currentIndex, 1);
		assert.equal(withoutFirst.items[1].track.id, "t3");
		assert.equal(withoutFirst.positionMs, 42500);

		// Удалён сам активный трек t3 — позиция сбрасывается на 0, выбирается следующий доступный (t4)
		const withoutActive = restorePlayerSession(
			saved,
			catalog.filter((t) => t.id !== "t3"),
		);
		assert.equal(withoutActive.items[withoutActive.currentIndex].track.id, "t4");
		assert.equal(withoutActive.positionMs, 0);

		// Пустой каталог -> null
		assert.equal(restorePlayerSession(saved, []), null);
	});

	it("ведёт историю Recently Played без дубликатов и переключает Crossfade по кругу", () => {
		let recent = [];
		recent = recordRecentlyPlayed(recent, "t1", 3);
		recent = recordRecentlyPlayed(recent, "t2", 3);
		recent = recordRecentlyPlayed(recent, "t3", 3);
		recent = recordRecentlyPlayed(recent, "t2", 3);
		assert.deepEqual(recent, ["t2", "t3", "t1"]);
		recent = recordRecentlyPlayed(recent, "t4", 3);
		assert.deepEqual(recent, ["t4", "t2", "t3"]);

		assert.equal(nextCrossfadeSec(0), 3);
		assert.equal(nextCrossfadeSec(3), 6);
		assert.equal(nextCrossfadeSec(6), 0);
	});
});
