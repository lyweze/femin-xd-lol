// ============================================================================
// Сканирование папки с треками (`public/temp/`) в манифест каталога.
//
// Правила раскладки (любая глубина вложенности):
//   - каждый аудиофайл = отдельный трек;
//   - название/исполнитель/альбом/номер/год — из тегов (mp3: ID3, flac: Vorbis),
//     иначе из имени файла (`01. Исполнитель - Название.mp3` или `Название.mp3`);
//   - обложка: картинка с тем же именем, что у аудио → встроенная в файл →
//     cover/folder/front.* в папке → единственная «ничья» картинка в папке;
//   - текст: `.lrc` с тем же именем, что у аудио, иначе `lyrics.lrc` (если в папке один трек);
//   - альбом: тег альбома, иначе имя подпапки (файлы в корне без тега — без альбома).
//
// ID — детерминированные UUID: трек от относительного пути файла, поэтому лайки
// и плейлисты переживают пересборку, пока файл не переименован и не перемещён.
// ============================================================================
import { createHash } from "node:crypto";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { readAudioMeta } from "./audioMeta.mjs";

export const AUDIO_EXT = new Set([".mp3", ".m4a", ".aac", ".ogg", ".oga", ".opus", ".wav", ".flac", ".webm"]);
const IMAGE_EXT = new Set([".jpg", ".jpeg", ".png", ".webp", ".avif", ".gif"]);
const COVER_BASENAMES = ["cover", "folder", "front", "artwork", "album"];
export const UNKNOWN_ARTIST = "Unknown Artist";
/** Путь (относительно base сайта), по которому раздаются извлечённые встроенные обложки */
export const EMBEDDED_COVERS_DIR = "local-covers";

const collator = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });

// ----------------------------------------------------------------------------
// Утилиты
// ----------------------------------------------------------------------------

function sha1(value) {
	return createHash("sha1").update(value).digest("hex");
}

/** UUID (формат v5) из sha1 строки — стабилен между сборками */
export function stableUuid(key) {
	const hex = sha1(key);
	const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
	return [
		hex.slice(0, 8),
		hex.slice(8, 12),
		`5${hex.slice(13, 16)}`,
		`${variant}${hex.slice(17, 20)}`,
		hex.slice(20, 32),
	].join("-");
}

function hslToHex(h, s, l) {
	const sat = s / 100;
	const lig = l / 100;
	const k = (n) => (n + h / 30) % 12;
	const a = sat * Math.min(lig, 1 - lig);
	const f = (n) => lig - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
	return `#${[f(0), f(8), f(4)]
		.map((x) => Math.round(x * 255).toString(16).padStart(2, "0"))
		.join("")}`;
}

/** Приглушённая пара цветов для SVG-заглушки и акцента, выведенная из ключа */
function paletteFor(key) {
	const hue = parseInt(sha1(key).slice(0, 4), 16) % 360;
	return {
		accent: hslToHex(hue, 42, 56),
		primary: hslToHex(hue, 40, 34),
		secondary: hslToHex(hue, 16, 11),
	};
}

function toPosix(p) {
	return p.split(path.sep).join("/");
}

function parseLeadingNumber(value) {
	const n = parseInt(String(value ?? ""), 10);
	return Number.isFinite(n) && n > 0 ? n : null;
}

function splitArtists(value) {
	return String(value)
		.split(/\s*;\s*/)
		.map((s) => s.trim())
		.filter(Boolean);
}

/** `01. Исполнитель - Название` → { trackNo: 1, artist, title } */
export function parseFileName(baseName) {
	let name = baseName.replace(/_/g, " ").replace(/\s+/g, " ").trim();
	let trackNo = null;

	const numbered = name.match(/^(\d{1,3})\s*(?:[.)\-–—]\s*|\s+)(.+)$/);
	if (numbered) {
		trackNo = Number(numbered[1]);
		name = numbered[2].trim();
	}

	const split = name.match(/^(.+?)\s+[-–—]\s+(.+)$/);
	if (split) return { trackNo, artist: split[1].trim(), title: split[2].trim() };
	return { trackNo, artist: null, title: name || baseName };
}

