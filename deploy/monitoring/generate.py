"""Generate provisioned dashboards with Python 3, no Grafana credentials needed."""
import json
from pathlib import Path

PAGES = dict(overview="Обзор", audience="Аудитория", catalog="Каталог и аудио",
             api="HTTP API", system="Инфраструктура")
DS = dict(type="prometheus", uid="femin-prom")
APP = '{job=~"api|worker"}'
HTTP = "femin_http_requests_total"
LATENCY = 'femin_http_duration_seconds_bucket{route!~".*/(stream|audio|cover|avatar)"}'
POOL = "{{job}} · {{pool}}"


def rate(metric, group=""):
    by = f" by ({group})" if group else ""
    return f"sum{by} (rate({metric}[$__rate_interval]))"


def quantiles(metric):
    return {f"p{q}": f"histogram_quantile(0.{q}, {rate(metric, 'le')})" for q in (50, 95, 99)}


def http(selector="", group=""):
    return rate(HTTP + ("{" + selector + "}" if selector else ""), group)


def events(selector):
    return 'sum(increase(' + HTTP + '{' + selector + '}[$__range])) or vector(0)'


def gauge(key):
    return "femin_" + key


class Dashboard:
    def __init__(self, key):
        self.key = key
        self.panels = []
        self.y = 0

    def section(self, title):
        self.panels.append(dict(id=len(self.panels)+1, type="row", title=title,
                                gridPos=dict(x=0, y=self.y, w=24, h=1), collapsed=False, panels=[]))
        self.y += 1

    def stats(self, *items):
        self.line("stat", items)

    def charts(self, *items):
        self.line("timeseries", items)

    def line(self, kind, items):
        stat = kind == "stat"
        w, h = 24 // len(items), 4 if stat else 8
        for i, item in enumerate(items):
            title, query, unit, mode, description = (*item, *(["short", "", ""][len(item)-2:]))
            if isinstance(query, str):
                query = {title: query}
            targets = [dict(refId=chr(65+j), expr=expr, legendFormat=label, datasource=DS,
                            instant=stat, range=not stat, editorMode="code")
                       for j, (label, expr) in enumerate(query.items())]
            defaults = dict(unit=unit, color=dict(mode="palette-classic"), min=0)
            if stat:
                defaults.update(color=dict(mode="fixed", fixedColor=["blue","purple","cyan","green"][i%4]))
                if mode:
                    up = mode == "up"
                    steps = [dict(value=None, color="red" if up else "green"),
                             dict(value=1 if up else mode, color="green" if up else "red")]
                    defaults.update(color=dict(mode="thresholds"), thresholds=dict(mode="absolute", steps=steps))
                    if up:
                        defaults["mappings"] = [dict(type="value", options={"1":dict(text="OK"),"0":dict(text="Сбой")})]
                options = dict(colorMode="background", graphMode="none", textMode="value",
                               reduceOptions=dict(calcs=["lastNotNull"], fields="", values=False))
            else:
                defaults["custom"] = dict(fillOpacity=12, lineWidth=2, showPoints="never", spanNulls=False,
                                          lineInterpolation="stepAfter" if self.key in ("audience","catalog") else "linear")
                options = dict(tooltip=dict(mode="multi", sort="desc"),
                               legend=dict(displayMode="table", placement="bottom", calcs=["lastNotNull","max"]))
            self.panels.append(dict(id=len(self.panels)+1, type=kind, title=title, description=description,
                                    datasource=DS, gridPos=dict(x=i*w,y=self.y,w=w,h=h), targets=targets,
                                    fieldConfig=dict(defaults=defaults, overrides=[]), options=options))
        self.y += h

    def save(self):
        key = self.key
        board = dict(uid="femin-"+key, title="Femin · "+PAGES[key], tags=["femin"], schemaVersion=41,
                     timezone="browser", refresh="30s", editable=False, graphTooltip=1,
                     time={"from":"now-24h" if key in ("audience","catalog") else "now-1h", "to":"now"},
                     links=[dict(type="link", title=v, url="/d/femin-"+k, keepTime=True, icon="dashboard")
                            for k,v in PAGES.items() if k != key], panels=self.panels)
        path = Path(__file__).parent / "dashboards" / (key+".json")
        path.write_text(json.dumps(board, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")


errors = '(' + http('code=~"5.."') + ' or vector(0)) / ' + http()
stream = 'route=~".*/stream"'
d = Dashboard("overview")
d.section("01   /   Доступность и инциденты")
d.stats(("API", 'up{job="api"}',"short","up"), ("Воркер", 'up{job="worker"}',"short","up"),
        ("PostgreSQL", 'min(femin_dependency_up{dependency="postgres"})',"short","up"),
        ("Valkey", 'min(femin_dependency_up{dependency="valkey"} or redis_up)',"short","up"),
        ("Бизнес-данные",'up{job="business"}',"short","up"),
        ("Активные тревоги",'count(ALERTS{alertstate="firing"}) or vector(0)',"short",1))
d.stats(("Запросы / с",http(),"reqps"), ("Доля 5xx",errors,"percentunit",.05),
        ("p95 API без файлов",quantiles(LATENCY)["p95"],"s",1),
        ("Ожидание в очереди",gauge("queue_wait_seconds"),"s",300))
d.charts(("Ответы API / с",{"{{code}}":http(group="code")},"reqps"),
         ("Время ответа без загрузок и стримов",quantiles(LATENCY),"s"))
d.section("02   /   Музыка и аудитория за последние 24 часа")
d.stats(("Слушатели",gauge("listeners_24h")),("События прослушивания",gauge("plays_24h")),
        ("Часы музыки","femin_listened_milliseconds_24h / 3600000","suffix:ч"),
        ("Новые аккаунты",gauge("registrations_24h")))
d.charts(("Аудитория за 24 ч",{"Слушатели":"femin_listeners_24h","Регистрации":"femin_registrations_24h"}),
         ("Доставка аудио",{"Поток":rate("femin_http_response_bytes_total{"+stream+"}")},"Bps"))
d.section("03   /   Производство и мониторинг")
d.charts(("Аудиозадачи",{"В очереди":"femin_jobs_pending","В работе":"femin_jobs_running","Ошибки":"femin_jobs_failed"}),
         ("Тревоги по правилам",{"{{alertname}} · {{alertstate}}":'sum by (alertname,alertstate) (ALERTS) or vector(0)'}))
d.save()

d = Dashboard("audience")
d.section("01   /   Аккаунты и уникальные слушатели за скользящие интервалы")
d.stats(("Аккаунты","femin_users"),("За 24 ч","femin_listeners_24h"),("За 7 дней","femin_listeners_7d"),
        ("За 30 дней","femin_listeners_30d"),("DAU / MAU","femin_listeners_24h / femin_listeners_30d","percentunit"),
        ("Администраторы","femin_admins"))
d.charts(("Слушатели с записью в истории",{"24 ч":"femin_listeners_24h","7 дней":"femin_listeners_7d","30 дней":"femin_listeners_30d"}),
         ("Новые аккаунты без удалённых",{"24 ч":"femin_registrations_24h","7 дней":"femin_registrations_7d"}))
d.section("02   /   Прослушивания за 24 часа по данным плеера")
d.stats(("События","femin_plays_24h"),("Разные треки","femin_unique_tracks_24h"),
        ("На слушателя","femin_plays_24h / femin_listeners_24h"),
        ("Среднее время","femin_listened_milliseconds_24h / 1000 / femin_plays_24h","s"))
d.charts(("Длительность события",{"Все":"femin_plays_24h","До 10 с":"femin_short_plays_24h","От 30 с":"femin_long_plays_24h"}),
         ("Время прослушивания",{"Всего":"femin_listened_milliseconds_24h / 1000","На слушателя":"femin_listened_milliseconds_24h / 1000 / femin_listeners_24h"},"s"))
d.charts(("Доля коротких событий",{"До 10 с":"femin_short_plays_24h / femin_plays_24h"},"percentunit"),
         ("Доля событий от 30 секунд",{"От 30 с":"femin_long_plays_24h / femin_plays_24h"},"percentunit"))
d.section("03   /   Успешные запросы за выбранный период · оценка Prometheus")
routes = {"Входы":"login","Поиск":"search","Тексты":"lyrics","Записи истории":"plays"}
d.stats(*[(label,events('route=~".*/'+path+'",code=~"2.."')) for label,path in routes.items()])
d.charts(("Авторизация / с",{"{{code}}":http('route=~".*/auth/(login|register)"',"code")},"reqps"),
         ("Действия / с",{label:http('route=~".*/'+path+'",code=~"2.."') for label,path in routes.items()},"reqps"))
d.save()

d = Dashboard("catalog")
d.section("01   /   Витрина и готовность каталога")
d.stats(("Артисты","femin_artists"),("Альбомы в эфире","femin_albums_live"),("Треки в эфире","femin_tracks_live"),
        ("Музыка в эфире","femin_live_milliseconds / 1000","s"),("Все треки","femin_tracks"),("Без обложки","femin_albums_no_cover"))
d.charts(("Релизы",{"Опубликованы":"femin_albums_live","Запланированы":"femin_albums_scheduled","Черновики":"femin_albums_draft"}),
         ("Статусы треков",{"Готовы":"femin_tracks_ready","Обработка":"femin_tracks_processing","Ошибка":"femin_tracks_failed","Черновики":"femin_tracks_draft"}))
d.charts(("Покрытие текстами",{"Любой текст":"femin_tracks_lyrics / femin_tracks","Синхронный":"femin_tracks_synced / femin_tracks"},"percentunit"),
         ("Размер файлов по каталогу",{"Исходники":"femin_source_bytes","Стримы":"femin_stream_bytes"},"bytes"))
d.section("02   /   Очередь обработки аудио")
d.stats(("Ожидают","femin_jobs_pending"),("В работе","femin_jobs_running"),("Готово","femin_jobs_done"),
        ("Ошибки","femin_jobs_failed","short",1),("С повтором","femin_jobs_retried"),("Ожидание","femin_queue_wait_seconds","s",300))
d.charts(("Нагрузка",{"Ожидают":"femin_jobs_pending","В работе":"femin_jobs_running"}),
         ("Возраст старейшей задачи",{"После run_at":"femin_queue_wait_seconds","В работе":"femin_oldest_running_seconds"},"s"))
d.charts(("Попытки за 15 минут",{"{{result}}":'sum by (result) (increase(femin_audio_job_seconds_count[15m]))',"Сбой получения":"increase(femin_audio_claim_errors_total[15m])"}),
         ("Время обработки задачи",quantiles("femin_audio_job_seconds_bucket"),"s"))
d.save()

d = Dashboard("api")
d.section("01   /   Трафик и ошибки за выбранный период")
d.stats(("Запросы",events('code=~".+"')),("4xx",events('code=~"4.."')),("5xx",events('code=~"5.."')),
        ("Ограничены",events('code="429"')),("401",events('code="401"')),("403",events('code="403"')))
d.charts(("Статусы / с",{"{{code}}":http(group="code")},"reqps"),
         ("Одновременно в работе",{"API":"femin_http_in_flight"}))
d.charts(("Нагрузка по маршрутам",{"{{route}}":"topk(10,"+http(group="route")+")"},"reqps"),
         ("Ошибки по маршрутам",{"{{route}} · {{code}}":http('code=~"[45].."',"route,code")},"reqps"))
d.section("02   /   Задержки и передача файлов")
d.charts(("Время ответа без файлов",quantiles(LATENCY),"s"),
         ("Самые медленные маршруты · p95",{"{{route}}":"topk(8,histogram_quantile(0.95,"+rate(LATENCY,"le,route")+"))"},"s"))
d.charts(("Длительность выдачи аудио",quantiles("femin_http_duration_seconds_bucket{"+stream+"}"),"s"),
         ("Передано клиентам",{"{{route}}":"topk(8,"+rate("femin_http_response_bytes_total","route")+")"},"Bps"))
d.charts(("Стримы и Range-запросы",{"{{code}}":http(stream,"code")},"reqps"),
         ("Админка",{"{{route}}":http('route=~".* /admin/.*"',"route")},"reqps"))
d.save()

d = Dashboard("system")
d.section("01   /   Процессы API и воркера")
d.stats(("API · uptime",'time() - process_start_time_seconds{job="api"}',"s"),
        ("Воркер · uptime",'time() - process_start_time_seconds{job="worker"}',"s"),
        ("Размер БД","femin_database_bytes","bytes"),("История с индексами","femin_history_bytes","bytes"))
for left,right in [
    (("CPU · ядра",rate("process_cpu_seconds_total"+APP,"job"),"short"),
     ("Резидентная память","process_resident_memory_bytes"+APP,"bytes")),
    (("Горутины","go_goroutines"+APP,"short"),("Память кучи","go_memstats_heap_alloc_bytes"+APP,"bytes")),
    (("Открытые дескрипторы","process_open_fds"+APP,"short"),
     ("Средняя пауза GC",rate("go_gc_duration_seconds_sum"+APP,"job")+" / "+rate("go_gc_duration_seconds_count"+APP,"job"),"s"))
]:
    d.charts(*[(name,{"{{job}}":expr},unit) for name,expr,unit in (left,right)])
d.section("02   /   PostgreSQL · подключения приложения")
d.charts(("Занято от лимита",{POOL:"femin_pool_acquired / femin_pool_max"},"percentunit"),
         ("Свободные соединения",{POOL:"femin_pool_idle"}))
d.charts(("Получение соединений / с",{POOL:rate("femin_pool_acquires_total","job,pool")},"ops"),
         ("Дефицит соединений / с",{"Ожидание · "+POOL:rate("femin_pool_empty_acquires_total","job,pool"),
                                      "Отмена · "+POOL:rate("femin_pool_canceled_total","job,pool")},"ops"))
d.section("03   /   Valkey · сессии и лимиты запросов")
d.stats(("Доступность","redis_up","short","up"),("Установленные соединения","redis_connected_clients"),
        ("Блокированные клиенты","redis_blocked_clients"),("Время работы","redis_uptime_in_seconds","s"))
d.charts(("Память",{"Используется":"redis_memory_used_bytes","RSS":"redis_memory_used_rss_bytes","Пик":"redis_memory_used_peak_bytes"},"bytes"),
         ("Операции / с",{"Команды":rate("redis_commands_processed_total"),"Попадания":rate("redis_keyspace_hits_total"),"Промахи":rate("redis_keyspace_misses_total")},"ops"))
d.charts(("Удаление ключей / с",{"Истёк TTL":rate("redis_expired_keys_total"),"Вытеснение":rate("redis_evicted_keys_total")},"ops"),
         ("Трафик Valkey",{"Приём":rate("redis_net_input_bytes_total"),"Передача":rate("redis_net_output_bytes_total")},"Bps"))
d.section("04   /   Сбор данных")
d.charts(("Время опроса",{"{{job}}":"scrape_duration_seconds"},"s"),
         ("Образцы за опрос",{"{{job}}":"scrape_samples_scraped"}))
d.save()
