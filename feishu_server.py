#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""飞书同步后端（可选）。

作用：
  1. 像普通静态服务器一样把台账页面跑起来（http://127.0.0.1:8765）
  2. 提供 /api/* 接口，读写你在飞书里的那张电子表格

凭证放在 feishu_config.json（已加入 .gitignore，不会上传）：
{
  "app_id": "cli_xxx",
  "app_secret": "xxx",
  "spreadsheet_token": "A1ROsHwLEhWpoStyeLfcUqzNnhc",
  "sheet_name": "工作表 1",
  "first_data_row": 3,
  "last_data_row": 53
}

运行：
  python3 feishu_server.py
然后浏览器打开 http://127.0.0.1:8765

说明：
  - 「状态底色」飞书接口读不到，所以状态仍按流水推断（与页面原有逻辑一致）
  - 照片不通过接口同步，继续用本地 photos/ 目录
"""
import json
import os
import sys
import time
import threading
import urllib.request
import urllib.error
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "feishu_config.json")
API = "https://open.feishu.cn/open-apis"
PORT = int(os.environ.get("PORT", "8765"))

_lock = threading.Lock()
_token_cache = {"value": None, "expire": 0}


def load_config():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            cfg = json.load(f)
    except FileNotFoundError:
        return None
    required = ["app_id", "app_secret", "spreadsheet_token"]
    if any(not cfg.get(k) for k in required):
        return None
    cfg.setdefault("sheet_name", "工作表 1")
    cfg.setdefault("first_data_row", 3)
    cfg.setdefault("last_data_row", 53)
    return cfg


def tenant_token(cfg):
    with _lock:
        if _token_cache["value"] and time.time() < _token_cache["expire"]:
            return _token_cache["value"]
        payload = json.dumps({"app_id": cfg["app_id"], "app_secret": cfg["app_secret"]}).encode()
        req = urllib.request.Request(
            API + "/auth/v3/tenant_access_token/internal",
            data=payload,
            headers={"Content-Type": "application/json; charset=utf-8"},
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.load(resp)
        if data.get("code") != 0:
            raise RuntimeError("飞书鉴权失败: %s" % data)
        _token_cache["value"] = data["tenant_access_token"]
        _token_cache["expire"] = time.time() + int(data.get("expire", 7200)) - 120
        return _token_cache["value"]


def feishu(cfg, method, path, payload=None):
    body = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        API + path,
        data=body,
        method=method,
        headers={
            "Authorization": "Bearer " + tenant_token(cfg),
            "Content-Type": "application/json; charset=utf-8",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return json.load(resp)
    except urllib.error.HTTPError as e:
        return {"error": e.read().decode("utf-8", "ignore"), "status": e.code}


def read_sheet(cfg):
    rng = "%s!A%d:D%d" % (cfg["sheet_name"], cfg["first_data_row"], cfg["last_data_row"])
    data = feishu(cfg, "GET", "/sheets/v2/spreadsheets/%s/values/%s" % (cfg["spreadsheet_token"], urllib_quote(rng)))
    if data.get("code") not in (0, None) or "data" not in data:
        return {"ok": False, "error": data}
    rows = data["data"].get("valueRange", {}).get("values", [])
    try:
        import build_from_xlsx as bfx  # 复用已有的流水解析逻辑
    except Exception:
        bfx = None
    devices = []
    for i, row in enumerate(rows):
        name = str((row[0] if row else "") or "").strip()
        log = str((row[3] if len(row) > 3 else "") or "")
        item = {"idx": i, "id": "D%02d" % (i + 1), "name": name, "log": log}
        if bfx:
            events = bfx.parse_events(log)
            item["events"] = events
            item["status"] = bfx.inferred_status(events)
        devices.append(item)
    return {"ok": True, "devices": devices}


def urllib_quote(s):
    from urllib.parse import quote
    return quote(s, safe="!$&'()*+,;=:@~/?")


def append_log(cfg, idx, text):
    row = cfg["first_data_row"] + idx
    cell = "%s!D%d" % (cfg["sheet_name"], row)
    current = feishu(cfg, "GET", "/sheets/v2/spreadsheets/%s/values/%s" % (cfg["spreadsheet_token"], urllib_quote(cell)))
    old = ""
    try:
        old = current["data"]["valueRange"]["values"][0][0] or ""
    except Exception:
        old = ""
    new_value = (old.rstrip("\n") + "\n" + text).strip("\n")
    payload = {"valueRange": {"range": cell, "values": [[new_value]]}}
    return feishu(cfg, "POST", "/sheets/v2/spreadsheets/%s/values_batch_update" % cfg["spreadsheet_token"], payload)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=HERE, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("[web] " + (fmt % args) + "\n")

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        cfg = load_config()
        if path == "/api/health":
            return self._json({"ok": True, "configured": bool(cfg)})
        if path == "/api/sync":
            if not cfg:
                return self._json({"ok": False, "error": "未配置 feishu_config.json"}, 400)
            try:
                return self._json({"ok": True, **read_sheet(cfg)})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        cfg = load_config()
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            payload = json.loads(raw or b"{}")
        except Exception:
            payload = {}
        if path == "/api/record":
            if not cfg:
                return self._json({"ok": False, "error": "未配置"}, 400)
            try:
                idx = int(payload.get("idx"))
                text = str(payload.get("text") or "").strip()
                if not text:
                    return self._json({"ok": False, "error": "内容为空"}, 400)
                res = append_log(cfg, idx, text)
                ok = res.get("code") in (0, None) and not res.get("error")
                return self._json({"ok": ok, "result": res})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        return self._json({"ok": False, "error": "not found"}, 404)


if __name__ == "__main__":
    cfg = load_config()
    print("=" * 50)
    print("移动硬盘台账 · 本地服务")
    print("地址: http://127.0.0.1:%d" % PORT)
    print("飞书配置: %s" % ("已加载" if cfg else "未配置（feishu_config.json 缺失或不完整）"))
    print("=" * 50)
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
