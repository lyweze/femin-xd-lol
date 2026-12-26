"""Smoke test provisioned dashboards via Grafana's read-only datasource proxy."""
import json
import os
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import urlopen

base = "http://127.0.0.1:" + os.getenv("GRAFANA_PORT", "3000")
proxy = "/api/datasources/proxy/uid/femin-prom/api/v1/"


def get(path):
    with urlopen(base + path, timeout=10) as response:
        return json.load(response)


def query(expr):
    result = get(proxy + "query?" + urlencode({"query": expr}))
    assert result["status"] == "success", expr
    return result["data"]["result"]


assert len(query("up == 1")) >= 5, "Check /targets after one full minute"
assert query("femin_plays_24h"), "Missing business snapshot"
total = 0
for path in sorted(Path(__file__).parent.glob("dashboards/*.json")):
    expected = json.loads(path.read_text(encoding="utf-8"))
    board = get("/api/dashboards/uid/" + expected["uid"])["dashboard"]
    panels = [p for p in board["panels"] if p["type"] != "row"]
    print(board["title"], len(panels))
    for panel in panels:
        for target in panel["targets"]:
            expr = target["expr"].replace("$__range", "1h").replace("$__rate_interval", "2m")
            try:
                query(expr)
            except Exception:
                print(path, panel["title"], expr)
                raise
            total += 1
print(total, "queries OK")
