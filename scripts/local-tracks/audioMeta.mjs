// ============================================================================
// Чтение метаданных аудиофайлов без внешних зависимостей:
//   - mp3: ID3v2 (2.2/2.3/2.4) — текстовые теги и встроенная обложка (APIC),
//          длительность по заголовку Xing/Info/VBRI или по битрейту (CBR);
//   - flac: Vorbis-комментарии, PICTURE и длительность из STREAMINFO;
//   - m4a/mp4: только длительность (mvhd);
//   - wav: только длительность.
// Любая ошибка разбора не роняет сборку: возвращаются пустые метаданные.
// ============================================================================
import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import path from "node:path";

const MAX_TEXT_BYTES = 64 * 1024;
const MAX_COMMENT_BYTES = 1024 * 1024;
const MAX_PICTURE_BYTES = 15 * 1024 * 1024;
const FRONT_COVER = 3;

// ----------------------------------------------------------------------------
// Общие утилиты
// ----------------------------------------------------------------------------

function readBytes(fd, position, length) {
	const buf = Buffer.alloc(Math.max(0, length));
	const read = length > 0 ? readSync(fd, buf, 0, length, position) : 0;
	return read === length ? buf : buf.subarray(0, read);
}

function syncsafe(buf, offset) {
	return (
		((buf[offset] & 0x7f) << 21) |
		((buf[offset + 1] & 0x7f) << 14) |
		((buf[offset + 2] & 0x7f) << 7) |
		(buf[offset + 3] & 0x7f)
	);
}

/** Определяет формат картинки по сигнатуре (MIME в тегах часто врёт) */
function sniffImage(data) {
	if (data.length < 12) return null;
	if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
	if (data[0] === 0x89 && data.toString("latin1", 1, 4) === "PNG") return { mime: "image/png", ext: "png" };
	if (data.toString("latin1", 0, 3) === "GIF") return { mime: "image/gif", ext: "gif" };
	if (data.toString("latin1", 0, 4) === "RIFF" && data.toString("latin1", 8, 12) === "WEBP") {
		return { mime: "image/webp", ext: "webp" };
	}
	return null;
}

function makePicture(type, data) {
	const kind = sniffImage(data);
	return kind ? { type, ...kind, data: Buffer.from(data) } : null;
}

/** Предпочитаем «переднюю обложку», иначе первую найденную картинку */
function betterPicture(current, candidate) {
	if (!candidate) return current;
	if (!current) return candidate;
	return candidate.type === FRONT_COVER && current.type !== FRONT_COVER ? candidate : current;
}

/** Добавляет значение тега; повторяющиеся (например, несколько ARTIST) склеивает через `; ` */
function addTag(tags, key, value) {
	const clean = String(value ?? "").trim();
	if (!clean) return;
	tags[key] = tags[key] ? `${tags[key]}; ${clean}` : clean;
}

// ----------------------------------------------------------------------------
// ID3v2
// ----------------------------------------------------------------------------

const ID3_TEXT_FRAMES = {
	TIT2: "title",
	TT2: "title",
	TPE1: "artist",
	TP1: "artist",
	TALB: "album",
	TAL: "album",
	TRCK: "track",
	TRK: "track",
	TPOS: "disc",
	TPA: "disc",
	TYER: "year",
	TYE: "year",
	TDRC: "year",
};

/**
 * ISO-8859-1 в тегах русских mp3 почти всегда на деле windows-1251.
 * Если байты из верхней половины выглядят как кириллица — декодируем как cp1251.
 */
function decodeLatin1OrCp1251(bytes) {
	let high = 0;
	let cyrillicLike = 0;
	for (const b of bytes) {
		if (b >= 0x80) {
			high += 1;
			if (b >= 0xc0 || b === 0xa8 || b === 0xb8) cyrillicLike += 1;
		}
	}
	if (high >= 2 && cyrillicLike === high) {
		try {
			return new TextDecoder("windows-1251").decode(bytes);
		} catch {
			// Node без полного ICU — остаёмся на latin1
		}
	}
	return bytes.toString("latin1");
}

function decodeUtf16(bytes, bigEndian) {
	let data = bytes;
	let be = bigEndian;
	if (data.length >= 2 && data[0] === 0xfe && data[1] === 0xff) {
		be = true;
		data = data.subarray(2);
	} else if (data.length >= 2 && data[0] === 0xff && data[1] === 0xfe) {
		be = false;
		data = data.subarray(2);
	}
	const even = Buffer.from(data.subarray(0, data.length - (data.length % 2)));
	if (be) even.swap16();
	return even.toString("utf16le");
}

