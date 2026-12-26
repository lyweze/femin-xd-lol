// ============================================================================
// Единый провайдер авторизации (`AuthProvider`)
// В Live-режиме синхронизирует cookie-сессию `femin_session` между плеером и админкой.
// В Demo-режиме (GitHub Pages / VITE_USE_MOCK_ADMIN=true) использует локальный профиль.
// ============================================================================
import { useState, useMemo, useCallback, useEffect } from "react";
import { IS_MOCK_API_MODE } from "../api/apiConfig.js";
import { authApi } from "../api/authApi.js";
import {
	ADMIN_FORBIDDEN_EVENT,
	AUTH_SESSION_EXPIRED_EVENT,
} from "../api/httpClient.js";
import { readStorageJson, writeStorageJson } from "../utils/storage.js";
import { AuthContext } from "./authContext.js";

export const ACCOUNT_STORAGE_KEY = "matte_obsidian_local_account";

const DEFAULT_USERNAME = "User";
const DEFAULT_EMAIL = "user@femin.fm";

const INITIAL_LOCAL_USER = {
	id: "u0000000-0000-0000-0000-000000000001",
	username: DEFAULT_USERNAME,
	email: DEFAULT_EMAIL,
	role: "admin",
	mode: "LOCAL",
};

function isValidStoredUser(value) {
	return (
		Boolean(value) &&
		typeof value === "object" &&
		typeof value.username === "string" &&
		value.username.trim().length > 0
	);
}

function readStoredUser() {
	const saved = readStorageJson(ACCOUNT_STORAGE_KEY, null, isValidStoredUser);
	if (!saved) return INITIAL_LOCAL_USER;
	return {
		...INITIAL_LOCAL_USER,
		...saved,
		username: saved.username.trim().slice(0, 40) || DEFAULT_USERNAME,
		role: "admin",
		mode: "LOCAL",
	};
}

function toLiveUser(user) {
	if (!user) return null;
	return { ...user, mode: "LIVE" };
}

/**
 * Оборачивает приложение единым состоянием пользователя, правами доступа
 * и методами входа, регистрации и выхода.
 */
async function fetchSessionState(signal) {
	try {
		const res = await authApi.me(signal);
		if (signal?.aborted) return null;
		return { user: toLiveUser(res?.user), error: null };
	} catch (err) {
		if (signal?.aborted) return null;
		if (err?.status === 401) {
			return { user: null, error: null };
		}
		return {
			user: null,
			error: "Сервер API недоступен. Проверьте запуск бэкенда и прокси.",
		};
	}
}

