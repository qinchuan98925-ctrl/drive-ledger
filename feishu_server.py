#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地后端：静态服务 + 飞书多维表格读写接口。

用法：
  1. 填好 feishu_config.json（见 feishu_config.example.json）
  2. python3 feishu_server.py
  3. 浏览器打开 http://127.0.0.1:8765

接口：
  GET  /api/health           -> {ok, configured}
  GET  /api/devices          -> {ok, devices:[...]}   设备 + 流水（来自多维表格）
  POST /api/record           -> 新增一条流水
  POST /api/code             -> 更新某台设备的贴盘编号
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
HOST = os.environ.get("HOST", "0.0.0.0")  # 0.0.0.0 = 允许同局域网访问

ACTION_LABEL = {"IN": "入库", "OUT": "出库", "LOST": "永久出库", "CHECK": "检查在库",
                "PERM_OUT": "永久出库", "UNKNOWN": "记录"}
LABEL_ACTION = {"入库": "IN", "出库": "OUT", "检查在库": "CHECK", "永久出库": "PERM_OUT", "记录": "UNKNOWN"}

_lock = threading.Lock()
_cache = {"token": None, "expire": 0}


def load_config():
    try:
        with open(CONFIG_PATH, encoding="utf-8") as f:
            cfg = json.load(f)
    except FileNotFoundError:
        return None
    for k in ("app_id", "app_secret", "bitable_app_token", "dev_table_id", "rec_table_id"):
        if not cfg.get(k):
            return None
    return cfg


def token(cfg):
    with _lock:
        if _cache["token"] and time.time() < _cache["expire"]:
            return _cache["token"]
        req = urllib.request.Request(
            API + "/auth/v3/tenant_access_token/internal",
            data=json.dumps({"app_id": cfg["app_id"], "app_secret": cfg["app_secret"]}).encode(),
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=15) as r:
            d = json.load(r)
        _cache["token"] = d["tenant_access_token"]
        _cache["expire"] = time.time() + int(d.get("expire", 7200)) - 120
        return _cache["token"]


def feishu(cfg, method, path, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(
        API + path, data=data, method=method,
        headers={"Authorization": "Bearer " + token(cfg),
                 "Content-Type": "application/json; charset=utf-8"},
    )
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"http": e.code}


def txt(v):
    if v is None:
        return ""
    if isinstance(v, str):
        return v
    if isinstance(v, list):
        return "".join(x.get("text", "") if isinstance(x, dict) else str(x) for x in v)
    if isinstance(v, dict):
        return v.get("text", "")
    return str(v)


def records(cfg, table):
    items, page = [], None
    while True:
        p = "/bitable/v1/apps/%s/tables/%s/records?page_size=500" % (cfg["bitable_app_token"], table)
        if page:
            p += "&page_token=" + page
        r = feishu(cfg, "GET", p)
        if r.get("code") != 0:
            raise RuntimeError(r)
        d = r["data"]
        items += d.get("items", [])
        if not d.get("has_more"):
            break
        page = d.get("page_token")
    return items


def list_devices(cfg):
    dev_rows = records(cfg, cfg["dev_table_id"])
    rec_rows = records(cfg, cfg["rec_table_id"])
    by_dev = {}
    for r in rec_rows:
        f = r["fields"]
        did = txt(f.get("设备ID"))
        by_dev.setdefault(did, []).append({
            "date": txt(f.get("日期")),
            "action": LABEL_ACTION.get(txt(f.get("动作")), "UNKNOWN"),
            "person": txt(f.get("经办人")),
            "target": txt(f.get("去向/项目")) or None,
            "project": None,
            "note": txt(f.get("备注")),
        })
    out = []
    for r in dev_rows:
        f = r["fields"]
        did = txt(f.get("台账ID"))
        out.append({
            "id": did,
            "name": txt(f.get("名称")),
            "brand": txt(f.get("品牌")),
            "kind": txt(f.get("类型")),
            "capacity": txt(f.get("容量")),
            "code": txt(f.get("编号")),
            "serial": txt(f.get("序列号")),
            "status": txt(f.get("状态")) or "在库",
            "clientOwned": bool(f.get("客户资产")),
            "events": sorted(by_dev.get(did, []), key=lambda e: e["date"] or "0000"),
        })
    return out


def find_device_record(cfg, device_id):
    for r in records(cfg, cfg["dev_table_id"]):
        if txt(r["fields"].get("台账ID")) == device_id:
            return r
    return None


