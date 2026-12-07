// ============================================================================
// Тесты сканера `public/temp/` (scripts/local-tracks): теги, длительность,
// обложки, тексты, альбомы и стабильность ID на синтетических файлах.
// ============================================================================
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { readAudioMeta } from "../scripts/local-tracks/audioMeta.mjs";
import { parseFileName, scanLocalTracks, UNKNOWN_ARTIST } from "../scripts/local-tracks/scan.mjs";

const root = mkdtempSync(path.join(tmpdir(), "local-tracks-test-"));
after(() => rmSync(root, { recursive: true, force: true }));

// ----------------------------------------------------------------------------
// Генераторы синтетических файлов
// ----------------------------------------------------------------------------

const FAKE_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(28).fill(7)]);
const FAKE_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array(24).fill(9)]);

const syncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

function id3Frame(id, body, version) {
	const header = Buffer.alloc(10);
	header.write(id, 0, "latin1");
	if (version === 4) syncsafe(body.length).copy(header, 4);
	else header.writeUInt32BE(body.length, 4);
	return Buffer.concat([header, body]);
}

function id3Tag(version, frames) {
	const body = Buffer.concat([...frames, Buffer.alloc(16)]); // + padding
	return Buffer.concat([Buffer.from([0x49, 0x44, 0x33, version, 0, 0]), syncsafe(body.length), body]);
}

const utf16 = (s) => Buffer.concat([Buffer.from([1, 0xff, 0xfe]), Buffer.from(s, "utf16le")]);
const utf8 = (s) => Buffer.concat([Buffer.from([3]), Buffer.from(s, "utf8")]);
const apic = (image) =>
	Buffer.concat([Buffer.from([0]), Buffer.from("image/jpeg\0", "latin1"), Buffer.from([3, 0]), image]);

/** MPEG-1 Layer III, 128 kbps, 44.1 kHz: кадр 417 байт, 1152 сэмпла */
function mp3Frames(count, xingFrames = null) {
	const frames = [];
	for (let i = 0; i < count; i += 1) {
		const frame = Buffer.alloc(417);
		frame.set([0xff, 0xfb, 0x90, 0x00]);
		if (i === 0 && xingFrames) {
			frame.write("Xing", 36, "latin1");
			frame.writeUInt32BE(1, 40);
			frame.writeUInt32BE(xingFrames, 44);
		}
		frames.push(frame);
	}
	return Buffer.concat(frames);
}

function flacFile({ seconds, comments, picture }) {
	const sampleRate = 44100;
	const total = seconds * sampleRate;
	const info = Buffer.alloc(34);
	info[10] = sampleRate >> 12;
	info[11] = (sampleRate >> 4) & 0xff;
	info[12] = ((sampleRate & 0xf) << 4) | (1 << 1); // 2 канала
	info[13] = (15 << 4) | Math.floor(total / 2 ** 32); // 16 бит
	info.writeUInt32BE(total % 2 ** 32, 14);

	const entries = comments.map((c) => Buffer.from(c, "utf8"));
	const vorbis = Buffer.concat([
		Buffer.from([0, 0, 0, 0]), // пустой vendor
		Buffer.from(Uint32Array.of(entries.length).buffer),
		...entries.flatMap((e) => [Buffer.from(Uint32Array.of(e.length).buffer), e]),
	]);

	const pic = Buffer.alloc(32);
	pic.writeUInt32BE(3, 0); // front cover
	pic.writeUInt32BE(0, 4); // пустой MIME
	pic.writeUInt32BE(0, 8); // пустое описание
	pic.writeUInt32BE(picture.length, 28);
	const pictureBlock = Buffer.concat([pic, picture]);

	const block = (type, data, last = false) => {
		const h = Buffer.alloc(4);
		h[0] = (last ? 0x80 : 0) | type;
		h.writeUIntBE(data.length, 1, 3);
		return Buffer.concat([h, data]);
	};
	return Buffer.concat([
		Buffer.from("fLaC", "latin1"),
		block(0, info),
		block(4, vorbis),
		block(6, pictureBlock, true),
		Buffer.alloc(64),
	]);
}

function write(rel, data) {
	const abs = path.join(root, rel);
	mkdirSync(path.dirname(abs), { recursive: true });
	writeFileSync(abs, data);
	return abs;
}

// ----------------------------------------------------------------------------
// Фикстуры
// ----------------------------------------------------------------------------

