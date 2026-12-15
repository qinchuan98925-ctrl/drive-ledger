#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从飞书多维表格导出数据快照到 backups/data/，保留最近 30 份。

可直接运行，也可以交给 launchd / cron 定时执行：
    python3 backup_data.py
"""
import json
import os
import time
import urllib.request
import urllib.parse
import urllib.error

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG = os.path.join(HERE, "feishu_config.json")
OUTDIR = os.environ.get("BACKUP_DIR") or os.path.join(HERE, "backups", "data")
KEEP = 30
API = "https://open.feishu.cn/open-apis"

LABEL_ACTION = {"入库": "IN", "出库": "OUT", "检查在库": "CHECK", "永久出库": "PERM_OUT", "记录": "UNKNOWN"}


def load_config():
    if os.path.exists(CONFIG):
        with open(CONFIG, encoding="utf-8") as f:
            return json.load(f)
    # GitHub Actions 等环境用环境变量
    return {
        "app_id": os.environ.get("FEISHU_APP_ID", ""),
        "app_secret": os.environ.get("FEISHU_APP_SECRET", ""),
        "bitable_app_token": os.environ.get("BITABLE_APP_TOKEN", ""),
        "dev_table_id": os.environ.get("DEV_TABLE_ID", ""),
        "rec_table_id": os.environ.get("REC_TABLE_ID", ""),
    }


def token(cfg):
    req = urllib.request.Request(
        API + "/auth/v3/tenant_access_token/internal",
        data=json.dumps({"app_id": cfg["app_id"], "app_secret": cfg["app_secret"]}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.load(r)["tenant_access_token"]


def fs(cfg, tok, path):
    req = urllib.request.Request(API + path, headers={"Authorization": "Bearer " + tok})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def records(cfg, tok, table):
    app = cfg["bitable_app_token"]
    items, page = [], None
    while True:
        p = "/bitable/v1/apps/%s/tables/%s/records?page_size=500" % (app, table)
        if page:
            p += "&page_token=" + urllib.parse.quote(page)
        d = fs(cfg, tok, p)
        if d.get("code") != 0:
            raise RuntimeError(d)
        items += d["data"].get("items", [])
        if not d["data"].get("has_more"):
            break
        page = d["data"].get("page_token")
    return items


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


def main():
    cfg = load_config()
    tok = token(cfg)
    dev_rows = records(cfg, tok, cfg["dev_table_id"])
    rec_rows = records(cfg, tok, cfg["rec_table_id"])

    by_dev = {}
    for r in rec_rows:
        f = r["fields"]
        by_dev.setdefault(txt(f.get("设备ID")), []).append({
            "date": txt(f.get("日期")),
            "action": LABEL_ACTION.get(txt(f.get("动作")), "UNKNOWN"),
            "person": txt(f.get("经办人")) or None,
            "target": txt(f.get("去向/项目")) or None,
            "note": txt(f.get("备注")),
        })

    devices = []
    for r in dev_rows:
        f = r["fields"]
        did = txt(f.get("台账ID"))
        devices.append({
            "id": did,
            "name": txt(f.get("名称")),
            "brand": txt(f.get("品牌")),
            "kind": txt(f.get("类型")),
            "capacity": txt(f.get("容量")),
            "code": txt(f.get("编号")),
            "serial": txt(f.get("序列号")),
            "status": txt(f.get("状态")) or "在库",
            "clientOwned": bool(f.get("客户资产")),
            "events": sorted(by_dev.get(did, []), key=lambda e: e["date"] or ""),
        })

    os.makedirs(OUTDIR, exist_ok=True)
    name = time.strftime("%Y%m%d_%H%M") + ".json"
    payload = {"generated_at": time.strftime("%Y-%m-%d %H:%M:%S"), "devices": devices}
    with open(os.path.join(OUTDIR, name), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=1)

    files = sorted(os.listdir(OUTDIR))
    for old in files[:-KEEP]:
        os.remove(os.path.join(OUTDIR, old))

    print("%s 备份完成：%d 台设备 / %d 条流水 -> backups/data/%s" % (
        time.strftime("%Y-%m-%d %H:%M"), len(devices), sum(len(d["events"]) for d in devices), name))


if __name__ == "__main__":
    main()
