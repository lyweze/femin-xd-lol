// ============================================================================
// Лёгкий Service Worker для PWA (кэш оболочки приложения, без перехвата медиа и API)
// ============================================================================
// Версию повышаем при изменении стратегии кэширования: activate удалит старые кэши
const CACHE_NAME = "femin-pwa-v2";
const PRECACHE_URLS = ["./", "./index.html", "./manifest.webmanifest", "./icon.svg"];

// Cache-first только для неизменяемых файлов сборки (в имени есть хэш) и иконок PWA.
// Остальное (аудио и .lrc из /temp, данные API) всегда идёт в сеть, иначе
// исправленный текст песни или профиль пользователя навсегда застрянут в кэше.
const IMMUTABLE_PATH_RE = /\/assets\/[^/]+-[\w-]{6,}\.(?:js|css|woff2?|png|jpe?g|svg|webp)$/;
const SHELL_FILES_RE = /\/(?:icon\.svg|manifest\.webmanifest)$/;
const NETWORK_ONLY_RE = /\/(?:api|admin)\//;

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(CACHE_NAME)
			.then((cache) => cache.addAll(PRECACHE_URLS))
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)),
				),
			)
			.then(() => self.clients.claim()),
	);
});

// Хэшированные файлы старых деплоев больше не запрашиваются — держим кэш ограниченным
const MAX_CACHE_ENTRIES = 80;

async function trimCache(cache) {
	// Оболочку (index.html, иконки) не трогаем — чистим только файлы сборки.
	// cache.keys() возвращает записи в порядке добавления: удаляем самые старые
	const assetKeys = (await cache.keys()).filter((req) =>
		IMMUTABLE_PATH_RE.test(new URL(req.url).pathname),
	);
	const excess = assetKeys.length - MAX_CACHE_ENTRIES;
	for (let i = 0; i < excess; i += 1) {
		await cache.delete(assetKeys[i]);
	}
}

function putInCache(request, response) {
	if (!response.ok || response.type !== "basic") return;
	const copy = response.clone();
	caches.open(CACHE_NAME).then(async (cache) => {
		await cache.put(request, copy);
		await trimCache(cache);
	});
}

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET") return;

	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;
	// Range-запросы аудио/видео и вызовы API пропускаем напрямую в сеть
	if (request.headers.has("range") || NETWORK_ONLY_RE.test(url.pathname)) return;

	// Навигация: сначала сеть (свежий index.html после деплоя), офлайн — оболочка из кэша.
	// Все маршруты SPA обслуживает один index.html, поэтому кэшируем только его.
	if (request.mode === "navigate") {
		event.respondWith(
			fetch(request)
				.then((response) => {
					if (response.ok) {
						const copy = response.clone();
						caches.open(CACHE_NAME).then((cache) => cache.put("./index.html", copy));
					}
					return response;
				})
				.catch(() => caches.match("./index.html")),
		);
		return;
	}

	if (!IMMUTABLE_PATH_RE.test(url.pathname) && !SHELL_FILES_RE.test(url.pathname)) return;

	event.respondWith(
		caches.match(request).then(
			(cached) =>
				cached ||
				fetch(request).then((response) => {
					putInCache(request, response);
					return response;
				}),
		),
	);
});