function decodeId3Text(body) {
	if (body.length < 2) return [];
	const encoding = body[0];
	const payload = body.subarray(1);
	let text;
	if (encoding === 1) text = decodeUtf16(payload, false);
	else if (encoding === 2) text = decodeUtf16(payload, true);
	else if (encoding === 3) text = payload.toString("utf8");
	else text = decodeLatin1OrCp1251(payload);
	// В 2.4 несколько значений разделены \0
	return text
		.split("\0")
		.map((part) => part.replace(/^\uFEFF/, "").trim())
		.filter(Boolean);
}

/** APIC (2.3/2.4) / PIC (2.2): кодировка, MIME, тип, описание, данные */
function parseId3Picture(body, isV22) {
	if (body.length < 6) return null;
	const encoding = body[0];
	let pos = 1;
	if (isV22) {
		pos = 4; // 3-символьный формат вместо MIME
	} else {
		const end = body.indexOf(0, pos);
		if (end < 0) return null;
		pos = end + 1;
	}
	if (pos >= body.length) return null;
	const type = body[pos];
	pos += 1;
	if (encoding === 1 || encoding === 2) {
		while (pos + 1 < body.length && !(body[pos] === 0 && body[pos + 1] === 0)) pos += 2;
		pos += 2;
	} else {
		const end = body.indexOf(0, pos);
		if (end < 0) return null;
		pos = end + 1;
	}
	return pos < body.length ? makePicture(type, body.subarray(pos)) : null;
}

/** Читает ID3v2 в начале файла. `end` — смещение, с которого начинаются аудиоданные. */
function readId3(fd) {
	const result = { tags: {}, picture: null, end: 0 };
	const header = readBytes(fd, 0, 10);
	if (header.length < 10 || header.toString("latin1", 0, 3) !== "ID3") return result;

	const major = header[3];
	const flags = header[5];
	const framesEnd = 10 + syncsafe(header, 6);
	result.end = framesEnd + (major === 4 && flags & 0x10 ? 10 : 0);

	// Несинхронизация всего тега (0x80) встречается редко — такие теги пропускаем
	if (major < 2 || major > 4 || flags & 0x80) return result;

	let pos = 10;
	if (major >= 3 && flags & 0x40) {
		const ext = readBytes(fd, pos, 4);
		pos += major === 4 ? syncsafe(ext, 0) : ext.readUInt32BE(0) + 4;
	}

	const headerSize = major === 2 ? 6 : 10;
	const idLength = major === 2 ? 3 : 4;

	while (pos + headerSize <= framesEnd) {
		const fh = readBytes(fd, pos, headerSize);
		if (fh.length < headerSize || fh[0] === 0) break;

		const id = fh.toString("latin1", 0, idLength);
		let size;
		if (major === 2) size = (fh[3] << 16) | (fh[4] << 8) | fh[5];
		else if (major === 4) size = syncsafe(fh, 4);
		else size = fh.readUInt32BE(4);
		if (size <= 0 || pos + headerSize + size > framesEnd) break;

		// Сжатые/зашифрованные/несинхронизированные фреймы не разбираем
		const formatFlags = major === 2 ? 0 : fh[9];
		const unsupported = major === 3 ? formatFlags & 0xc0 : major === 4 ? formatFlags & 0x0f : 0;
		const bodyAt = pos + headerSize;
		const key = ID3_TEXT_FRAMES[id];

		if (!unsupported && key && (key === "artist" || !result.tags[key]) && size <= MAX_TEXT_BYTES) {
			for (const value of decodeId3Text(readBytes(fd, bodyAt, size))) addTag(result.tags, key, value);
		} else if (!unsupported && (id === "APIC" || id === "PIC") && size <= MAX_PICTURE_BYTES) {
			result.picture = betterPicture(result.picture, parseId3Picture(readBytes(fd, bodyAt, size), major === 2));
		}
		pos = bodyAt + size;
	}
	return result;
}

// ----------------------------------------------------------------------------
// MPEG audio (mp3): длительность
// ----------------------------------------------------------------------------

