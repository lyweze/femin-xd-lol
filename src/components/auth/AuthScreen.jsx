// ============================================================================
// Экран единой аутентификации для Live-режима (Вход / Регистрация)
// Используется как основным плеером, так и шлюзом Admin Studio (`/admin/*`).
// ============================================================================
import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../context/authContext.js";
import "./AuthScreen.css";

function mapAuthError(err, mode) {
	if (!err?.status) {
		return "Не удалось подключиться к серверу. Проверьте запуск API.";
	}
	if (err.status === 401) return "Неверная почта или пароль.";
	if (err.status === 409) return "Эта почта или имя пользователя уже заняты.";
	if (err.status === 429) return "Слишком много попыток. Попробуйте позже.";
	if (err.status === 422) {
		return mode === "register"
			? "Проверьте поля: имя 3–32 символа, пароль 8–128 символов, корректный email."
			: "Проверьте корректность почты и пароля.";
	}
	return err.message || "Ошибка авторизации. Повторите попытку.";
}

export function AuthScreen({
	kicker = "FEMIN",
	title = "Вход в аккаунт",
	subtitle = "Серверный каталог, стриминг и история доступны после входа.",
	allowRegister = true,
	backTo = null,
}) {
	const { login, register, authError, refreshSession } = useAuth();
	const [mode, setMode] = useState("login"); // "login" | "register"
	const [email, setEmail] = useState("");
	const [username, setUsername] = useState("");
	const [password, setPassword] = useState("");
	const [pending, setPending] = useState(false);
	const [error, setError] = useState("");

	const activeError = error || authError;

	const handleSubmit = async (event) => {
		event.preventDefault();
		setPending(true);
		setError("");
		try {
			if (mode === "register" && allowRegister) {
				await register({ email, username, password });
			} else {
				await login({ email, password });
			}
		} catch (err) {
			setError(mapAuthError(err, mode));
		} finally {
			setPending(false);
		}
	};

	const switchMode = (nextMode) => {
		setMode(nextMode);
		setError("");
	};

	return (
		<main className="auth-gate">
			<form className="auth-gate-card" onSubmit={handleSubmit}>
				<span className="auth-gate-kicker">{kicker}</span>
				<h1 className="auth-gate-title">{mode === "register" ? "Регистрация" : title}</h1>
				{subtitle && <p className="auth-gate-subtitle">{subtitle}</p>}

				{allowRegister && (
					<div className="auth-gate-tabs" role="tablist" aria-label="Auth mode">
						<button
							type="button"
							role="tab"
							aria-selected={mode === "login"}
							className={`auth-gate-tab ${mode === "login" ? "is-active" : ""}`}
							onClick={() => switchMode("login")}
						>
							Вход
						</button>
						<button
							type="button"
							role="tab"
							aria-selected={mode === "register"}
							className={`auth-gate-tab ${mode === "register" ? "is-active" : ""}`}
							onClick={() => switchMode("register")}
						>
							Регистрация
						</button>
					</div>
				)}

				<label className="auth-gate-field">
					<span>Почта</span>
					<input
						name="email"
						type="email"
						autoComplete="email"
						maxLength={320}
						value={email}
						onChange={(e) => setEmail(e.target.value)}
						placeholder="user@example.com"
						required
					/>
				</label>

				{mode === "register" && allowRegister && (
					<label className="auth-gate-field">
						<span>Имя пользователя (3–32)</span>
						<input
							name="username"
							type="text"
							autoComplete="username"
							minLength={3}
							maxLength={32}
							value={username}
							onChange={(e) => setUsername(e.target.value)}
							placeholder="listener"
							required
						/>
					</label>
				)}

				<label className="auth-gate-field">
					<span>Пароль {mode === "register" ? "(8–128)" : ""}</span>
					<input
						name="password"
						type="password"
						autoComplete={mode === "register" ? "new-password" : "current-password"}
						minLength={mode === "register" ? 8 : undefined}
						maxLength={128}
						value={password}
						onChange={(e) => setPassword(e.target.value)}
						placeholder="••••••••"
						required
					/>
				</label>

				{activeError && (
					<div className="auth-gate-alert" role="alert">
						<p>{activeError}</p>
						{authError && (
							<button
								type="button"
								className="auth-gate-retry"
								onClick={() => void refreshSession()}
							>
								Повторить проверку
							</button>
						)}
					</div>
				)}

				<button type="submit" className="auth-gate-submit" disabled={pending}>
					{pending
						? mode === "register"
							? "Создаём…"
							: "Входим…"
						: mode === "register"
							? "Создать аккаунт"
							: "Войти"}
				</button>

				{backTo && (
					<Link to={backTo.to} className="auth-gate-back">
						{backTo.label}
					</Link>
				)}
			</form>
		</main>
	);
}
