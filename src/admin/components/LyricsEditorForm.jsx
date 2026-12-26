// ============================================================================
// Форма редактирования текста песни (`LyricsEditorForm`)
// Поддерживает ручной построчный ввод таймкодов и быстрый импорт LRC-формата.
// ============================================================================
import { useState } from "react";
import { formatLyricsAsLrc, parseLrcDocument } from "../../utils/lrc.js";
import { buildInitialLyricsLines } from "../utils/albumHelpers.js";

function LyricsEditorForm({
	initialLang,
	currentLyrics,
	isSaving,
	onSave,
	onDelete,
	onValidationError,
}) {
	const [langInput, setLangInput] = useState(initialLang);
	const [synced, setSynced] = useState(Boolean(currentLyrics?.synced));
	const [offsetMs, setOffsetMs] = useState(currentLyrics?.offset_ms ?? 0);
	const [source, setSource] = useState(currentLyrics?.source || "manual");
	const [lines, setLines] = useState(() => buildInitialLyricsLines(currentLyrics));
	const [lrcDraft, setLrcDraft] = useState("");

	const updateLine = (idx, patch) => {
		setLines((prev) => prev.map((row, i) => (i === idx ? { ...row, ...patch } : row)));
	};

	const addLine = () => {
		const lastStart = Number(lines[lines.length - 1]?.start_ms || 0);
		setLines((prev) => [
			...prev,
			{
				start_ms: synced ? lastStart + 4000 : 0,
				end_ms: "",
				text: "",
				originalText: "",
				words: null,
			},
		]);
	};

	const removeLine = (idx) => {
		setLines((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev));
	};

	/** Раскладывает вставленный LRC/обычный текст по строкам редактора */
	const handleImportLrc = () => {
		const doc = parseLrcDocument(lrcDraft);
		if (doc.lines.length === 0) return;
		setSynced(doc.synced);
		setSource(doc.synced ? "lrc" : "manual");
		if (doc.offsetMs) {
			setOffsetMs(doc.offsetMs);
		}
		if (doc.language && !currentLyrics) {
			setLangInput(doc.language);
		}
		setLines(
			doc.lines.map((l) => ({
				start_ms: l.start_ms,
				end_ms: "",
				text: l.text,
				originalText: l.text,
				words: null,
			})),
		);
		setLrcDraft("");
	};

	const handleDownloadLrc = () => {
		const safeOffset = Number.isFinite(Number(offsetMs))
			? Math.trunc(Number(offsetMs))
			: 0;
		const content = formatLyricsAsLrc({
			language: langInput.trim().toLowerCase() || "ru",
			synced,
			offset_ms: safeOffset,
			lines: lines.filter((l) => String(l.text || "").trim().length > 0),
		});
		const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const link = document.createElement("a");
		link.href = url;
		link.download = "lyrics.lrc";
		link.click();
		// Откладываем освобождение URL, чтобы браузер успел инициировать загрузку
		window.setTimeout(() => URL.revokeObjectURL(url), 1000);
	};

	const handleSubmit = async (e) => {
		e.preventDefault();
		const lang = langInput.trim().toLowerCase();
		if (lang.length < 2 || lang.length > 8) {
			onValidationError("Код языка должен содержать 2..8 символов (например: ru, en).");
			return;
		}

		const parsedOffset = Number(offsetMs);
		if (!Number.isFinite(parsedOffset)) {
			onValidationError("Offset (ms) должен быть корректным числом.");
			return;
		}

		const cleanLines = [];
		for (let idx = 0; idx < lines.length; idx += 1) {
			const l = lines[idx];
			const text = String(l.text || "").trim();
			if (!text) continue;

			let startMs = 0;
			let endMs = null;
			if (synced) {
				const rawStart = l.start_ms === "" || l.start_ms === null ? 0 : Number(l.start_ms);
				if (!Number.isFinite(rawStart) || rawStart < 0) {
					onValidationError(`Некорректный start_ms в строке #${idx + 1}.`);
					return;
				}
				startMs = Math.trunc(rawStart);

				if (l.end_ms !== "" && l.end_ms !== null && l.end_ms !== undefined) {
					const rawEnd = Number(l.end_ms);
					if (!Number.isFinite(rawEnd) || rawEnd < 0) {
						onValidationError(`Некорректный end_ms в строке #${idx + 1}.`);
						return;
					}
					endMs = Math.trunc(rawEnd);
					if (endMs < startMs) {
						onValidationError(
							`В строке #${idx + 1} значение end_ms (${endMs}) меньше start_ms (${startMs}).`,
						);
						return;
					}
				}
			}

			const linePayload = { start_ms: startMs, end_ms: endMs, text };
			// Сохраняем пословные караоке-тайминги (`words`), если текст строки не менялся
			if (
				synced &&
				Array.isArray(l.words) &&
				l.words.length > 0 &&
				text === String(l.originalText ?? "").trim()
			) {
				linePayload.words = l.words;
			}

			cleanLines.push(linePayload);
		}

		if (cleanLines.length === 0) {
			onValidationError("Добавьте хотя бы одну непустую строку текста.");
			return;
		}

		onValidationError(null);
		await onSave(lang, {
			synced,
			offset_ms: Math.trunc(parsedOffset),
			source: source.trim() || "manual",
			lines: cleanLines,
		});
	};

	return (
		<form className="admin-page" onSubmit={handleSubmit}>
			<div className="admin-form-grid">
				<div className="admin-field">
					<label>Language code (2–8)</label>
					<input
						className="admin-input"
						value={langInput}
						onChange={(e) => setLangInput(e.target.value)}
						placeholder="ru / en"
						maxLength={8}
						required
					/>
				</div>
				<div className="admin-field">
					<label>Offset (ms)</label>
					<input
						type="number"
						className="admin-input"
						value={offsetMs}
						onChange={(e) => setOffsetMs(e.target.value)}
					/>
				</div>
				<div className="admin-field">
					<label>Source</label>
					<input
						className="admin-input"
						value={source}
						onChange={(e) => setSource(e.target.value)}
						placeholder="lrc / whisper / manual"
					/>
				</div>
			</div>

			<label className="admin-checkbox-label">
				<input
					type="checkbox"
					checked={synced}
					onChange={(e) => setSynced(e.target.checked)}
				/>
				<span>Synced lyrics (timecodes in ms)</span>
			</label>

			<div className="admin-field">
				<label>Quick paste LRC or plain text</label>
				<textarea
					className="admin-textarea"
					placeholder="[00:07.00] Tape reels turning slow in amber light"
					value={lrcDraft}
					onChange={(e) => setLrcDraft(e.target.value)}
				/>
				{lrcDraft.trim() && (
					<button
						type="button"
						className="admin-btn admin-btn-ghost admin-btn-sm"
						onClick={handleImportLrc}
					>
						Parse lines into editor
					</button>
				)}
			</div>

			<div className="admin-track-list">
				{lines.map((row, idx) => (
					<div key={idx} className="admin-lyrics-line-row">
						<input
							type="number"
							className="admin-input"
							min={0}
							disabled={!synced}
							value={synced ? row.start_ms : 0}
							onChange={(e) => updateLine(idx, { start_ms: e.target.value })}
							placeholder="start_ms"
							title="start_ms"
						/>
						<input
							type="number"
							className="admin-input"
							min={0}
							disabled={!synced}
							value={synced ? row.end_ms : ""}
							onChange={(e) => updateLine(idx, { end_ms: e.target.value })}
							placeholder="end_ms"
							title="end_ms (optional)"
						/>
						<input
							className="admin-input"
							value={row.text}
							onChange={(e) => updateLine(idx, { text: e.target.value })}
							placeholder={`Line ${idx + 1}`}
						/>
						<button
							type="button"
							className="admin-btn admin-btn-danger admin-btn-sm"
							onClick={() => removeLine(idx)}
							aria-label={`Remove line ${idx + 1}`}
						>
							×
						</button>
					</div>
				))}
			</div>

			<div className="admin-toolbar">
				<button
					type="button"
					className="admin-btn admin-btn-ghost admin-btn-sm"
					onClick={addLine}
				>
					+ Add Line
				</button>

				<button
					type="submit"
					className="admin-btn admin-btn-primary"
					disabled={isSaving}
				>
					{isSaving ? "Saving..." : `Save (${langInput.toUpperCase()})`}
				</button>

				<button
					type="button"
					className="admin-btn admin-btn-ghost admin-btn-sm"
					onClick={handleDownloadLrc}
					title="Скачать файл lyrics.lrc"
				>
					Download .lrc
				</button>

				{currentLyrics && (
					<button
						type="button"
						className="admin-btn admin-btn-danger"
						onClick={onDelete}
					>
						Delete {currentLyrics.language.toUpperCase()}
					</button>
				)}
			</div>
		</form>
	);
}

export default LyricsEditorForm;
