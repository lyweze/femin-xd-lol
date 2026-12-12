// ============================================================================
// Конфигурация Vite: поддержка GitHub Pages, локальной разработки и client-сборок
// ============================================================================
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import localTracks from "./scripts/vite-plugin-local-tracks.mjs";

// https://vite.dev/config/
export default defineConfig(({ command, isPreview }) => {
	const customBase = process.env.VITE_BASE;
	const customOutDir = process.env.VITE_OUT_DIR;

	const target = process.env.FEMIN_API_TARGET || "http://127.0.0.1:8000";
	const proxy = { "/api/v1/": target, "/admin/v1/": target };

	return {
		server: {
			proxy,
			// Загруженные исходники доступны только через авторизованные маршруты.
			fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/backend/**"] },
			watch: { ignored: ["**/backend/data/**"] },
		},
		preview: { proxy },
		plugins: [react(), localTracks()],
		// Для `vite dev` корень `/`, для `gh-pages` префикс `/femin-xd-lol/`,
		// для портативных и клиентских сборок можно переопределить через `VITE_BASE`.
		base: customBase ?? (command === "serve" && !isPreview ? "/" : "/femin-xd-lol/"),
		build: {
			outDir: customOutDir || "dist",
			emptyOutDir: true,
		},
	};
});
