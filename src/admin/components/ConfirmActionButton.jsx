// ============================================================================
// Переиспользуемая кнопка опасного действия с двухшаговым подтверждением (`Delete -> Confirm / Cancel`)
// ============================================================================

/**
 * Показывает кнопку удаления либо пару кнопок подтверждения, когда `isConfirming === true`.
 */
function ConfirmActionButton({
	isConfirming,
	onRequestConfirm,
	onConfirm,
	onCancel,
	disabled = false,
	title,
	label = "Delete",
	confirmLabel = "Confirm",
}) {
	if (isConfirming) {
		return (
			<>
				<button
					type="button"
					className="admin-btn admin-btn-danger admin-btn-sm"
					disabled={disabled}
					onClick={onConfirm}
				>
					{confirmLabel}
				</button>
				<button
					type="button"
					className="admin-btn admin-btn-ghost admin-btn-sm"
					onClick={onCancel}
				>
					Cancel
				</button>
			</>
		);
	}

	return (
		<button
			type="button"
			className="admin-btn admin-btn-danger admin-btn-sm"
			disabled={disabled}
			title={title}
			onClick={onRequestConfirm}
		>
			{label}
		</button>
	);
}

export default ConfirmActionButton;
