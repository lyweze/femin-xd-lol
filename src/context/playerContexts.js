// ============================================================================
// Split Context плеера: доменное разделение состояния для точечных ререндеров
// - LibraryStateContext:  каталог, локальные треки, плейлисты, лайки, тексты
// - PlaybackStateContext: текущий трек, очередь, Play/Pause, shuffle/repeat/crossfade
// - PlayerVolumeContext:  громкость и mute (изолировано от списков при драге слайдера)
// - PlayerUiStateContext: полноэкранный режим, контекстное меню, редактор трека, тосты
// - PlayerTimeContext:    высокочастотные тики таймера (currentTimeMs / durationMs / progress)
// - PlayerActionsContext: стабильные мемоизированные методы (0 ререндеров)
// ============================================================================
import { createContext, useContext } from "react";

export const LibraryStateContext = createContext(null);
export const PlaybackStateContext = createContext(null);
export const PlayerVolumeContext = createContext(null);
export const PlayerUiStateContext = createContext(null);
export const PlayerTimeContext = createContext(null);
export const PlayerActionsContext = createContext(null);

/** Каталог, локальные загрузки, плейлисты, лайки и тексты песен */
export function useLibraryState() {
	const ctx = useContext(LibraryStateContext);
	if (!ctx) throw new Error("useLibraryState must be used inside <PlayerProvider>");
	return ctx;
}

/** Состояние воспроизведения, очереди и режимов Shuffle / Repeat / Crossfade */
export function usePlaybackState() {
	const ctx = useContext(PlaybackStateContext);
	if (!ctx) throw new Error("usePlaybackState must be used inside <PlayerProvider>");
	return ctx;
}

/** Громкость и режим Mute (подписываются только контролы громкости) */
export function useVolumeState() {
	const ctx = useContext(PlayerVolumeContext);
	if (!ctx) throw new Error("useVolumeState must be used inside <PlayerProvider>");
	return ctx;
}

/** Состояние UI-оверлеев: полноэкранный плеер, меню трека, редактор локального трека и тосты */
export function usePlayerUiState() {
	const ctx = useContext(PlayerUiStateContext);
	if (!ctx) throw new Error("usePlayerUiState must be used inside <PlayerProvider>");
	return ctx;
}

/** Часто обновляемые данные времени (`currentTimeMs`, `durationMs`, `progress`) */
export function usePlayerTime() {
	const ctx = useContext(PlayerTimeContext);
	if (!ctx) throw new Error("usePlayerTime must be used inside <PlayerProvider>");
	return ctx;
}

/** Стабильные мемоизированные методы управления (не вызывают ререндеры при изменении состояния) */
export function usePlayerActions() {
	const ctx = useContext(PlayerActionsContext);
	if (!ctx) throw new Error("usePlayerActions must be used inside <PlayerProvider>");
	return ctx;
}
