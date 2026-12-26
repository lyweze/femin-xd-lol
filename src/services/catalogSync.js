// ============================================================================
// Шина синхронизации каталога между Admin Studio и пользовательским плеером
// Работает как внутри одной SPA-вкладки, так и между разными вкладками (BroadcastChannel).
// ============================================================================

const CHANNEL_NAME = "femin-catalog-sync";
const localTarget = new EventTarget();

let broadcastChannel = null;
let broadcastSubscribed = false;

function getBroadcastChannel() {
	if (typeof BroadcastChannel === "undefined") return null;
	if (!broadcastChannel) {
		try {
			broadcastChannel = new BroadcastChannel(CHANNEL_NAME);
			broadcastChannel.unref?.();
		} catch {
			return null;
		}
	}
	return broadcastChannel;
}

function ensureBroadcastListener() {
	if (broadcastSubscribed) return;
	const channel = getBroadcastChannel();
	if (!channel) return;
	broadcastSubscribed = true;
	channel.addEventListener("message", (event) => {
		if (!event?.data || typeof event.data !== "object") return;
		localTarget.dispatchEvent(new CustomEvent("catalog:changed", { detail: event.data }));
	});
}

/**
 * Уведомляет плеер об изменении каталога, публикации, снятии релиза или обновлении текстов в админке.
 */
export function emitCatalogChanged({ scope = "catalog", id = null, action = "update" } = {}) {
	const detail = {
		scope,
		id,
		action,
		timestamp: Date.now(),
	};
	localTarget.dispatchEvent(new CustomEvent("catalog:changed", { detail }));
	const channel = getBroadcastChannel();
	if (channel) {
		try {
			channel.postMessage(detail);
		} catch {
			// Игнорируем сбой кросс-вкладочного канала (например, при закрытии окна)
		}
	}
}

/**
 * Подписывается на события инвалидации каталога из админки.
 */
export function subscribeCatalogChanges(listener) {
	ensureBroadcastListener();
	const handler = (event) => {
		listener(event.detail || {});
	};
	localTarget.addEventListener("catalog:changed", handler);
	return () => {
		localTarget.removeEventListener("catalog:changed", handler);
	};
}
