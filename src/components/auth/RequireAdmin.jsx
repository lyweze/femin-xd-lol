// ============================================================================
// Защитная обёртка маршрутов Admin Studio (`/admin/*`)
// Работает поверх единого `AuthContext` (без отдельного дублирующего провайдера).
// ============================================================================
import { useState } from "react";
import { Link } from "react-router-dom";
import { IS_MOCK_ADMIN_MODE } from "../../api/adminApi.js";
import { useAuth } from "../../context/authContext.js";
import { AuthScreen } from "./AuthScreen.jsx";
import "./RequireAdmin.css";

export function RequireAdmin({ children }) {
	const { user, isLoading, isAdmin, authError, logout, refreshSession } = useAuth();
	const [logoutError, setLogoutError] = useState("");

	if (IS_MOCK_ADMIN_MODE) {
		return isAdmin ? children : <Link to="/">Вернуться в плеер</Link>;
	}

	if (isLoading) {
		return <div className="admin-forbidden">Проверяем сессию…</div>;
	}

	if (authError && !user) {
		return (
			<div className="admin-forbidden">
				<p role="alert">{authError}</p>
				<button
					type="button"
					className="admin-forbidden-action"
					onClick={() => void refreshSession()}
				>
					Повторить
				</button>
			</div>
		);
	}

	if (!user) {
		return (
			<AuthScreen
				kicker="FEMIN STUDIO"
				title="Вход в студию"
				subtitle="Авторизуйтесь учётной записью администратора."
				allowRegister={false}
				backTo={{ to: "/", label: "Вернуться в плеер" }}
			/>
		);
	}

	if (!isAdmin) {
		const handleSwitchAccount = async () => {
			setLogoutError("");
			try {
				await logout();
			} catch {
				setLogoutError("Не удалось завершить сеанс. Проверьте подключение.");
			}
		};

		return (
			<div className="admin-forbidden">
				<span className="admin-forbidden-code">403 • FEMIN STUDIO</span>
				<h1>Нет доступа</h1>
				<p>Для входа в студию нужна роль администратора.</p>
				{logoutError && <p role="alert">{logoutError}</p>}
				<button
					type="button"
					className="admin-forbidden-action"
					onClick={handleSwitchAccount}
				>
					Сменить аккаунт
				</button>
				<Link to="/">Вернуться в плеер</Link>
			</div>
		);
	}

	return children;
}