// Альбом в папке: теги ID3 2.3 (UTF-16) и 2.4 (UTF-8, два исполнителя), общая cover.png, парный .lrc
write(
	"Альбом/01 трек.mp3",
	Buffer.concat([
		id3Tag(3, [
			id3Frame("TIT2", utf16("Первая песня"), 3),
			id3Frame("TPE1", utf16("Группа"), 3),
			id3Frame("TALB", utf16("Мой альбом"), 3),
			id3Frame("TRCK", utf16("1/2"), 3),
			id3Frame("TYER", utf16("2024"), 3),
		]),
		mp3Frames(100),
	]),
);
write(
	"Альбом/02 трек.mp3",
	Buffer.concat([
		id3Tag(4, [
			id3Frame("TIT2", utf8("Вторая"), 4),
			id3Frame("TPE1", utf8("Группа\0Гость"), 4),
			id3Frame("TALB", utf8("Мой альбом"), 4),
		]),
		mp3Frames(10, 1000),
	]),
);
write("Альбом/cover.png", FAKE_PNG);
write("Альбом/01 трек.lrc", "[00:01.00]Привет");

// Файлы в корне: «Исполнитель - Название» с парной картинкой; cp1251-тег со встроенной обложкой
write("Кино - Группа крови.mp3", mp3Frames(20));
write("Кино - Группа крови.jpg", FAKE_JPEG);
write(
	"cp1251.mp3",
	Buffer.concat([
		id3Tag(3, [
			id3Frame("TIT2", Buffer.from([0, 0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]), 3), // «Привет» в cp1251
			id3Frame("APIC", apic(FAKE_JPEG), 3),
		]),
		mp3Frames(20),
	]),
);

// FLAC с Vorbis-комментариями и встроенной картинкой
write(
	"lossless/track.flac",
	flacFile({
		seconds: 3,
		comments: ["TITLE=Flac Song", "ARTIST=A", "ARTIST=B", "ALBUM=Lossless", "TRACKNUMBER=7"],
		picture: FAKE_PNG,
	}),
);

// Мусор, который нужно игнорировать
write(".DS_Store", "x");
write("notes.txt", "x");

const { manifest, embeddedCovers } = scanLocalTracks(root, { mediaPrefix: "temp" });
const byFile = new Map(manifest.tracks.map((t) => [t.source_file, t]));
const track = (rel) => {
	const t = byFile.get(rel);
	assert.ok(t, `нет трека ${rel}`);
	return t;
};

// ----------------------------------------------------------------------------
// Тесты
// ----------------------------------------------------------------------------

describe("parseFileName", () => {
	it("разбирает номер, исполнителя и название", () => {
		assert.deepEqual(parseFileName("01. Кино - Группа крови"), {
			trackNo: 1,
			artist: "Кино",
			title: "Группа крови",
		});
		assert.deepEqual(parseFileName("Просто_название"), { trackNo: null, artist: null, title: "Просто название" });
	});
});

