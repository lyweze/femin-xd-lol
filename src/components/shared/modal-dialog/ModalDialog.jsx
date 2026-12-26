// ============================================================================
// Переиспользуемая оболочка модального окна (`ModalDialog`)
// Десктоп: центрированный диалог; мобильные (<= 640px): выдвижная шторка снизу.
// Порталится в `document.body`, обрабатывает Escape, клик по фону и подтверждение удаления.
// ============================================================================
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEscapeKey } from "../../../hooks/useEscapeKey.js";
import { CloseIcon } from "../icons/Icons.jsx";
import "./ModalDialog.css";

const FOCUSABLE_SELECTOR =
	'a[href], button:not(:disabled), input:not(:disabled):not([type="hidden"]), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

function ModalDialogInner({
	title,
	ariaLabel,
	maxWidth = 560,
	onClose,
	onSubmit,
	submitLabel = "Save",
	submitDisabled = false,
	cancelLabel = "Cancel",
	onDelete,
	deleteLabel = "Delete",
	children,
}) {
	const [confirmDelete, setConfirmDelete] = useState(false);
	const [isDeleting, setIsDeleting] = useState(false);
	const [deleteError, setDeleteError] = useState(null);
	const modalRef = useRef(null);
	const mouseDownOnBackdropRef = useRef(false);

	useEscapeKey(true, onClose);

	// Сохраняем фокус, переносим его внутрь диалога и удерживаем Tab в пределах окна
	useEffect(() => {
		const prevFocused = document.activeElement;
		const modalEl = modalRef.current;
		const firstFocusable = modalEl?.querySelector(FOCUSABLE_SELECTOR);
		if (firstFocusable instanceof HTMLElement) {
			firstFocusable.focus();
		} else {
			modalEl?.focus?.();
		}

		const handleTrapKey = (event) => {
			if (event.key !== "Tab" || !modalEl) return;
			const nodes = Array.from(modalEl.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
				(el) => el instanceof HTMLElement && el.offsetParent !== null,
			);
			if (nodes.length === 0) return;
			const first = nodes[0];
			const last = nodes[nodes.length - 1];
			if (event.shiftKey && document.activeElement === first) {
				event.preventDefault();
				last.focus();
			} else if (!event.shiftKey && document.activeElement === last) {
				event.preventDefault();
				first.focus();
			}
		};

		document.addEventListener("keydown", handleTrapKey);
		return () => {
			document.removeEventListener("keydown", handleTrapKey);
			if (prevFocused instanceof HTMLElement && document.contains(prevFocused)) {
				prevFocused.focus();
			}
		};
	}, []);

	const ContainerTag = onSubmit ? "form" : "div";

	return (
		<div
			className="ob-modal-backdrop"
			role="dialog"
			aria-modal="true"
			aria-label={ariaLabel || title}
			onMouseDown={(e) => {
				mouseDownOnBackdropRef.current = e.target === e.currentTarget;
			}}
			onClick={(e) => {
				if (e.target === e.currentTarget && mouseDownOnBackdropRef.current) {
					onClose?.();
				}
				mouseDownOnBackdropRef.current = false;
			}}
		>
			<ContainerTag
				ref={modalRef}
				tabIndex={-1}
				className="ob-modal"
				style={{ "--ob-modal-max-width": `${maxWidth}px` }}
				onClick={(e) => e.stopPropagation()}
				onSubmit={onSubmit}
			>
				<header className="ob-modal-head">
					<h2 className="ob-modal-title">{title}</h2>
					<button
						type="button"
						className="ob-modal-close"
						onClick={onClose}
						aria-label="Close modal"
					>
						<CloseIcon size={16} />
					</button>
				</header>

				<div className="ob-modal-body">
					{children}
					{deleteError && (
						<p className="ob-modal-delete-error" role="alert">
							{deleteError}
						</p>
					)}
				</div>

				<footer className="ob-modal-foot">
					<div className="ob-modal-foot-left">
						{onDelete &&
							(confirmDelete ? (
								<div className="ob-modal-confirm-delete">
									<button
										type="button"
										className="ob-modal-btn is-danger"
										disabled={isDeleting}
										onClick={async () => {
											if (isDeleting) return;
											setDeleteError(null);
											setIsDeleting(true);
											try {
												await onDelete();
												onClose();
											} catch (err) {
												setDeleteError(err?.message || "Failed to delete.");
											} finally {
												setIsDeleting(false);
											}
										}}
									>
										{isDeleting ? "Deleting..." : "Confirm Delete"}
									</button>
									<button
										type="button"
										className="ob-modal-btn is-ghost"
										disabled={isDeleting}
										onClick={() => {
											setDeleteError(null);
											setConfirmDelete(false);
										}}
									>
										Keep
									</button>
								</div>
							) : (
								<button
									type="button"
									className="ob-modal-btn is-danger"
									onClick={() => setConfirmDelete(true)}
								>
									{deleteLabel}
								</button>
							))}
					</div>

					<div className="ob-modal-foot-right">
						<button type="button" className="ob-modal-btn is-ghost" onClick={onClose}>
							{cancelLabel}
						</button>
						{onSubmit && (
							<button
								type="submit"
								className="ob-modal-btn is-primary"
								disabled={submitDisabled}
							>
								{submitLabel}
							</button>
						)}
					</div>
				</footer>
			</ContainerTag>
		</div>
	);
}

/**
 * Портальная обёртка, пересоздающая форму по `dialogKey` при каждом открытии.
 */
function ModalDialog({ isOpen, dialogKey, ...props }) {
	if (!isOpen || typeof document === "undefined") return null;

	return createPortal(<ModalDialogInner key={dialogKey} {...props} />, document.body);
}

export default ModalDialog;