export function AuthProvider({ children }) {
	const [liveState, setLiveState] = useState(() => ({
		user: undefined, // undefined = проверка /me, null = не авторизован
		error: null,
	}));
	const [localUser, setLocalUser] = useState(readStoredUser);
	const [isAccountModalOpen, setIsAccountModalOpen] = useState(false);

	// В Demo-режиме сохраняем локальный профиль в localStorage
	useEffect(() => {
		if (!IS_MOCK_API_MODE) return;
		if (localUser) {
			writeStorageJson(ACCOUNT_STORAGE_KEY, localUser);
		} else {
			try {
				localStorage.removeItem(ACCOUNT_STORAGE_KEY);
			} catch {
				// Игнорируем ошибку доступа к localStorage
			}
		}
	}, [localUser]);

	// В Live-режиме проверяем cookie-сессию при старте и слушаем глобальные 401/403 события
	useEffect(() => {
		if (IS_MOCK_API_MODE) return undefined;
		const controller = new AbortController();

		void fetchSessionState(controller.signal).then((nextState) => {
			if (!controller.signal.aborted && nextState) {
				setLiveState(nextState);
			}
		});

		const handleExpired = () => {
			setLiveState({ user: null, error: null });
			setIsAccountModalOpen(false);
		};

		const handleAdminForbidden = () => {
			// При снятии роли админа (403) обновляем /me: сессия слушателя в плеере сохраняется
			void fetchSessionState(controller.signal).then((nextState) => {
				if (!controller.signal.aborted && nextState) {
					setLiveState(nextState);
				}
			});
		};

		window.addEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpired);
		window.addEventListener(ADMIN_FORBIDDEN_EVENT, handleAdminForbidden);
		return () => {
			controller.abort();
			window.removeEventListener(AUTH_SESSION_EXPIRED_EVENT, handleExpired);
			window.removeEventListener(ADMIN_FORBIDDEN_EVENT, handleAdminForbidden);
		};
	}, []);

	const refreshSession = useCallback(async () => {
		if (IS_MOCK_API_MODE) return localUser;
		setLiveState({ user: undefined, error: null });
		const nextState = await fetchSessionState();
		if (!nextState) return null;
		setLiveState(nextState);
		return nextState.user;
	}, [localUser]);

	const updateUsername = useCallback((rawName) => {
		if (!IS_MOCK_API_MODE) return null;
		const cleanName = String(rawName || "").trim().slice(0, 40) || DEFAULT_USERNAME;
		setLocalUser((prev) => ({
			...(prev || INITIAL_LOCAL_USER),
			username: cleanName,
			role: "admin",
			mode: "LOCAL",
		}));
		return cleanName;
	}, []);

	const openAccountModal = useCallback(() => {
		setIsAccountModalOpen(true);
	}, []);

	const closeAccountModal = useCallback(() => {
		setIsAccountModalOpen(false);
	}, []);

	const login = useCallback(async ({ email, username, password } = {}) => {
		if (IS_MOCK_API_MODE) {
			const nextUser = {
				id: INITIAL_LOCAL_USER.id,
				username: String(username || "").trim().slice(0, 40) || DEFAULT_USERNAME,
				email: email || DEFAULT_EMAIL,
				role: "admin",
				mode: "LOCAL",
			};
			setLocalUser(nextUser);
			return nextUser;
		}
		const res = await authApi.login({
			email: String(email || "").trim(),
			password: String(password || ""),
		});
		const nextUser = toLiveUser(res?.user);
		setLiveState({ user: nextUser, error: null });
		return nextUser;
	}, []);

	const register = useCallback(async ({ email, username, password } = {}) => {
		if (IS_MOCK_API_MODE) {
			return login({ email, username, password });
		}
		const res = await authApi.register({
			email: String(email || "").trim(),
			username: String(username || "").trim(),
			password: String(password || ""),
		});
		const nextUser = toLiveUser(res?.user);
		setLiveState({ user: nextUser, error: null });
		return nextUser;
	}, [login]);

	const performLogout = useCallback(async (allDevices = false) => {
		if (IS_MOCK_API_MODE) {
			setLocalUser(null);
			setIsAccountModalOpen(false);
			return;
		}
		try {
			await (allDevices ? authApi.logoutAll() : authApi.logout());
		} catch (err) {
			if (err?.status !== 401) {
				throw err;
			}
		}
		setLiveState({ user: null, error: null });
		setIsAccountModalOpen(false);
	}, []);

	const logout = useCallback(() => performLogout(false), [performLogout]);
	const logoutAll = useCallback(() => performLogout(true), [performLogout]);

	const activeUser = IS_MOCK_API_MODE ? localUser : liveState.user;
	const isLoading = !IS_MOCK_API_MODE && liveState.user === undefined && !liveState.error;
	const authError = IS_MOCK_API_MODE ? null : liveState.error;

	const value = useMemo(
		() => ({
			user: activeUser,
			isLiveMode: !IS_MOCK_API_MODE,
			isLoading,
			authError,
			isAuthenticated: Boolean(activeUser),
			isAdmin: Boolean(activeUser && activeUser.role === "admin"),
			isAccountModalOpen,
			openAccountModal,
			closeAccountModal,
			updateUsername,
			login,
			register,
			logout,
			logoutAll,
			refreshSession,
		}),
		[
			activeUser,
			isLoading,
			authError,
			isAccountModalOpen,
			openAccountModal,
			closeAccountModal,
			updateUsername,
			login,
			register,
			logout,
			logoutAll,
			refreshSession,
		],
	);

	return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
