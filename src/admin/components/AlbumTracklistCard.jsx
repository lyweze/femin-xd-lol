// ============================================================================
// Треклист альбома в студии (`AlbumTracklistCard`)
// Включает форму добавления черновика трека, drag-and-drop сортировку и загрузку аудио.
// ============================================================================
import { useContext, useState } from "react";
import { formatDuration } from "../../utils/format.js";
import { API_ORIGIN, IS_MOCK_ADMIN_MODE } from "../../api/adminApi.js";
import { PlayerActionsContext } from "../../context/playerContexts.js";
import AudioUploader from "./AudioUploader.jsx";
import ConfirmActionButton from "./ConfirmActionButton.jsx";

function AlbumTracklistCard({
	albumArtists,
	allArtists,
	tracks,
	isPublished,
	isScheduled,
	uploadingTrackIds,
	onAddTrack,
	onUpdateTrack,
	onRemoveTrack,
	onUploadTrackAudio,
	onReprocessTrack,
	onReorderTracks,
	onOpenLyrics,
	onError,
}) {
	const playerActions = useContext(PlayerActionsContext);
	const [newTrackTitle, setNewTrackTitle] = useState("");
	const [newTrackDisc, setNewTrackDisc] = useState(1);
	const [newTrackExplicit, setNewTrackExplicit] = useState(false);
	const [selectedTrackArtistId, setSelectedTrackArtistId] = useState("");
	const [isAddingTrack, setIsAddingTrack] = useState(false);

	const [draggedTrackId, setDraggedTrackId] = useState(null);
	const [dragOverTrackId, setDragOverTrackId] = useState(null);
	const [confirmDeleteId, setConfirmDeleteId] = useState(null);

	const defaultArtistId = albumArtists?.[0]?.id || allArtists[0]?.id || "";
	const effectiveTrackArtistId = selectedTrackArtistId || defaultArtistId;
	const isDeleteBlocked = isPublished && tracks.length <= 1;

	const handleToggleExplicit = async (track) => {
		onError?.(null);
		try {
			await onUpdateTrack(track.id, { explicit: !track.explicit });
		} catch (err) {
			onError?.(err?.message || "Не удалось обновить параметры трека.");
		}
	};

	const handleConfirmRemove = async (trackId) => {
		if (isDeleteBlocked) {
			onError?.("В опубликованном альбоме должен остаться хотя бы 1 трек. Сначала снимите альбом с публикации.");
			setConfirmDeleteId(null);
			return;
		}
		onError?.(null);
		try {
			await onRemoveTrack(trackId);
			setConfirmDeleteId(null);
		} catch (err) {
			onError?.(err?.message || "Не удалось удалить трек.");
		}
	};

	const handleAddTrack = async (e) => {
		e.preventDefault();
		if (isPublished) {
			onError?.("Снимите альбом с публикации (Unpublish), чтобы добавлять новые треки.");
			return;
		}
		if (!effectiveTrackArtistId) {
			onError?.("Сначала создайте хотя бы одного артиста.");
			return;
		}
		setIsAddingTrack(true);
		onError?.(null);
		try {
			await onAddTrack({
				title: newTrackTitle.trim(),
				disc_no: Number(newTrackDisc) || 1,
				explicit: newTrackExplicit,
				artists: [{ artist_id: effectiveTrackArtistId, role: "main" }],
			});
			setNewTrackTitle("");
			setNewTrackExplicit(false);
		} catch (err) {
			onError?.(err?.message || "Не удалось добавить трек.");
		} finally {
			setIsAddingTrack(false);
		}
	};

	const handleDropOnTrack = async (targetTrackId) => {
		setDragOverTrackId(null);
		if (!draggedTrackId || draggedTrackId === targetTrackId) {
			setDraggedTrackId(null);
			return;
		}
		const fromIdx = tracks.findIndex((t) => t.id === draggedTrackId);
		const toIdx = tracks.findIndex((t) => t.id === targetTrackId);
		setDraggedTrackId(null);
		if (fromIdx === -1 || toIdx === -1) return;

		const next = [...tracks];
		const targetTrack = tracks[toIdx];
		const [moved] = next.splice(fromIdx, 1);
		// При переносе трека на другой диск приводим его к disc_no целевой позиции
		next.splice(toIdx, 0, {
			...moved,
			disc_no: targetTrack.disc_no,
		});

		onError?.(null);
		try {
			await onReorderTracks(next);
		} catch (err) {
			onError?.(err?.message || "Не удалось обновить порядок треков.");
		}
	};

	return (
		<div className="admin-page">
			<form className="admin-card admin-page" onSubmit={handleAddTrack}>
				<h2 className="admin-card-title">Add Track (Draft)</h2>
				{isPublished && (
					<p className="admin-text-muted">
						Снимите альбом с публикации (Unpublish), чтобы добавлять новые треки-черновики.
					</p>
				)}
				<div className="admin-form-grid">
					<div className="admin-field">
						<label>Track Title *</label>
						<input
							className="admin-input"
							value={newTrackTitle}
							onChange={(e) => setNewTrackTitle(e.target.value)}
							placeholder="New track title"
							disabled={isPublished}
							required
						/>
					</div>
					<div className="admin-field">
						<label>Main Artist *</label>
						<select
							className="admin-select"
							value={effectiveTrackArtistId}
							onChange={(e) => setSelectedTrackArtistId(e.target.value)}
							disabled={isPublished}
						>
							{allArtists.map((a) => (
								<option key={a.id} value={a.id}>
									{a.name}
								</option>
							))}
						</select>
					</div>
					<div className="admin-field">
						<label>Disc №</label>
						<input
							type="number"
							min={1}
							className="admin-input"
							value={newTrackDisc}
							onChange={(e) => setNewTrackDisc(e.target.value)}
							disabled={isPublished}
						/>
					</div>
				</div>

				<div className="admin-toolbar">
					<label className="admin-checkbox-label">
						<input
							type="checkbox"
							checked={newTrackExplicit}
							onChange={(e) => setNewTrackExplicit(e.target.checked)}
							disabled={isPublished}
						/>
						<span>Explicit (E)</span>
					</label>

					<button
						type="submit"
						className="admin-btn admin-btn-primary"
						disabled={isAddingTrack || isPublished}
					>
						{isAddingTrack ? "Adding..." : "+ Add Track"}
					</button>
				</div>
			</form>

			<section className="admin-card">
				<h2 className="admin-card-title">
					Tracklist ({tracks.length}) — drag rows to reorder
				</h2>

				<div className="admin-track-list">
					{tracks.map((track, idx) => (
						<div
							key={track.id}
							draggable
							onDragStart={() => setDraggedTrackId(track.id)}
							onDragOver={(e) => {
								e.preventDefault();
								setDragOverTrackId(track.id);
							}}
							onDragLeave={() => setDragOverTrackId(null)}
							onDragEnd={() => {
								setDraggedTrackId(null);
								setDragOverTrackId(null);
							}}
							onDrop={() => handleDropOnTrack(track.id)}
							className={`admin-track-item ${dragOverTrackId === track.id ? "is-drag-over" : ""}`}
						>
							<div className="admin-track-top">
								<div className="admin-track-ident">
									<span className="admin-drag-handle" title="Drag to reorder">
										⋮⋮
									</span>
									<span className="admin-track-pos">
										D{track.disc_no} • #{track.track_no || idx + 1}
									</span>
									<strong>{track.title}</strong>
									{track.explicit && <span className="admin-file-chip">E</span>}
									{track.duration_ms > 0 && (
										<span className="admin-track-pos">
											{formatDuration(track.duration_ms)}
										</span>
									)}
								</div>

								<div className="admin-row-actions">
									<button
										type="button"
										className="admin-btn admin-btn-ghost admin-btn-sm"
										onClick={() => handleToggleExplicit(track)}
									>
										{track.explicit ? "Unset E" : "Mark E"}
									</button>

									<button
										type="button"
										className="admin-btn admin-btn-ghost admin-btn-sm"
										onClick={() => onOpenLyrics(track)}
									>
										Lyrics ({track.lyrics_languages?.length || 0})
									</button>

									<ConfirmActionButton
										isConfirming={confirmDeleteId === track.id}
										disabled={isDeleteBlocked}
										title={
											isDeleteBlocked
												? "Нельзя удалить последний трек опубликованного альбома"
												: undefined
										}
										onRequestConfirm={() => setConfirmDeleteId(track.id)}
										onConfirm={() => handleConfirmRemove(track.id)}
										onCancel={() => setConfirmDeleteId(null)}
									/>
								</div>
							</div>

							<AudioUploader
								track={track}
								isAlbumPublished={isPublished}
								isUploading={Boolean(uploadingTrackIds[track.id])}
								onUpload={onUploadTrackAudio}
								onReprocess={onReprocessTrack}
							/>
							{!IS_MOCK_ADMIN_MODE && isPublished && !isScheduled && track.status === "ready" && (
								<audio
									className="admin-track-preview"
									aria-label={`Прослушать ${track.title}`}
									controls
									preload="none"
									src={`${API_ORIGIN}/api/v1/tracks/${track.id}/stream`}
									onPlay={() => playerActions?.pausePlayback?.()}
								/>
							)}
						</div>
					))}

					{tracks.length === 0 && (
						<p className="admin-text-muted">
							No tracks yet. Add the first draft above.
						</p>
					)}
				</div>
			</section>
		</div>
	);
}

export default AlbumTracklistCard;
