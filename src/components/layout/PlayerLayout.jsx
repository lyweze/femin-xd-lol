// ============================================================================
// Основной макет плеера (`PlayerLayout`)
// Десктоп/планшет (> 768px): боковой Sidebar + плавающий нижний плеер
// Мобильные (<= 768px): нижний MobileTabBar + MobileMenuSheet + компактный мини-плеер
// ============================================================================
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { usePlayerActions, usePlayerUiState } from "../../context/playerContexts.js";
import { useMediaQuery } from "../../hooks/useMediaQuery.js";
import { useSidebar } from "../../hooks/useSidebar.js";
import { ChevronRightIcon, QueueIcon } from "../shared/icons/Icons.jsx";
import AmbientBg from "./ambient-bg/AmbientBg.jsx";
import MobileTabBar from "./mobile-tab-bar/MobileTabBar.jsx";
import Sidebar from "./sidebar/Sidebar.jsx";
import FloatingPlayer from "../player/floating-player/FloatingPlayer.jsx";
import FullscreenPlayer from "../player/fullscreen-player/FullscreenPlayer.jsx";

// Тяжёлые оверлеи загружаются только при фактическом открытии пользователем
const MobileMenuSheet = lazy(() => import("./mobile-menu-sheet/MobileMenuSheet.jsx"));
const PlaylistEditModal = lazy(() =>
	import("../playlist/playlist-edit-modal/PlaylistEditModal.jsx"),
);
const TrackActionMenu = lazy(() =>
	import("../shared/track-action-menu/TrackActionMenu.jsx"),
);
const TrackUploadModal = lazy(() =>
	import("../shared/track-upload-modal/TrackUploadModal.jsx"),
);

/** Подгружает контекстное меню трека только при открытии (изолировано по `usePlayerUiState`) */
function TrackActionMenuHost() {
	const { trackMenuState } = usePlayerUiState();
	if (!trackMenuState) return null;
	return (
		<Suspense fallback={null}>
			<TrackActionMenu />
		</Suspense>
	);
}

/** Подгружает модалку загрузки/редактирования локального трека только при открытии */
function TrackUploadModalHost() {
	const { trackEditorState } = usePlayerUiState();
	if (!trackEditorState) return null;
	return (
		<Suspense fallback={null}>
			<TrackUploadModal />
		</Suspense>
	);
}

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
	const isMobile = useMediaQuery("(max-width: 768px)");
	const { isOpen: isSidebarOpen, toggle: toggleSidebar } = useSidebar(true);
	const { createPlaylist } = usePlayerActions();

	const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
	const [isCreatePlaylistOpen, setIsCreatePlaylistOpen] = useState(false);

	const toggleMobileMenu = useCallback(() => setIsMobileMenuOpen((v) => !v), []);
	const closeMobileMenu = useCallback(() => setIsMobileMenuOpen(false), []);
	const openCreatePlaylist = useCallback(() => setIsCreatePlaylistOpen(true), []);
	const closeCreatePlaylist = useCallback(() => setIsCreatePlaylistOpen(false), []);

	useEffect(() => {
		const onNewPlaylist = () => setIsCreatePlaylistOpen(true);
		window.addEventListener("femin:ui-new-playlist", onNewPlaylist);
		return () => window.removeEventListener("femin:ui-new-playlist", onNewPlaylist);
	}, []);

	const outletContext = useMemo(
		() => ({ openCreatePlaylist }),
		[openCreatePlaylist],
	);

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
						<Suspense fallback={null}>
							<Outlet context={outletContext} />
						</Suspense>
					</div>

					<FloatingPlayer isMobile={isMobile} />
				</main>
			</div>

			{isMobile && (
				<>
					<MobileTabBar
						isMenuOpen={isMobileMenuOpen}
						onToggleMenu={toggleMobileMenu}
						onNavigate={closeMobileMenu}
					/>
					{isMobileMenuOpen && (
						<Suspense fallback={null}>
							<MobileMenuSheet
								isOpen={isMobileMenuOpen}
								onClose={closeMobileMenu}
								onCreatePlaylist={openCreatePlaylist}
							/>
						</Suspense>
					)}
				</>
			)}

			<FullscreenPlayer isMobile={isMobile} />

			<TrackActionMenuHost />

			<TrackUploadModalHost />

			<QueueNoticeToast />

			{isCreatePlaylistOpen && (
				<Suspense fallback={null}>
					<PlaylistEditModal
						isOpen={isCreatePlaylistOpen}
						mode="create"
						onSave={(payload) => {
							const created = createPlaylist(payload);
							navigate(`/playlist/${created.id}`);
						}}
						onClose={closeCreatePlaylist}
					/>
				</Suspense>
			)}
		</>
	);
}

export default PlayerLayout;
