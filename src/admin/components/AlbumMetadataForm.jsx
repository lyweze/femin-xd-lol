// ============================================================================
// Форма редактирования метаданных альбома в студии (`AlbumMetadataForm`)
// ============================================================================
import { useState } from "react";
import { IS_MOCK_ADMIN_MODE } from "../../api/adminApi.js";
import { ALBUM_TYPES } from "../utils/albumHelpers.js";

function AlbumMetadataForm({ album, allArtists, onSave, onError }) {
	const [title, setTitle] = useState(album.title || "");
	const [type, setType] = useState(album.type || "album");
	const [releaseDate, setReleaseDate] = useState(album.release_date || "");
	const [artistIds, setArtistIds] = useState(
		() => album.artists?.map((a) => a.id) ?? [],
	);
	const [isSaving, setIsSaving] = useState(false);
	const hasExistingReleaseDate = Boolean(album.release_date);

	// Сохраняем минимум одного выбранного артиста (требование OpenAPI для альбома)
	const toggleAlbumArtist = (id) => {
		setArtistIds((prev) =>
			prev.includes(id)
				? prev.length > 1
					? prev.filter((x) => x !== id)
					: prev
				: [...prev, id],
		);
	};

	const handleSubmit = async (e) => {
		e.preventDefault();
		const trimmedDate = releaseDate.trim();
		if (!IS_MOCK_ADMIN_MODE && hasExistingReleaseDate && !trimmedDate) {
			onError?.("Сервер не поддерживает очистку уже заданной даты релиза (PATCH сохранит старую дату). Укажите дату.");
			return;
		}
		setIsSaving(true);
		onError?.(null);
		try {
			await onSave({
				title: title.trim(),
				type,
				release_date: trimmedDate || undefined,
				artist_ids: artistIds,
			});
		} catch (err) {
			onError?.(err?.message || "Не удалось обновить альбом.");
		} finally {
			setIsSaving(false);
		}
	};

	return (
		<form className="admin-card admin-page" onSubmit={handleSubmit}>
			<h2 className="admin-card-title">Metadata</h2>
			<div className="admin-field">
				<label>Title</label>
				<input
					className="admin-input"
					value={title}
					onChange={(e) => setTitle(e.target.value)}
					required
				/>
			</div>
			<div className="admin-field">
				<label>Type</label>
				<select
					className="admin-select"
					value={type}
					onChange={(e) => setType(e.target.value)}
				>
					{ALBUM_TYPES.map((option) => (
						<option key={option.value} value={option.value}>
							{option.label}
						</option>
					))}
				</select>
			</div>
			<div className="admin-field">
				<label>Release Date</label>
				<input
					type="date"
					className="admin-input"
					value={releaseDate}
					onChange={(e) => setReleaseDate(e.target.value)}
				/>
				{!IS_MOCK_ADMIN_MODE && hasExistingReleaseDate && (
					<span className="admin-text-muted">
						Заданную дату можно изменить на другую (полная очистка через PATCH не поддерживается сервером).
					</span>
				)}
			</div>
			<div className="admin-field">
				<label>Artists</label>
				<div className="admin-chip-group">
					{allArtists.map((a) => (
						<button
							key={a.id}
							type="button"
							className={`admin-artist-pill ${artistIds.includes(a.id) ? "is-selected" : ""}`}
							onClick={() => toggleAlbumArtist(a.id)}
						>
							{a.name}
						</button>
					))}
				</div>
			</div>
			<button
				type="submit"
				className="admin-btn admin-btn-ghost"
				disabled={isSaving}
			>
				{isSaving ? "Saving..." : "Save Metadata"}
			</button>
		</form>
	);
}

export default AlbumMetadataForm;