STATUS_BY_ACTION = {"IN": "在库", "CHECK": "在库", "OUT": "使用中", "PERM_OUT": "永久出库", "LOST": "永久出库"}


def add_record(cfg, body):
    dev = find_device_record(cfg, body.get("deviceId", ""))
    name = txt(dev["fields"].get("名称")) if dev else ""
    action = body.get("action", "OUT")
    label = ACTION_LABEL.get(action, "记录")
    note = (body.get("note") or "").strip()
    if not note:
        note = " ".join(x for x in [
            body.get("date", ""), label, body.get("target") or "",
            ("经办人 " + body["person"]) if body.get("person") else "",
        ] if x)
    fields = {
        "设备ID": body.get("deviceId", ""),
        "设备名称": name,
        "日期": body.get("date", ""),
        "动作": label,
        "经办人": body.get("person") or "",
        "去向/项目": body.get("target") or "",
        "备注": note,
    }
    r = feishu(cfg, "POST", "/bitable/v1/apps/%s/tables/%s/records" % (cfg["bitable_app_token"], cfg["rec_table_id"]),
               {"fields": fields})
    # 同步更新设备当前状态
    if r.get("code") == 0 and dev and action in STATUS_BY_ACTION:
        feishu(cfg, "PUT", "/bitable/v1/apps/%s/tables/%s/records/%s" % (
            cfg["bitable_app_token"], cfg["dev_table_id"], dev["record_id"]),
            {"fields": {"状态": STATUS_BY_ACTION[action]}})
    return r


def set_field(cfg, device_id, fields):
    rec = find_device_record(cfg, device_id)
    if not rec:
        return {"code": -1, "msg": "device not found"}
    return feishu(cfg, "PUT", "/bitable/v1/apps/%s/tables/%s/records/%s" % (
        cfg["bitable_app_token"], cfg["dev_table_id"], rec["record_id"]),
        {"fields": fields})


def set_code(cfg, body):
    return set_field(cfg, body.get("deviceId", ""), {"编号": body.get("code", "")})


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=HERE, **kwargs)

    def log_message(self, fmt, *args):
        sys.stderr.write("[web] " + (fmt % args) + "\n")

    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            return self._json({"ok": True, "configured": bool(load_config())})
        if path == "/api/devices":
            cfg = load_config()
            if not cfg:
                return self._json({"ok": False, "error": "未配置 feishu_config.json"}, 400)
            try:
                return self._json({"ok": True, "devices": list_devices(cfg)})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        cfg = load_config()
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(length) if length else b"{}"
        try:
            body = json.loads(raw or b"{}")
        except Exception:
            body = {}
        if path == "/api/record":
            if not cfg:
                return self._json({"ok": False, "error": "未配置"}, 400)
            try:
                r = add_record(cfg, body)
                return self._json({"ok": r.get("code") == 0, "result": r})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        if path == "/api/code":
            if not cfg:
                return self._json({"ok": False, "error": "未配置"}, 400)
            try:
                r = set_code(cfg, body)
                return self._json({"ok": r.get("code") == 0, "result": r})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        if path == "/api/status":
            if not cfg:
                return self._json({"ok": False, "error": "未配置"}, 400)
            try:
                r = set_field(cfg, body.get("deviceId", ""), {"状态": body.get("status", "")})
                return self._json({"ok": r.get("code") == 0, "result": r})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        if path == "/api/client":
            if not cfg:
                return self._json({"ok": False, "error": "未配置"}, 400)
            try:
                r = set_field(cfg, body.get("deviceId", ""), {"客户资产": bool(body.get("clientOwned"))})
                return self._json({"ok": r.get("code") == 0, "result": r})
            except Exception as e:
                return self._json({"ok": False, "error": str(e)}, 500)
        return self._json({"ok": False, "error": "not found"}, 404)


def local_ip():
    import socket
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("8.8.8.8", 80))
        return s.getsockname()[0]
    except Exception:
        return "127.0.0.1"
    finally:
        s.close()


if __name__ == "__main__":
    cfg = load_config()
    print("=" * 52)
    print("移动硬盘台账 · 本地服务")
    print("本机地址:  http://127.0.0.1:%d" % PORT)
    print("局域网地址: http://%s:%d  <- 同事用这个" % (local_ip(), PORT))
    print("飞书多维表格: %s" % ("已配置" if cfg else "未配置（feishu_config.json）"))
    print("=" * 52)
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()
