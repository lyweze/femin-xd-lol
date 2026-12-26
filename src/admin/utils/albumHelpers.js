// ============================================================================
// Общие константы и хелперы Admin Studio (типы релизов, статусы, тексты)
// ============================================================================
export { parseLrcText } from "../../utils/lrc.js";

/** Поддерживаемые типы релизов в каталоге */
export const ALBUM_TYPES = [
	{ value: "album", label: "Album" },
	{ value: "ep", label: "EP" },
	{ value: "single", label: "Single" },
	{ value: "compilation", label: "Compilation" },
];

/**
 * Определяет статус публикации альбома (`draft` / `scheduled` / `published`)
 * и возвращает ключ для CSS-бейджа + текст.
 *
 * @param {Object} album - Объект альбома
 * @param {number} [referenceMs] - Опорный timestamp (из state, чтобы не вызывать Date.now() при каждом рендере)
 */
export function getAlbumPublicationStatus(album, referenceMs) {
	if (!album?.published_at) {
		return { key: "draft", label: "DRAFT", isPublished: false, isScheduled: false };
	}

	const nowMs = referenceMs ?? Date.now();
	const isScheduled = new Date(album.published_at).getTime() > nowMs;

	return isScheduled
		? {
				key: "scheduled",
				label: `SCHEDULED • ${album.published_at.slice(0, 10)}`,
				shortLabel: "SCHEDULED",
				isPublished: true,
				isScheduled: true,
			}
		: {
				key: "published",
				label: "PUBLISHED",
				shortLabel: "PUBLISHED",
				isPublished: true,
				isScheduled: false,
			};
}

/** Вычисляет следующий свободный `track_no` в рамках указанного диска */
export function computeNextTrackNumber(tracks = [], discNo = 1) {
	const safeDisc = Math.max(1, Number(discNo) || 1);
	let maxNo = 0;
	for (const track of tracks) {
		if ((Number(track?.disc_no) || 1) === safeDisc) {
			maxNo = Math.max(maxNo, Number(track?.track_no) || 0);
		}
	}
	return maxNo + 1;
}

/** Сортирует треки альбома по `(disc_no, track_no)` в соответствии с сервером */
export function sortAlbumTracks(tracks = []) {
	return [...tracks].sort(
		(a, b) =>
			(Number(a?.disc_no) || 1) - (Number(b?.disc_no) || 1) ||
			(Number(a?.track_no) || 0) - (Number(b?.track_no) || 0),
	);
}

/**
 * Инициализирует черновик строк для формы редактирования текста песни,
 * сохраняя существующие пословные караоке-тайминги (`words`).
 */
export function buildInitialLyricsLines(currentLyrics) {
	if (!currentLyrics?.lines?.length) {
		return [{ start_ms: 0, end_ms: "", text: "", originalText: "", words: null }];
	}
	return currentLyrics.lines.map((line) => ({
		start_ms: line.start_ms ?? 0,
		end_ms: line.end_ms ?? "",
		text: line.text ?? "",
		originalText: line.text ?? "",
		words: Array.isArray(line.words) && line.words.length > 0 ? line.words : null,
	}));
}
