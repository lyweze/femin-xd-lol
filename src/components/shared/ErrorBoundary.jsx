// ============================================================================
// Предохранитель рендера и ленивой загрузки чанков (`ErrorBoundary`)
// ============================================================================
import { Component } from "react";
import "../auth/RequireAdmin.css";

class ErrorBoundary extends Component {
	constructor(props) {
		super(props);
		this.state = { hasError: false };
	}

	static getDerivedStateFromError() {
		return { hasError: true };
	}

	handleReload = () => {
		window.location.reload();
	};

	render() {
		if (this.state.hasError) {
			return (
				<div className="admin-forbidden" role="alert">
					<span className="admin-forbidden-code">ERROR</span>
					<h1>{this.props.title || "Failed to load view"}</h1>
					<p>
						{this.props.message ||
							"Не удалось загрузить раздел. Проверьте соединение или обновите страницу."}
					</p>
					<button
						type="button"
						className="admin-forbidden-action"
						onClick={this.handleReload}
					>
						Reload Page
					</button>
				</div>
			);
		}

		return this.props.children;
	}
}

export default ErrorBoundary;
