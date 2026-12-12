import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { AuthContext, useAuth } from "../../context/authContext.js";
import { IS_MOCK_ADMIN_MODE, SESSION_INVALID, sessionApi } from "../../api/adminApi.js";
import "./RequireAdmin.css";

function StudioLogin({ onLogin }) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	async function submit(event) {
		event.preventDefault();
		const data = new FormData(event.currentTarget);
		setPending(true);
		setError("");
		try {
			const { user } = await sessionApi.login({
				email: data.get("email").trim(),
				password: data.get("password"),
			});
			onLogin(user);
		} catch (err) {
			setError({
				401: "Неверная почта или пароль.",
				422: "Проверьте почту и пароль.",
				429: "Слишком много попыток. Попробуйте позже.",
			}[err.status] || "Не удалось подключиться к серверу. Повторите попытку.");
		} finally {
			setPending(false);
		}
	}

	return (
		<main className="admin-forbidden">
			<form className="studio-login" onSubmit={submit}>
				<span className="admin-forbidden-code">FEMIN STUDIO</span>
				<h1>Вход в студию</h1>
				<label>Почта
					<input name="email" type="email" autoComplete="username" required />
				</label>
				<label>Пароль
					<input name="password" type="password" autoComplete="current-password" required />
				</label>
				{error && <p role="alert">{error}</p>}
				<button className="admin-forbidden-action" disabled={pending}>
					{pending ? "Входим…" : "Войти"}
				</button>
				<Link to="/">Вернуться в плеер</Link>
			</form>
		</main>
	);
}

// Локальный профиль плеера не даёт прав на сервере. Для CMS читаем только cookie-сессию.
function StudioSession({ children }) {
	const [user, setUser] = useState(undefined);
	const [error, setError] = useState("");
	const [revision, setRevision] = useState(0);

	useEffect(() => {
		const controller = new AbortController();
		const invalidate = () => {
			setUser(undefined);
			setError("");
			setRevision((value) => value + 1);
		};
		window.addEventListener(SESSION_INVALID, invalidate);
		sessionApi.me(controller.signal).then(({ user }) => {
			if (!controller.signal.aborted) setUser(user);
		}).catch((err) => {
			if (controller.signal.aborted) return;
			if (err.status === 401) setUser(null);
			else setError("Сервер недоступен. Проверьте запуск API.");
		});
		return () => {
			controller.abort();
			window.removeEventListener(SESSION_INVALID, invalidate);
		};
	}, [revision]);

	async function logout() {
		try {
			await sessionApi.logout();
		} catch (err) {
			if (err.status !== 401) {
				setError("Не удалось завершить сеанс. Проверьте подключение.");
				return;
			}
		}
		setUser(null);
	}

	if (error) {
		return (
			<div className="admin-forbidden">
				<p role="alert">{error}</p>
				<button className="admin-forbidden-action" onClick={() => window.location.reload()}>
					Повторить
				</button>
			</div>
		);
	}
	if (user === undefined) return <div className="admin-forbidden">Проверяем сессию…</div>;
	if (!user) return <StudioLogin onLogin={setUser} />;
	if (user.role !== "admin") {
		return (
			<div className="admin-forbidden">
				<span className="admin-forbidden-code">403 • FEMIN STUDIO</span>
				<h1>Нет доступа</h1>
				<p>Для входа в студию нужна роль администратора.</p>
				<button className="admin-forbidden-action" onClick={logout}>Сменить аккаунт</button>
				<Link to="/">Вернуться в плеер</Link>
			</div>
		);
	}
	return (
		<AuthContext.Provider value={{ user, isAdmin: true, isAuthenticated: true, logout }}>
			{children}
		</AuthContext.Provider>
	);
}

export function RequireAdmin({ children }) {
	const { isAdmin } = useAuth();
	if (IS_MOCK_ADMIN_MODE) return isAdmin ? children : <Link to="/">Вернуться в плеер</Link>;
	return <StudioSession>{children}</StudioSession>;
}
