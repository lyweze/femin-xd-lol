// ============================================================================
// Vite-плагин `localTracks`: сканирует `public/temp/` и отдаёт каталог треков
// через виртуальный модуль `virtual:local-tracks` (правила раскладки —
// в scripts/local-tracks/scan.mjs).
//
// - dev: следит за папкой и перезагружает страницу при любых изменениях,
//   встроенные в аудио обложки раздаёт из памяти;
// - build: каталог фиксируется на момент сборки, встроенные обложки
//   кладутся в `dist/local-covers/`.
// ============================================================================
import path from "node:path";
import { EMBEDDED_COVERS_DIR, scanLocalTracks } from "./local-tracks/scan.mjs";

const VIRTUAL_ID = "virtual:local-tracks";
const RESOLVED_ID = `\0${VIRTUAL_ID}`;

export default function localTracksPlugin({ dir = "public/temp" } = {}) {
	let rootDir = path.resolve(dir);
	let mediaPrefix = "temp";
	let isBuild = false;
	let lastScan = null;

	const scan = () => {
		lastScan = scanLocalTracks(rootDir, { mediaPrefix });
		return lastScan;
	};

	return {
		name: "local-tracks",

		configResolved(config) {
			rootDir = path.resolve(config.root, dir);
			isBuild = config.command === "build";
			const publicDir = config.publicDir || path.resolve(config.root, "public");
			mediaPrefix = path.relative(publicDir, rootDir).split(path.sep).join("/");
		},

		resolveId(id) {
			return id === VIRTUAL_ID ? RESOLVED_ID : null;
		},

		load(id) {
			if (id !== RESOLVED_ID) return null;
			const { manifest, embeddedCovers } = scan();
			if (isBuild) {
				for (const cover of embeddedCovers.values()) {
					this.emitFile({ type: "asset", fileName: cover.fileName, source: cover.data });
				}
			}
			return `export default ${JSON.stringify(manifest)};`;
		},

		configureServer(server) {
			// Встроенные обложки в dev отдаются прямо из памяти последнего скана
			server.middlewares.use((req, res, next) => {
				let pathname;
				try {
					pathname = decodeURIComponent((req.url ?? "").split("?")[0]);
				} catch {
					return next();
				}
				const match = pathname.match(new RegExp(`(?:^|/)(${EMBEDDED_COVERS_DIR}/[0-9a-f]+\\.\\w+)$`));
				if (!match) return next();
				const cover = (lastScan ?? scan()).embeddedCovers.get(match[1]);
				if (!cover) return next();
				res.setHeader("Content-Type", cover.mime);
				res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
				res.end(cover.data);
			});

			server.watcher.add(rootDir);
			let timer = null;
			const onFsEvent = (filePath) => {
				const rel = path.relative(rootDir, path.resolve(filePath));
				if (rel.startsWith("..") || path.isAbsolute(rel)) return;

				clearTimeout(timer);
				timer = setTimeout(() => {
					const graph = server.environments?.client?.moduleGraph ?? server.moduleGraph;
					const mod = graph.getModuleById(RESOLVED_ID);
					if (mod) graph.invalidateModule(mod);
					server.ws.send({ type: "full-reload" });
				}, 150);
			};
			for (const event of ["add", "addDir", "change", "unlink", "unlinkDir"]) {
				server.watcher.on(event, onFsEvent);
			}
			server.httpServer?.once("close", () => {
				clearTimeout(timer);
			});
		},
	};
}
