// ============================================================================
// Корневой компонент приложения: провайдеры, роутер и разделение чанков страниц/модалок
// ============================================================================
import { lazy, Suspense } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import "./App.css";

import { AppRouter } from "./platform/AppRouter.jsx";
import TitlebarDrag from "./platform/TitlebarDrag.jsx";
import { AuthProvider } from "./context/AuthContext.jsx";
import { useAuth } from "./context/authContext.js";
import { PlayerProvider } from "./context/PlayerContext.jsx";
import { RequireAdmin } from "./components/auth/RequireAdmin.jsx";
import ErrorBoundary from "./components/shared/ErrorBoundary.jsx";

import PlayerLayout from "./components/layout/PlayerLayout.jsx";
import MainPage from "./components/pages/main-page/MainPage.jsx";

// Второстепенные страницы, модалка профиля и админка загружаются ленивыми чанками
const SearchPage = lazy(() => import("./components/pages/search-page/SearchPage.jsx"));
const LibraryPage = lazy(() => import("./components/pages/library-page/LibraryPage.jsx"));
const PlaylistPage = lazy(() => import("./components/pages/playlist-page/PlaylistPage.jsx"));
const ArtistPage = lazy(() => import("./components/pages/artist-page/ArtistPage.jsx"));
const AccountEditModal = lazy(() => import("./components/auth/AccountEditModal.jsx"));
const AdminLayout = lazy(() => import("./admin/AdminLayout.jsx"));

/** Подгружает чанк модалки профиля только при фактическом открытии */
function AccountModalHost() {
	const { isAccountModalOpen } = useAuth();
	if (!isAccountModalOpen) return null;
	return (
		<Suspense fallback={null}>
			<AccountEditModal />
		</Suspense>
	);
}

function App() {
	return (
		<AuthProvider>
			<PlayerProvider>
				<AppRouter>
					<TitlebarDrag />
					<Routes>
						<Route element={<PlayerLayout />}>
							<Route path="/" element={<MainPage />} />
							<Route path="/search" element={<SearchPage />} />
							<Route path="/library" element={<LibraryPage />} />
							<Route
								path="/playlist/:id"
								element={<PlaylistPage kind="playlist" />}
							/>
							<Route
								path="/album/:id"
								element={<PlaylistPage kind="album" />}
							/>
							<Route path="/artist/:id" element={<ArtistPage />} />
						</Route>

						{/* Admin Studio доступна на всех платформах (Web/PWA, Desktop Electron, iOS/Android) */}
						<Route
							path="/admin/*"
							element={
								<RequireAdmin>
									<ErrorBoundary title="Failed to load Admin Studio">
										<Suspense fallback={null}>
											<AdminLayout />
										</Suspense>
									</ErrorBoundary>
								</RequireAdmin>
							}
						/>

						<Route path="*" element={<Navigate to="/" replace />} />
					</Routes>
				</AppRouter>
				<AccountModalHost />
			</PlayerProvider>
		</AuthProvider>
	);
}

export default App;
