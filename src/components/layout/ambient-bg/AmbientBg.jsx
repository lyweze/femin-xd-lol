// ============================================================================
// Адаптивный ambient-фон главного окна под обложку текущего трека (`AmbientBg`)
// ============================================================================
import { memo } from "react";
import { usePlaybackState } from "../../../context/playerContexts.js";
import AmbientBackdrop from "../../shared/ambient-backdrop/AmbientBackdrop.jsx";

const AmbientBg = memo(function AmbientBg() {
	const { currentTrack } = usePlaybackState();

	return (
		<AmbientBackdrop
			coverUrl={currentTrack?.cover?.small_url ?? null}
			fallbackAccent={currentTrack?.accent}
			variant="main"
		/>
	);
});

export default AmbientBg;
