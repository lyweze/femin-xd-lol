import { useCallback, useRef, useState } from "react";

const DEFAULT_THRESHOLD_PX = 84;
const FLICK_MIN_DISTANCE_PX = 38;
const FLICK_VELOCITY_PX_PER_MS = 0.55;

/**
 * Хук жеста закрытия свайпом вниз (Swipe-to-Dismiss) для мобильных модалок и шторок.
 *
 * Возвращает текущее вертикальное смещение `dragOffsetY` и набор тач-обработчиков `touchHandlers`.
 * При превышении `thresholdPx` или быстром свайпе вниз (flick) вызывает `onDismiss(finalOffsetY)`.
 *
 * @param {Object} options
 * @param {boolean} [options.enabled=true] - Включает обработку касаний
 * @param {number} [options.thresholdPx=84] - Порог свайпа вниз для закрытия (в px)
 * @param {(finalOffsetY: number) => void} options.onDismiss - Коллбэк закрытия
 * @param {(target: EventTarget | null) => boolean} [options.shouldIgnoreTarget] - Фильтр зон, где свайп игнорируется
 */
export function useSwipeToDismiss({
	enabled = true,
	thresholdPx = DEFAULT_THRESHOLD_PX,
	onDismiss,
	shouldIgnoreTarget,
}) {
	const startYRef = useRef(null);
	const startXRef = useRef(null);
	const startTimeRef = useRef(0);
	const axisLockedRef = useRef(null); // "y" | "x" | null
	const dragOffsetYRef = useRef(0);
	const [dragOffsetY, setDragOffsetY] = useState(0);

	const resetGesture = useCallback(() => {
		startYRef.current = null;
		startXRef.current = null;
		startTimeRef.current = 0;
		axisLockedRef.current = null;
		dragOffsetYRef.current = 0;
		setDragOffsetY(0);
	}, []);

	const onTouchStart = useCallback(
		(e) => {
			if (!enabled) return;
			if (shouldIgnoreTarget?.(e.target)) {
				startYRef.current = null;
				startXRef.current = null;
				startTimeRef.current = 0;
				axisLockedRef.current = null;
				return;
			}
			const touch = e.touches[0];
			startYRef.current = touch?.clientY ?? null;
			startXRef.current = touch?.clientX ?? null;
			startTimeRef.current = performance.now();
			axisLockedRef.current = null;
			dragOffsetYRef.current = 0;
		},
		[enabled, shouldIgnoreTarget],
	);

	const onTouchMove = useCallback((e) => {
		if (startYRef.current === null) return;
		const touch = e.touches[0];
		if (!touch) return;

		const deltaY = touch.clientY - startYRef.current;
		const deltaX = touch.clientX - (startXRef.current ?? touch.clientX);

		if (axisLockedRef.current === null && (Math.abs(deltaX) > 6 || Math.abs(deltaY) > 6)) {
			axisLockedRef.current = Math.abs(deltaX) > Math.abs(deltaY) ? "x" : "y";
		}
		if (axisLockedRef.current === "x") return;

		const clampedY = Math.max(0, deltaY);
		dragOffsetYRef.current = clampedY;
		setDragOffsetY(clampedY);
	}, []);

	const onTouchEnd = useCallback(() => {
		if (startYRef.current === null) return;
		const finalOffsetY = dragOffsetYRef.current;
		const elapsedMs = Math.max(1, performance.now() - startTimeRef.current);
		const velocity = finalOffsetY / elapsedMs;
		const isQuickFlick =
			finalOffsetY >= FLICK_MIN_DISTANCE_PX && velocity >= FLICK_VELOCITY_PX_PER_MS;
		const shouldClose = finalOffsetY > thresholdPx || isQuickFlick;

		resetGesture();
		if (shouldClose) {
			onDismiss?.(finalOffsetY);
		}
	}, [thresholdPx, onDismiss, resetGesture]);

	return {
		dragOffsetY,
		isSwiping: dragOffsetY > 0,
		touchHandlers: {
			onTouchStart,
			onTouchMove,
			onTouchEnd,
			onTouchCancel: resetGesture,
		},
	};
}
