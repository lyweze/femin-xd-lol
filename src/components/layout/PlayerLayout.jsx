// ============================================================================
// Основной макет плеера (`PlayerLayout`)
// Десктоп/планшет (> 768px): боковой Sidebar + плавающий нижний плеер
// Мобильные (<= 768px): нижний MobileTabBar + MobileMenuSheet + компактный мини-плеер
// ============================================================================
import { useCallback, useEffect, useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/authContext.js";
import { usePlayerActions, usePlayerUiState } from "../../context/playerContexts.js";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { useSidebar } from "../../hooks/useSidebar.js";
import { AuthScreen } from "../auth/AuthScreen.jsx";
import PlaylistEditModal from "../playlist/playlist-edit-modal/PlaylistEditModal.jsx";
import { ChevronRightIcon, QueueIcon } from "../shared/icons/Icons.jsx";
import TrackActionMenu from "../shared/track-action-menu/TrackActionMenu.jsx";
import TrackUploadModal from "../shared/track-upload-modal/TrackUploadModal.jsx";
import AmbientBg from "./ambient-bg/AmbientBg.jsx";
import MobileMenuSheet from "./mobile-menu-sheet/MobileMenuSheet.jsx";
import MobileTabBar from "./mobile-tab-bar/MobileTabBar.jsx";
import Sidebar from "./sidebar/Sidebar.jsx";
import FloatingPlayer from "../player/floating-player/FloatingPlayer.jsx";
import FullscreenPlayer from "../player/fullscreen-player/FullscreenPlayer.jsx";

/** Всплывающая плашка подтверждения действий с очередью */
function QueueNoticeToast() {
	const { queueNotice } = usePlayerUiState();
	if (!queueNotice) return null;

	return (
		<div
			key={queueNotice.id}
			className="queue-toast"
			role="status"
			aria-live="polite"
		>
			<QueueIcon size={14} />
			<span>{queueNotice.message}</span>
		</div>
	);
}

function PlayerLayout() {
	const location = useLocation();
	const navigate = useNavigate();
	const { isLiveMode, isLoading, isAuthenticated } = useAuth();
	const isMobile = useMediaQuery("(max-width: 768px)");
	const { isOpen: isSidebarOpen, toggle: toggleSidebar } = useSidebar(true);
	const { createPlaylist } = usePlayerActions();

	const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
	const [isCreatePlaylistOpen, setIsCreatePlaylistOpen] = useState(false);

	const closeMobileMenu = useCallback(() => setIsMobileMenuOpen(false), []);
	const openCreatePlaylist = useCallback(() => setIsCreatePlaylistOpen(true), []);

	useEffect(() => {
		const onNewPlaylist = () => setIsCreatePlaylistOpen(true);
		window.addEventListener("femin:ui-new-playlist", onNewPlaylist);
		return () => window.removeEventListener("femin:ui-new-playlist", onNewPlaylist);
	}, []);

	const outletContext = useMemo(
		() => ({ openCreatePlaylist }),
		[openCreatePlaylist],
	);

	if (isLiveMode && isLoading) {
		return (
			<>
				<AmbientBg />
				<div className="admin-forbidden">Проверяем сессию…</div>
			</>
		);
	}

	if (isLiveMode && !isAuthenticated) {
		return (
			<>
				<AmbientBg />
				<AuthScreen />
			</>
		);
	}

	return (
		<>
			<AmbientBg />

			<div className="app">
				{!isMobile && !isSidebarOpen && (
					<button
						type="button"
						className="sidebar-reopen-strip"
						onClick={toggleSidebar}
						title="Show sidebar (⌘\)"
						aria-label="Show sidebar"
					>
						<ChevronRightIcon size={11} />
					</button>
				)}

				{!isMobile && (
					<Sidebar
						isOpen={isSidebarOpen}
						onToggle={toggleSidebar}
						onCreatePlaylist={openCreatePlaylist}
					/>
				)}

				<main className="main">
					{/* Ключ по pathname перезапускает лёгкий вход страницы при навигации */}
					<div className="page-transition" key={location.pathname}>
						<Outlet context={outletContext} />
					</div>

					<FloatingPlayer isMobile={isMobile} />
				</main>
			</div>

			{isMobile && (
				<>
					<MobileTabBar
						isMenuOpen={isMobileMenuOpen}
						onToggleMenu={() => setIsMobileMenuOpen((v) => !v)}
						onNavigate={closeMobileMenu}
					/>
					<MobileMenuSheet
						isOpen={isMobileMenuOpen}
						onClose={closeMobileMenu}
						onCreatePlaylist={openCreatePlaylist}
					/>
				</>
			)}

			<FullscreenPlayer isMobile={isMobile} />

			<TrackActionMenu />

			<TrackUploadModal />

			<QueueNoticeToast />

			<PlaylistEditModal
				isOpen={isCreatePlaylistOpen}
				mode="create"
				onSave={(payload) => {
					const created = createPlaylist(payload);
					navigate(`/playlist/${created.id}`);
				}}
				onClose={() => setIsCreatePlaylistOpen(false)}
			/>
		</>
	);
}

export default PlayerLayout;
