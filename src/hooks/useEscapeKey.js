// ============================================================================
// Хук закрытия диалогов и шторок по клавише Escape (`useEscapeKey`)
// ============================================================================
import { useEffect } from "react";

/**
 * Подписывается на `window.keydown` и вызывает `onEscape` при нажатии `Escape`,
 * пока флаг `enabled` равен `true`.
 */
export function useEscapeKey(enabled, onEscape) {
	useEffect(() => {
		if (!enabled) return undefined;
		const handleKeyDown = (event) => {
			if (event.key === "Escape" && !event.defaultPrevented) {
				event.preventDefault();
				onEscape?.();
			}
		};
		// Фаза capture гарантирует, что верхняя модалка/меню закроется раньше глобального обработчика фуллскрина
		window.addEventListener("keydown", handleKeyDown, true);
		return () => window.removeEventListener("keydown", handleKeyDown, true);
	}, [enabled, onEscape]);
}