describe("scanLocalTracks", () => {
	it("находит только аудиофайлы", () => {
		assert.equal(manifest.tracks.length, 5);
	});

	it("берёт теги ID3 2.3/2.4, делит исполнителей и помечает гостей как feat", () => {
		const first = track("Альбом/01 трек.mp3");
		assert.equal(first.title, "Первая песня");
		assert.equal(first.track_no, 1);
		const second = track("Альбом/02 трек.mp3");
		assert.equal(second.title, "Вторая");
		assert.deepEqual(
			second.artists.map((a) => [a.name, a.role]),
			[
				["Группа", "main"],
				["Гость", "feat"],
			],
		);
		assert.equal(second.track_no, 2, "номер из префикса имени файла");
	});

	it("собирает треки одной папки с одним тегом альбома в один альбом", () => {
		const album = manifest.albums.find((a) => a.title === "Мой альбом");
		assert.ok(album);
		assert.equal(album.track_count, 2);
		assert.equal(album.type, "album");
		assert.equal(album.release_date, "2024-01-01");
		assert.equal(track("Альбом/02 трек.mp3").album_id, album.id);
	});

	it("берёт название и исполнителя из имени файла, если тегов нет", () => {
		const t = track("Кино - Группа крови.mp3");
		assert.equal(t.title, "Группа крови");
		assert.deepEqual(t.artists.map((a) => a.name), ["Кино"]);
		assert.equal(t.album_id, null, "файл в корне без тега альбома — без альбома");
	});

	it("декодирует latin1-теги с кириллицей как cp1251", () => {
		const t = track("cp1251.mp3");
		assert.equal(t.title, "Привет");
		assert.deepEqual(t.artists.map((a) => a.name), [UNKNOWN_ARTIST]);
	});

	it("считает длительность mp3 (CBR и Xing) и flac", () => {
		// 100 кадров × 417 байт × 8 / 128 kbps ≈ 2606 мс
		assert.ok(Math.abs(track("Альбом/01 трек.mp3").duration_ms - 2606) <= 5);
		// Xing: 1000 кадров × 1152 / 44100 ≈ 26122 мс
		assert.equal(track("Альбом/02 трек.mp3").duration_ms, 26122);
		assert.equal(track("lossless/track.flac").duration_ms, 3000);
	});

	it("выбирает обложки: парная > встроенная > общая папки", () => {
		assert.match(track("Кино - Группа крови.mp3").cover_path, /^temp\/Кино - Группа крови\.jpg\?v=/);
		assert.match(track("Альбом/01 трек.mp3").cover_path, /^temp\/Альбом\/cover\.png\?v=/);

		const embedded = track("cp1251.mp3").cover_path;
		assert.match(embedded, /^local-covers\/[0-9a-f]+\.jpg$/);
		assert.ok(embeddedCovers.get(embedded).data.equals(FAKE_JPEG));
		assert.ok(!embedded.includes("Кино"), "чужая парная картинка не подхватывается");
	});

	it("читает теги и картинку FLAC", () => {
		const t = track("lossless/track.flac");
		assert.equal(t.title, "Flac Song");
		assert.equal(t.track_no, 7);
		assert.deepEqual(t.artists.map((a) => [a.name, a.role]), [
			["A", "main"],
			["B", "feat"],
		]);
		assert.match(t.cover_path, /^local-covers\/[0-9a-f]+\.png$/);
	});

	it("находит парный .lrc", () => {
		assert.match(track("Альбом/01 трек.mp3").lyrics_path, /^temp\/Альбом\/01 трек\.lrc\?v=/);
		assert.equal(track("Альбом/02 трек.mp3").lyrics_path, null);
	});

	it("генерирует стабильные уникальные UUID", () => {
		const ids = manifest.tracks.map((t) => t.id);
		assert.equal(new Set(ids).size, ids.length);
		for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
		const again = scanLocalTracks(root, { mediaPrefix: "temp" }).manifest.tracks.map((t) => t.id);
		assert.deepEqual(again, ids);
	});

	it("возвращает пустой каталог, если папки нет", () => {
		assert.deepEqual(scanLocalTracks(path.join(root, "missing")).manifest, { artists: [], albums: [], tracks: [] });
	});

	it("не падает на битом файле", () => {
		const broken = write("broken.mp3", Buffer.from("ID3\x04\x00\x00\x7f\x7f\x7f\x7fgarbage", "latin1"));
		assert.deepEqual(readAudioMeta(broken).tags, {});
	});

	it("объединяет несколько фреймов TPE1 в ID3v2.3", () => {
		const multiArtistFile = write(
			"multi-tpe1.mp3",
			Buffer.concat([
				id3Tag(3, [
					id3Frame("TIT2", utf16("Дуэт"), 3),
					id3Frame("TPE1", utf16("Первый"), 3),
					id3Frame("TPE1", utf16("Второй"), 3),
				]),
				mp3Frames(10),
			]),
		);
		const meta = readAudioMeta(multiArtistFile);
		assert.equal(meta.tags.artist, "Первый; Второй");
	});

	it("не падает на усечённых буферах FLAC, MP4 и WAV", () => {
		const brokenFlac = write("broken.flac", Buffer.from("fLaC\x86\x00\x00\x10short", "latin1"));
		const brokenWav = write("broken.wav", Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt \x04\x00\x00\x00\x01\x00", "latin1"));
		const brokenM4a = write("broken.m4a", Buffer.from("\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00moov\x00\x00", "latin1"));
		assert.equal(readAudioMeta(brokenFlac).durationMs, null);
		assert.equal(readAudioMeta(brokenWav).durationMs, null);
		assert.equal(readAudioMeta(brokenM4a).durationMs, null);
	});

	it("ставит release_date = null, если у альбома нет тега года", () => {
		const losslessAlbum = manifest.albums.find((a) => a.title === "Lossless");
		assert.ok(losslessAlbum);
		assert.equal(losslessAlbum.release_date, null);
	});
});
