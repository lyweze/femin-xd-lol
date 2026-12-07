// ============================================================================
// Мок-данные каталога в строгом соответствии со схемами OpenAPI (Image, UUID, ms)
// Медиа сканируются из public/temp/ на этапе dev/build (виртуальный модуль)
// ============================================================================
import localManifest from "virtual:local-tracks";

const BASE_URL = import.meta.env?.BASE_URL ?? "/";


/**
 * Генерирует минималистичную SVG-обложку в эстетике Matte Obsidian & Smoked Glass
 * в виде `data:`-URI (используется как фолбэк при отсутствии локального файла).
 */
export function makeArtworkDataUrl(primary, secondary, label = "", size = 300) {
	const safeLabel = String(label || "")
		.replace(/[<>&"']/g, "")
		.slice(0, 18);
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 300 300">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${primary}"/>
      <stop offset="100%" stop-color="${secondary}"/>
    </linearGradient>
    <radialGradient id="glow" cx="30%" cy="25%" r="70%">
      <stop offset="0%" stop-color="#e6e3dd" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#161615" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="300" height="300" fill="url(#bg)"/>
  <rect width="300" height="300" fill="url(#glow)"/>
  <circle cx="150" cy="142" r="78" fill="none" stroke="#e6e3dd" stroke-opacity="0.14" stroke-width="1.5"/>
  <circle cx="150" cy="142" r="46" fill="none" stroke="#e6e3dd" stroke-opacity="0.2" stroke-width="1"/>
  <circle cx="150" cy="142" r="8" fill="#e6e3dd" fill-opacity="0.35"/>
  <text x="150" y="264" text-anchor="middle" fill="#e6e3dd" fill-opacity="0.55" font-family="sans-serif" font-size="11" letter-spacing="3">${safeLabel.toUpperCase()}</text>
</svg>`;
	return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * Возвращает объект Image (96 / 300 / 640 px) в формате бэкенда.
 */
export function makeImageSet(primary, secondary, label = "") {
	return {
		small_url: makeArtworkDataUrl(primary, secondary, "", 96),
		medium_url: makeArtworkDataUrl(primary, secondary, label, 300),
		large_url: makeArtworkDataUrl(primary, secondary, label, 640),
	};
}

/**
 * Превращает путь из манифеста (`temp/папка/файл.mp3?v=...`) в URL с учётом BASE_URL.
 * Сегменты кодируются (кириллица в Safari, Vite и Tauri WebView), query (`?v=`) — нет.
 */
function buildMediaUrl(relativePath) {
	if (!relativePath) return null;
	const [pathPart, query] = String(relativePath).split("?");
	const encoded = pathPart
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/");
	return `${BASE_URL}${encoded}${query ? `?${query}` : ""}`;
}

/**
 * Собирает объект Image: локальная картинка + ленивая SVG-заглушка на случай ошибки
 * (SVG генерируется только при реальной ошибке загрузки), либо сразу заглушка, если картинки нет.
 */
function makeCoverImage(coverPath, primary, secondary, label) {
	const coverUrl = buildMediaUrl(coverPath);
	if (!coverUrl) {
		return makeImageSet(primary, secondary, label);
	}

	let fallbackCache = null;
	const getFallback = () => {
		if (!fallbackCache) {
			fallbackCache = makeImageSet(primary, secondary, label);
		}
		return fallbackCache;
	};

	return {
		small_url: coverUrl,
		medium_url: coverUrl,
		large_url: coverUrl,
		get fallback_small_url() {
			return getFallback().small_url;
		},
		get fallback_medium_url() {
			return getFallback().medium_url;
		},
		get fallback_large_url() {
			return getFallback().large_url;
		},
	};
}

// ============================================================================
// Исполнители, альбомы и треки собираются автоматически из `public/temp/`
// (см. scripts/vite-plugin-local-tracks.mjs): достаточно положить туда аудиофайлы
// (можно с cover.jpg и .lrc рядом).
// ============================================================================

// ============================================================================
// Исполнители
// ============================================================================
export const MOCK_ARTISTS = localManifest.artists.map((artist) => ({
	id: artist.id,
	name: artist.name,
	bio: "",
	avatar: makeCoverImage(artist.avatar_path, artist.primary, artist.secondary, artist.name),
	accent: artist.accent,
}));

// ============================================================================
// Альбомы и релизы
// ============================================================================
export const MOCK_ALBUMS = localManifest.albums.map((album) => ({
	id: album.id,
	title: album.title,
	type: album.type,
	release_date: album.release_date,
	cover: makeCoverImage(album.cover_path, album.primary, album.secondary, album.title),
	accent: album.accent,
	artists: album.artists,
	track_count: album.track_count,
}));

// ============================================================================
// Треки каталога (UUID, duration_ms, disc_no, track_no, explicit, artists[])
// Длительность считается при сканировании; если формат не разобран (0) — плеер
// определит её сам по метаданным аудио.
// ============================================================================
export const MOCK_TRACKS = localManifest.tracks.map((track) => ({
	id: track.id,
	album_id: track.album_id,
	title: track.title,
	disc_no: track.disc_no,
	track_no: track.track_no,
	duration_ms: track.duration_ms,
	explicit: false,
	cover: makeCoverImage(track.cover_path, track.primary, track.secondary, track.title),
	accent: track.accent,
	audio_url: buildMediaUrl(track.audio_path),
	lyrics_lrc_url: buildMediaUrl(track.lyrics_path),
	artists: track.artists,
	lyrics_languages: [],
}));

// ============================================================================
// Пользовательские плейлисты (`cover: null` — рендерит градиент через CollectionCover)
// ============================================================================
export const MOCK_PLAYLISTS = [
	{
		id: "1",
		title: "playlist",
		type: "playlist",
		description: "",
		cover: null,
		accent: "#b89074",
		track_ids: MOCK_TRACKS.map((track) => track.id),
	},
];

// ============================================================================
// Синхронизированные и статичные тексты песен (схема AdminLyrics)
// ============================================================================
export const MOCK_LYRICS = {};

// ============================================================================
// Поисковые индексы O(1) и хелперы по мок-каталогу
// ============================================================================
const ARTISTS_BY_ID = new Map(MOCK_ARTISTS.map((artist) => [artist.id, artist]));
const ALBUMS_BY_ID = new Map(MOCK_ALBUMS.map((album) => [album.id, album]));
const TRACKS_BY_ALBUM_ID = new Map();

for (const track of MOCK_TRACKS) {
	if (!track.album_id) continue;
	const list = TRACKS_BY_ALBUM_ID.get(track.album_id);
	if (list) {
		list.push(track);
	} else {
		TRACKS_BY_ALBUM_ID.set(track.album_id, [track]);
	}
}
for (const list of TRACKS_BY_ALBUM_ID.values()) {
	list.sort((a, b) => a.disc_no - b.disc_no || a.track_no - b.track_no);
}

/** Ищет артиста по UUID */
export function getArtistById(id) {
	return ARTISTS_BY_ID.get(id) ?? null;
}

/** Ищет альбом по UUID */
export function getAlbumById(id) {
	return ALBUMS_BY_ID.get(id) ?? null;
}

/** Возвращает треки альбома, отсортированные по диску и порядковому номеру */
export function getTracksByAlbumId(albumId) {
	return TRACKS_BY_ALBUM_ID.get(albumId) ?? [];
}

/** Разворачивает список ID треков плейлиста в реальные объекты треков */
export function getTracksByPlaylist(playlist, tracksPool = MOCK_TRACKS) {
	if (!playlist) return [];
	const byId = new Map(tracksPool.map((t) => [t.id, t]));
	return playlist.track_ids.map((id) => byId.get(id)).filter(Boolean);
}