const MPEG_BITRATES = {
	"1-1": [32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
	"1-2": [32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
	"1-3": [32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
	"2-1": [32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
	"2-2": [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
	"2-3": [8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const MPEG_SAMPLE_RATES = {
	3: [44100, 48000, 32000], // MPEG-1
	2: [22050, 24000, 16000], // MPEG-2
	0: [11025, 12000, 8000], // MPEG-2.5
};

function parseMpegHeader(buf, i) {
	if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) return null;
	const versionBits = (buf[i + 1] >> 3) & 3;
	const layerBits = (buf[i + 1] >> 1) & 3;
	const bitrateIdx = buf[i + 2] >> 4;
	const srIdx = (buf[i + 2] >> 2) & 3;
	const padding = (buf[i + 2] >> 1) & 1;
	if (versionBits === 1 || layerBits === 0 || bitrateIdx === 0 || bitrateIdx === 15 || srIdx === 3) {
		return null;
	}
	const layer = 4 - layerBits;
	const family = versionBits === 3 ? 1 : 2;
	const bitrate = MPEG_BITRATES[`${family}-${layer}`][bitrateIdx - 1] * 1000;
	const sampleRate = MPEG_SAMPLE_RATES[versionBits][srIdx];
	const samplesPerFrame = layer === 1 ? 384 : layer === 3 && family === 2 ? 576 : 1152;
	const frameLength =
		layer === 1
			? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4
			: Math.floor(((samplesPerFrame / 8) * bitrate) / sampleRate) + padding;
	return { bitrate, sampleRate, samplesPerFrame, frameLength };
}

function mp3DurationMs(fd, fileSize, audioStart) {
	const chunk = readBytes(fd, audioStart, 128 * 1024);
	for (let i = 0; i + 4 <= chunk.length; i += 1) {
		const h = parseMpegHeader(chunk, i);
		if (!h || h.frameLength < 4) continue;
		// Подтверждаем, что следующий кадр начинается там, где должен (защита от ложной синхры)
		const next = i + h.frameLength;
		if (next + 4 <= chunk.length && !parseMpegHeader(chunk, next)) continue;

		const frame = chunk.subarray(i, Math.min(chunk.length, i + h.frameLength));
		let frames = null;
		let xing = frame.indexOf("Xing", 0, "latin1");
		if (xing < 0) xing = frame.indexOf("Info", 0, "latin1");
		if (xing >= 0 && xing + 12 <= frame.length) {
			if (frame.readUInt32BE(xing + 4) & 1) frames = frame.readUInt32BE(xing + 8);
		} else {
			const vbri = frame.indexOf("VBRI", 0, "latin1");
			if (vbri >= 0 && vbri + 18 <= frame.length) frames = frame.readUInt32BE(vbri + 14);
		}
		if (frames) return Math.round(((frames * h.samplesPerFrame) / h.sampleRate) * 1000);

		let audioBytes = fileSize - (audioStart + i);
		if (fileSize >= 128 && readBytes(fd, fileSize - 128, 3).toString("latin1") === "TAG") audioBytes -= 128;
		return audioBytes > 0 ? Math.round(((audioBytes * 8) / h.bitrate) * 1000) : null;
	}
	return null;
}

// ----------------------------------------------------------------------------
// FLAC
// ----------------------------------------------------------------------------

const VORBIS_KEYS = {
	TITLE: "title",
	ARTIST: "artist",
	ALBUM: "album",
	TRACKNUMBER: "track",
	DISCNUMBER: "disc",
	DATE: "year",
	YEAR: "year",
};

function parseVorbisComments(buf, tags) {
	let p = 0;
	const u32 = () => {
		if (p + 4 > buf.length) return null;
		const v = buf.readUInt32LE(p);
		p += 4;
		return v;
	};
	const vendorLength = u32();
	if (vendorLength === null) return;
	p += vendorLength;
	const count = u32();
	if (count === null) return;
	for (let n = 0; n < count && p + 4 <= buf.length; n += 1) {
		const len = u32();
		if (len === null || p + len > buf.length) break;
		const entry = buf.toString("utf8", p, p + len);
		p += len;
		const eq = entry.indexOf("=");
		const key = VORBIS_KEYS[entry.slice(0, eq).toUpperCase()];
		if (eq <= 0 || !key) continue;
		// Несколько ARTIST — это несколько исполнителей; для прочих полей берём первое
		if (key === "artist" || !tags[key]) addTag(tags, key, entry.slice(eq + 1));
	}
}

function parseFlacPicture(buf) {
	let p = 0;
	const u32 = () => {
		if (p + 4 > buf.length) return null;
		const v = buf.readUInt32BE(p);
		p += 4;
		return v;
	};
	const type = u32();
	const mimeLength = u32();
	if (type === null || mimeLength === null) return null;
	p += mimeLength;
	const descriptionLength = u32();
	if (descriptionLength === null) return null;
	p += descriptionLength + 16; // ширина, высота, глубина, палитра
	const dataLength = u32();
	if (dataLength === null || p + dataLength > buf.length) return null;
	return makePicture(type, buf.subarray(p, p + dataLength));
}

function readFlac(fd, fileSize, startAt) {
	const result = { tags: {}, picture: null, durationMs: null };
	if (readBytes(fd, startAt, 4).toString("latin1") !== "fLaC") return result;

	let pos = startAt + 4;
	let isLast = false;
	while (!isLast && pos + 4 <= fileSize) {
		const h = readBytes(fd, pos, 4);
		isLast = Boolean(h[0] & 0x80);
		const type = h[0] & 0x7f;
		const length = (h[1] << 16) | (h[2] << 8) | h[3];
		pos += 4;

		if (type === 0 && length >= 18) {
			const d = readBytes(fd, pos, 18);
			const sampleRate = (d[10] << 12) | (d[11] << 4) | (d[12] >> 4);
			const totalSamples = (d[13] & 0x0f) * 2 ** 32 + d.readUInt32BE(14);
			if (sampleRate > 0 && totalSamples > 0) {
				result.durationMs = Math.round((totalSamples / sampleRate) * 1000);
			}
		} else if (type === 4 && length <= MAX_COMMENT_BYTES) {
			parseVorbisComments(readBytes(fd, pos, length), result.tags);
		} else if (type === 6 && length <= MAX_PICTURE_BYTES) {
			result.picture = betterPicture(result.picture, parseFlacPicture(readBytes(fd, pos, length)));
		}
		pos += length;
	}
	return result;
}

// ----------------------------------------------------------------------------
// MP4 / M4A и WAV: только длительность
// ----------------------------------------------------------------------------

function findMp4Atom(fd, start, end, type) {
	let pos = start;
	while (pos + 8 <= end) {
		const h = readBytes(fd, pos, 16);
		let size = h.readUInt32BE(0);
		let headerLength = 8;
		if (size === 1 && h.length >= 16) {
			size = Number(h.readBigUInt64BE(8));
			headerLength = 16;
		} else if (size === 0) {
			size = end - pos;
		}
		if (size < headerLength) return null;
		if (h.toString("latin1", 4, 8) === type) {
			return { start: pos + headerLength, end: Math.min(end, pos + size) };
		}
		pos += size;
	}
	return null;
}

function mp4DurationMs(fd, fileSize) {
	const moov = findMp4Atom(fd, 0, fileSize, "moov");
	const mvhd = moov && findMp4Atom(fd, moov.start, moov.end, "mvhd");
	if (!mvhd) return null;
	const d = readBytes(fd, mvhd.start, 32);
	if (d.length < 20) return null;
	const isV1 = d[0] === 1;
	if (isV1 && d.length < 32) return null;
	const timescale = d.readUInt32BE(isV1 ? 20 : 12);
	const duration = isV1 ? Number(d.readBigUInt64BE(24)) : d.readUInt32BE(16);
	return timescale > 0 && duration > 0 ? Math.round((duration / timescale) * 1000) : null;
}

function wavDurationMs(fd, fileSize) {
	const h = readBytes(fd, 0, 12);
	if (h.length < 12 || h.toString("latin1", 0, 4) !== "RIFF" || h.toString("latin1", 8, 12) !== "WAVE") return null;
	let pos = 12;
	let byteRate = 0;
	while (pos + 8 <= fileSize) {
		const c = readBytes(fd, pos, 8);
		if (c.length < 8) return null;
		const id = c.toString("latin1", 0, 4);
		const length = c.readUInt32LE(4);
		if (id === "fmt ") {
			const fmt = readBytes(fd, pos + 8, 12);
			if (fmt.length >= 12) byteRate = fmt.readUInt32LE(8);
		}
		if (id === "data") {
			const dataLength = Math.min(length, fileSize - pos - 8);
			return byteRate > 0 ? Math.round((dataLength / byteRate) * 1000) : null;
		}
		pos += 8 + length + (length & 1);
	}
	return null;
}

// ----------------------------------------------------------------------------
// Точка входа
// ----------------------------------------------------------------------------

/**
 * @returns {{ tags: Record<string,string>, durationMs: number|null,
 *   picture: { type: number, mime: string, ext: string, data: Buffer } | null }}
 */
export function readAudioMeta(filePath) {
	const empty = { tags: {}, durationMs: null, picture: null };
	const ext = path.extname(filePath).toLowerCase();
	let fd;
	try {
		fd = openSync(filePath, "r");
		const fileSize = fstatSync(fd).size;

		if (ext === ".mp3") {
			const id3 = readId3(fd);
			return { tags: id3.tags, picture: id3.picture, durationMs: mp3DurationMs(fd, fileSize, id3.end) };
		}
		if (ext === ".flac") {
			// Изредка перед fLaC лежит ID3 — пропускаем его
			return readFlac(fd, fileSize, readId3(fd).end);
		}
		if (ext === ".m4a" || ext === ".mp4") return { ...empty, durationMs: mp4DurationMs(fd, fileSize) };
		if (ext === ".wav") return { ...empty, durationMs: wavDurationMs(fd, fileSize) };
		return empty;
	} catch {
		return empty;
	} finally {
		if (fd !== undefined) closeSync(fd);
	}
}
