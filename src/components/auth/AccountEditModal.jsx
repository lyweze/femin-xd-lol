// ============================================================================
// Модальное окно профиля (`AccountEditModal`)
// В Demo-режиме позволяет менять локальное имя пользователя;
// В Live-режиме показывает реальные данные учётной записи и управление сессиями.
// ============================================================================
import { useState } from "react";
import { useAuth } from "../../context/authContext.js";
import { getAccountSummary } from "../../utils/format.js";
import ModalDialog from "../shared/modal-dialog/ModalDialog.jsx";
import "./AccountEditModal.css";

function LocalAccountForm({ user, isAdmin, onSave, onClose }) {
	const [draftName, setDraftName] = useState(user?.username ?? "User");
	const cleanDraft = draftName.trim();
	const previewSummary = getAccountSummary(
		{ ...user, username: cleanDraft || "User" },
		isAdmin,
	);

	const handleSubmit = (event) => {
		event.preventDefault();
		if (!cleanDraft) return;
		onSave(cleanDraft);
		onClose();
	};

	return (
		<ModalDialog
			isOpen
			title="Account Profile"
			ariaLabel="Edit account name"
			maxWidth={420}
			onClose={onClose}
			onSubmit={handleSubmit}
			submitLabel="Save"
			submitDisabled={!cleanDraft}
		>
			<div className="acc-modal-preview">
				<div className="acc-modal-avatar" aria-hidden="true">
					<span>{previewSummary.initialLetter}</span>
				</div>
				<div className="acc-modal-meta">
					<span className="acc-modal-name-preview">{cleanDraft || "User"}</span>
					<span className="acc-modal-role">{previewSummary.subtitle}</span>
				</div>
			</div>

			<label className="acc-modal-field">
				<span>Account name *</span>
				<input
					type="text"
					className="acc-modal-input"
					placeholder="User"
					maxLength={40}
					value={draftName}
					onChange={(e) => setDraftName(e.target.value)}
					required
				/>
			</label>

			{cleanDraft !== "User" && (
				<div className="acc-modal-reset-row">
					<button
						type="button"
						className="acc-modal-text-btn"
						onClick={() => setDraftName("User")}
					>
						Reset to &laquo;User&raquo;
					</button>
				</div>
			)}
		</ModalDialog>
	);
}

function LiveAccountDialog({ user, isAdmin, onLogout, onLogoutAll, onClose }) {
	const [pendingAction, setPendingAction] = useState(null); // "one" | "all" | null
	const [error, setError] = useState("");
	const summary = getAccountSummary(user, isAdmin);

	const runLogout = async (allDevices) => {
		setPendingAction(allDevices ? "all" : "one");
		setError("");
		try {
			await (allDevices ? onLogoutAll() : onLogout());
			onClose();
		} catch {
			setError("Не удалось завершить сеанс. Проверьте подключение к серверу.");
		} finally {
			setPendingAction(null);
		}
	};

	return (
		<ModalDialog
			isOpen
			title="Account & Session"
			ariaLabel="Account and active session"
			maxWidth={420}
			onClose={onClose}
			cancelLabel="Close"
		>
			<div className="acc-modal-preview">
				<div className="acc-modal-avatar" aria-hidden="true">
					<span>{summary.initialLetter}</span>
				</div>
				<div className="acc-modal-meta">
					<span className="acc-modal-name-preview">{user?.username || "User"}</span>
					<span className="acc-modal-role">{summary.subtitle}</span>
				</div>
			</div>

			<div className="acc-modal-details">
				<div className="acc-modal-detail-row">
					<span>EMAIL</span>
					<strong>{user?.email}</strong>
				</div>
				<div className="acc-modal-detail-row">
					<span>ROLE</span>
					<strong>{(user?.role || "user").toUpperCase()}</strong>
				</div>
			</div>

			{error && (
				<p className="acc-modal-error" role="alert">
					{error}
				</p>
			)}

			<div className="acc-modal-session-actions">
				<button
					type="button"
					className="acc-modal-session-btn"
					disabled={Boolean(pendingAction)}
					onClick={() => void runLogout(false)}
				>
					{pendingAction === "one" ? "Signing out…" : "Sign out"}
				</button>
				<button
					type="button"
					className="acc-modal-session-btn is-danger"
					disabled={Boolean(pendingAction)}
					onClick={() => void runLogout(true)}
				>
					{pendingAction === "all" ? "Signing out…" : "Sign out all devices"}
				</button>
			</div>
		</ModalDialog>
	);
}

function AccountEditModal() {
	const {
		user,
		isLiveMode,
		isAdmin,
		isAccountModalOpen,
		updateUsername,
		logout,
		logoutAll,
		closeAccountModal,
	} = useAuth();

	if (!isAccountModalOpen || !user) return null;

	if (isLiveMode) {
		return (
			<LiveAccountDialog
				key={user.id}
				user={user}
				isAdmin={isAdmin}
				onLogout={logout}
				onLogoutAll={logoutAll}
				onClose={closeAccountModal}
			/>
		);
	}

	return (
		<LocalAccountForm
			key={user.username || "User"}
			user={user}
			isAdmin={isAdmin}
			onSave={updateUsername}
			onClose={closeAccountModal}
		/>
	);
}

export default AccountEditModal;