// ----------------------------------------------------------------------------
// Обход папок
// ----------------------------------------------------------------------------

function listDir(dir) {
	try {
		return readdirSync(dir, { withFileTypes: true })
			.filter((entry) => !entry.name.startsWith("."))
			.sort((a, b) => collator.compare(a.name, b.name));
	} catch {
		return [];
	}
}

/** Картинки папки: парная к треку (то же имя) и общая для папки */
function pickCovers(audioBase, images, audioBases) {
	const byBase = new Map(images.map((img) => [path.parse(img).name.toLowerCase(), img]));
	const paired = byBase.get(audioBase.toLowerCase()) ?? null;
	let shared = COVER_BASENAMES.map((name) => byBase.get(name)).find(Boolean) ?? null;
	if (!shared) {
		// Единственная картинка, не являющаяся парной к другому аудиофайлу
		const unclaimed = images.filter((img) => !audioBases.has(path.parse(img).name.toLowerCase()));
		shared = unclaimed.length === 1 ? unclaimed[0] : null;
	}
	return { paired, shared };
}

function pickLyrics(audioBase, lyricsFiles, audioCount) {
	const byBase = new Map(lyricsFiles.map((f) => [path.parse(f).name.toLowerCase(), f]));
	return byBase.get(audioBase.toLowerCase()) ?? (audioCount === 1 ? (byBase.get("lyrics") ?? null) : null);
}

function collectTrackFiles(rootDir, dir = rootDir, out = []) {
	const entries = listDir(dir);
	const files = entries.filter((e) => e.isFile()).map((e) => e.name);
	const byExt = (set) => files.filter((f) => set.has(path.extname(f).toLowerCase()));
	const audio = byExt(AUDIO_EXT);
	const images = byExt(IMAGE_EXT);
	const lyrics = byExt(new Set([".lrc"]));
	const audioBases = new Set(audio.map((f) => path.parse(f).name.toLowerCase()));
	const abs = (name) => (name ? path.join(dir, name) : null);

	for (const file of audio) {
		const base = path.parse(file).name;
		const covers = pickCovers(base, images, audioBases);
		out.push({
			absPath: path.join(dir, file),
			relPath: toPosix(path.relative(rootDir, path.join(dir, file))),
			dirRel: toPosix(path.relative(rootDir, dir)),
			folder: dir === rootDir ? null : path.basename(dir),
			baseName: base,
			pairedCoverAbs: abs(covers.paired),
			sharedCoverAbs: abs(covers.shared),
			lyricsAbs: abs(pickLyrics(base, lyrics, audio.length)),
		});
	}

	for (const entry of entries) {
		if (entry.isDirectory()) collectTrackFiles(rootDir, path.join(dir, entry.name), out);
	}
	return out;
}

// ----------------------------------------------------------------------------
// Сборка манифеста
// ----------------------------------------------------------------------------

/**
 * Строит манифест `{ artists, albums, tracks }` по содержимому папки.
 * Пути медиа в манифесте — относительно base сайта (`temp/...`, `local-covers/...`),
 * полный URL собирает клиент с учётом BASE_URL.
 *
 * @param {string} rootDir абсолютный путь к папке с треками
 * @param {{ mediaPrefix?: string }} options `mediaPrefix` — путь папки относительно `public/`
 * @returns {{ manifest: object, embeddedCovers: Map<string, { fileName: string, mime: string, data: Buffer }> }}
 */
