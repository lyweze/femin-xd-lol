import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { formatLyricsAsLrc, parseLrcDocument } from "../src/utils/lrc.js";

describe("parseLrcDocument", () => {
	it("разбирает таймкоды, язык и offset", () => {
		const doc = parseLrcDocument("[la:en]\n[offset:+250]\n[00:01.50] First\n[01:02.05] Second");
		assert.equal(doc.language, "en");
		assert.equal(doc.offsetMs, 250);
		assert.equal(doc.synced, true);
		assert.deepEqual(
			doc.lines.map((l) => [l.start_ms, l.text]),
			[
				[1500, "First"],
				[62050, "Second"],
			],
		);
	});

	it("разворачивает строку с несколькими таймкодами и сортирует по времени", () => {
		const doc = parseLrcDocument("[00:10.00][00:30.00] Chorus\n[00:20.00] Verse");
		assert.deepEqual(
			doc.lines.map((l) => [l.start_ms, l.text]),
			[
				[10000, "Chorus"],
				[20000, "Verse"],
				[30000, "Chorus"],
			],
		);
	});

	it("обычный текст без таймкодов остаётся несинхронизированным и в исходном порядке", () => {
		const doc = parseLrcDocument("Line B\nLine A");
		assert.equal(doc.synced, false);
		assert.deepEqual(
			doc.lines.map((l) => l.text),
			["Line B", "Line A"],
		);
		assert.ok(doc.lines.every((l) => !("untimed" in l)));
	});

	it("formatLyricsAsLrc и parseLrcDocument согласованы", () => {
		const source = {
			language: "ru",
			synced: true,
			offset_ms: 0,
			lines: [
				{ start_ms: 1230, text: "Раз" },
				{ start_ms: 65000, text: "Два" },
			],
		};
		const doc = parseLrcDocument(formatLyricsAsLrc(source));
		assert.equal(doc.language, "ru");
		assert.deepEqual(
			doc.lines.map((l) => [l.start_ms, l.text]),
			[
				[1230, "Раз"],
				[65000, "Два"],
			],
		);
	});
});
