// ============================================================================
// Хук закрытия диалогов и шторок по клавише Escape (`useEscapeKey`)
// ============================================================================
import { useEffect, useRef } from "react";

// Стек активных обработчиков: Escape закрывает только самый верхний (последний открытый) слой
const escapeStack = [];

function handleGlobalKeyDown(event) {
	if (event.key !== "Escape" || event.defaultPrevented || escapeStack.length === 0) return;
	// Помечаем событие, чтобы глобальный хоткей плеера (закрытие fullscreen) не сработал следом
	event.preventDefault();
	escapeStack[escapeStack.length - 1].current?.();
}

/**
 * Вызывает `onEscape` при нажатии `Escape`, пока флаг `enabled` равен `true`.
 * При нескольких открытых слоях (меню поверх полноэкранного плеера, диалог поверх шторки)
 * закрывается только верхний.
 */
export function useEscapeKey(enabled, onEscape) {
	const handlerRef = useRef(onEscape);

	useEffect(() => {
		handlerRef.current = onEscape;
	});

	useEffect(() => {
		if (!enabled) return undefined;
		if (escapeStack.length === 0) {
			// Capture-фаза: срабатываем раньше обычных слушателей `keydown` на window
			window.addEventListener("keydown", handleGlobalKeyDown, true);
		}
		escapeStack.push(handlerRef);

		return () => {
			const idx = escapeStack.lastIndexOf(handlerRef);
			if (idx !== -1) escapeStack.splice(idx, 1);
			if (escapeStack.length === 0) {
				window.removeEventListener("keydown", handleGlobalKeyDown, true);
			}
		};
	}, [enabled]);
}