export function scanLocalTracks(rootDir, { mediaPrefix = "temp" } = {}) {
	const embeddedCovers = new Map();
	if (!existsSync(rootDir)) {
		return { manifest: { artists: [], albums: [], tracks: [] }, embeddedCovers };
	}

	/** Путь от base + `?v=<mtime>`, чтобы заменённый файл с тем же именем не брался из кэша */
	const mediaPath = (absPath) => {
		const rel = toPosix(path.join(mediaPrefix, path.relative(rootDir, absPath)));
		try {
			return `${rel}?v=${Math.floor(statSync(absPath).mtimeMs).toString(36)}`;
		} catch {
			return rel;
		}
	};

	/** Встроенную обложку кладём под именем-хэшем: одинаковые картинки альбома — один файл */
	const embeddedCoverPath = (picture) => {
		const hash = sha1(picture.data).slice(0, 20);
		const fileName = `${EMBEDDED_COVERS_DIR}/${hash}.${picture.ext}`;
		if (!embeddedCovers.has(fileName)) {
			embeddedCovers.set(fileName, { fileName, mime: picture.mime, data: picture.data });
		}
		return fileName;
	};

	const artists = new Map();
	const albums = new Map();
	const tracks = [];

	const ensureArtist = (name, coverPath) => {
		const key = name.toLowerCase();
		const isUnknown = name === UNKNOWN_ARTIST;
		if (!artists.has(key)) {
			artists.set(key, {
				id: stableUuid(`artist:${key}`),
				name,
				avatar_path: isUnknown ? null : coverPath,
				...paletteFor(`artist:${key}`),
			});
		} else if (!isUnknown && !artists.get(key).avatar_path && coverPath) {
			artists.get(key).avatar_path = coverPath;
		}
		return artists.get(key);
	};

	for (const file of collectTrackFiles(rootDir)) {
		const meta = readAudioMeta(file.absPath);
		const tags = meta.tags;
		const fromName = parseFileName(file.baseName);

		let coverPath = null;
		if (file.pairedCoverAbs) coverPath = mediaPath(file.pairedCoverAbs);
		else if (meta.picture) coverPath = embeddedCoverPath(meta.picture);
		else if (file.sharedCoverAbs) coverPath = mediaPath(file.sharedCoverAbs);

		const artistNames = splitArtists(tags.artist || fromName.artist || UNKNOWN_ARTIST);
		const trackArtists = artistNames.map((name, idx) => {
			const artist = ensureArtist(name, coverPath);
			return { id: artist.id, name: artist.name, role: idx === 0 ? "main" : "feat" };
		});

		const albumTitle = tags.album || file.folder;
		const year = String(tags.year ?? "").match(/\d{4}/)?.[0] ?? null;
		let album = null;
		if (albumTitle) {
			// Альбом = одно название внутри одной папки (feat.-треки не разваливают альбом)
			const albumKey = `${file.dirRel}::${albumTitle.toLowerCase()}`;
			if (!albums.has(albumKey)) {
				albums.set(albumKey, {
					id: stableUuid(`album:${albumKey}`),
					title: albumTitle,
					release_date: year ? `${year}-01-01` : null,
					cover_path: coverPath,
					artists: [{ id: trackArtists[0].id, name: trackArtists[0].name }],
					...paletteFor(`album:${albumKey}`),
				});
			}
			album = albums.get(albumKey);
			if (!album.cover_path && coverPath) album.cover_path = coverPath;
			if (!album.release_date && year) album.release_date = `${year}-01-01`;
		}

		tracks.push({
			id: stableUuid(`track:${file.relPath}`),
			album_id: album?.id ?? null,
			title: tags.title || fromName.title,
			disc_no: parseLeadingNumber(tags.disc) ?? 1,
			track_no: parseLeadingNumber(tags.track) ?? fromName.trackNo,
			duration_ms: meta.durationMs ?? 0,
			audio_path: mediaPath(file.absPath),
			cover_path: coverPath,
			lyrics_path: file.lyricsAbs ? mediaPath(file.lyricsAbs) : null,
			artists: trackArtists,
			source_file: file.relPath,
			...paletteFor(`track:${file.relPath}`),
		});
	}

	// Номера треков: тег / префикс имени, иначе порядок файлов (внутри альбома — свой счёт)
	for (const album of albums.values()) {
		const albumTracks = tracks.filter((t) => t.album_id === album.id);
		albumTracks.forEach((t, idx) => {
			if (!t.track_no) t.track_no = idx + 1;
		});
		album.type = albumTracks.length === 1 ? "single" : "album";
		album.track_count = albumTracks.length;
	}
	tracks.forEach((t, idx) => {
		if (!t.track_no) t.track_no = idx + 1;
	});

	return {
		manifest: { artists: Array.from(artists.values()), albums: Array.from(albums.values()), tracks },
		embeddedCovers,
	};
}
