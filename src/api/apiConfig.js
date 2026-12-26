// ============================================================================
// Конфигурация режима работы API (Live Go API / Demo Mock Mode)
// ============================================================================

export const API_ORIGIN = import.meta.env?.VITE_API_ORIGIN ?? "";

const rawMockFlag =
	import.meta.env?.VITE_USE_MOCK_API ??
	import.meta.env?.VITE_USE_MOCK_ADMIN ??
	(import.meta.env?.DEV ? "false" : "true");

/** Флаг активности встроенных моков вместо реального Go HTTP API */
export const IS_MOCK_API_MODE = rawMockFlag === "true";

/** Псевдоним для совместимости с Admin Studio */
export const IS_MOCK_ADMIN_MODE = IS_MOCK_API_MODE;

/** Строит query-строку из объекта фильтров, отбрасывая пустые значения */
export function buildQuery(params = {}) {
	const search = new URLSearchParams();
	Object.entries(params).forEach(([key, value]) => {
		if (value !== undefined && value !== null && value !== "") {
			search.set(key, String(value));
		}
	});
	const qs = search.toString();
	return qs ? `?${qs}` : "";
}

/** Присоединяет `apiOrigin` к относительному пути API (например, `/api/v1/images/...`) */
export function resolveApiUrl(path, origin = API_ORIGIN) {
	if (!path) return null;
	if (/^(?:https?:|data:|blob:)/i.test(path)) return path;
	if (!origin) return path;
	const cleanOrigin = origin.replace(/\/+$/, "");
	const cleanPath = path.startsWith("/") ? path : `/${path}`;
	return `${cleanOrigin}${cleanPath}`;
}
