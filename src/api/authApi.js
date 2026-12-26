// ============================================================================
// Клиент единой аутентификации (`/api/v1/auth/*` и `/api/v1/me`)
// ============================================================================
import { httpRequest } from "./httpClient.js";

const PUBLIC_PREFIX = "/api/v1";

/**
 * Создаёт клиент авторизации поверх переданного HTTP-транспорта.
 */
export function createAuthApi(request = httpRequest) {
	return {
		me: (signal) =>
			request(PUBLIC_PREFIX, "/me", {
				signal,
				suppressAuthEvent: true,
			}),

		login: (body) =>
			request(PUBLIC_PREFIX, "/auth/login", {
				method: "POST",
				body,
				suppressAuthEvent: true,
			}),

		register: (body) =>
			request(PUBLIC_PREFIX, "/auth/register", {
				method: "POST",
				body,
				suppressAuthEvent: true,
			}),

		logout: () =>
			request(PUBLIC_PREFIX, "/auth/logout", {
				method: "POST",
				suppressAuthEvent: true,
			}),

		logoutAll: () =>
			request(PUBLIC_PREFIX, "/auth/logout-all", {
				method: "POST",
				suppressAuthEvent: true,
			}),
	};
}

export const authApi = createAuthApi();
