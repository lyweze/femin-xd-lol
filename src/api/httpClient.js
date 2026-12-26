// ============================================================================
// Общий HTTP-транспорт для `/api/v1/*` и `/admin/v1/*`
// Поддерживает HttpOnly cookie-сессии (`credentials: "include"`),
// бинарные загрузки по сигнатуре файла и раздельную обработку 401 vs 403.
// ============================================================================
import { API_ORIGIN } from "./apiConfig.js";

export const AUTH_SESSION_EXPIRED_EVENT = "femin:session-expired";
export const ADMIN_FORBIDDEN_EVENT = "femin:admin-forbidden";

const FALLBACK_MIME_BY_EXT = {
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	png: "image/png",
	webp: "image/webp",
	flac: "audio/flac",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	m4a: "audio/mp4",
};

/**
 * Определяет реальный Content-Type бинарного файла по магическим байтам заголовка,
 * чтобы браузерные расширения не ломали проверку сигнатур на бэкенде (415).
 */
export async function resolveBinaryContentType(file) {
	if (typeof file?.slice === "function") {
		const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
		const sig = String.fromCharCode(...header);
		if (sig.startsWith("RIFF") && sig.slice(8, 12) === "WEBP") return "image/webp";
		if (sig.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
		if (sig.startsWith("\xff\xd8\xff")) return "image/jpeg";
		if (sig.startsWith("fLaC")) return "audio/flac";
		if (sig.startsWith("RIFF") && sig.slice(8, 12) === "WAVE") return "audio/wav";
		if (sig.slice(4, 8) === "ftyp") return "audio/mp4";
		if (
			sig.startsWith("ID3") ||
			(header.length >= 2 && header[0] === 0xff && (header[1] & 0xe0) === 0xe0)
		) {
			return "audio/mpeg";
		}
	}

	if (file?.type && file.type !== "application/octet-stream") return file.type;
	const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
	return FALLBACK_MIME_BY_EXT[ext] || "application/octet-stream";
}

/**
 * Типизированная ошибка API с HTTP-статусом и машинным кодом (`UNAUTHORIZED`, `FORBIDDEN`, `CONFLICT`, ...).
 */
export class ApiError extends Error {
	constructor(status, code, message) {
		super(message || code || `HTTP ${status}`);
		this.name = "ApiError";
		this.status = status;
		this.code = code;
	}
}

function isBinaryPayload(body) {
	return (
		(typeof Blob !== "undefined" && body instanceof Blob) ||
		(typeof File !== "undefined" && body instanceof File)
	);
}

function dispatchBrowserEvent(eventName, detail) {
	if (typeof window === "undefined") return;
	window.dispatchEvent(new CustomEvent(eventName, { detail }));
}

/**
 * Создаёт HTTP-клиент с поддержкой cookie-сессии и перехватчиков 401/403.
 */
export function createHttpClient({
	apiOrigin = API_ORIGIN,
	fetchImpl = (...args) => globalThis.fetch(...args),
	onSessionExpired = (detail) => dispatchBrowserEvent(AUTH_SESSION_EXPIRED_EVENT, detail),
	onAdminForbidden = (detail) => dispatchBrowserEvent(ADMIN_FORBIDDEN_EVENT, detail),
} = {}) {
	return async function request(
		prefix,
		path,
		{
			method = "GET",
			body,
			headers = {},
			signal,
			keepalive = false,
			suppressAuthEvent = false,
			isAdminScope = false,
		} = {},
	) {
		const isBinary = isBinaryPayload(body);
		const requestHeaders = { ...headers };

		if (isBinary) {
			requestHeaders["Content-Type"] = await resolveBinaryContentType(body);
		} else if (body !== undefined && !requestHeaders["Content-Type"]) {
			requestHeaders["Content-Type"] = "application/json";
		}

		const url = `${apiOrigin}${prefix}${path}`;
		const response = await fetchImpl(url, {
			signal,
			method,
			credentials: "include",
			keepalive,
			headers: requestHeaders,
			body: isBinary
				? body
				: body !== undefined
					? JSON.stringify(body)
					: undefined,
		});

		if (response.status === 204) {
			return null;
		}

		if (!response.ok) {
			const data = await response.json().catch(() => ({}));
			const code = data?.code;
			const message = data?.message;

			if (!suppressAuthEvent) {
				if (response.status === 401) {
					onSessionExpired?.({ status: 401, code, path });
				} else if (isAdminScope && response.status === 403) {
					onAdminForbidden?.({ status: 403, code, path });
				}
			}

			throw new ApiError(response.status, code, message);
		}

		try {
			return await response.json();
		} catch {
			throw new ApiError(
				response.status,
				"INVALID_RESPONSE",
				"Сервер вернул некорректный JSON-ответ.",
			);
		}
	};
}

export const httpRequest = createHttpClient();
