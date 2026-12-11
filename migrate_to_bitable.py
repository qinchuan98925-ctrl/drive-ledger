#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 drives.json 里的台账数据迁移到飞书多维表格（应用自建）。"""
import json
import urllib.request
import urllib.error

APP = "Ymnlb6Cfyaoxkns7E8fc4UqTnWg"
API = "https://open.feishu.cn/open-apis"
ACTION_LABEL = {"IN": "入库", "OUT": "出库", "LOST": "永久出库", "CHECK": "检查在库",
                "PERM_OUT": "永久出库", "UNKNOWN": "记录"}

cfg = json.load(open("feishu_config.json"))


def token():
    req = urllib.request.Request(API + "/auth/v3/tenant_access_token/internal",
                                 data=json.dumps({"app_id": cfg["app_id"], "app_secret": cfg["app_secret"]}).encode(),
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req) as r:
        return json.load(r)["tenant_access_token"]


TOK = token()


def call(method, path, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(API + path, data=data, method=method,
                                 headers={"Authorization": "Bearer " + TOK,
                                          "Content-Type": "application/json; charset=utf-8"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"http": e.code}


def create_table(name, fields):
    body = {"table": {"name": name, "default_view_name": "全部", "fields": fields}}
    return call("POST", "/bitable/v1/apps/%s/tables" % APP, body)


def main():
    tables = call("GET", "/bitable/v1/apps/%s/tables" % APP)
    existing = {t["name"]: t["table_id"] for t in tables.get("data", {}).get("items", [])}
    print("现有表:", existing)

    dev_fields = [
        {"field_name": "台账ID", "type": 1},
        {"field_name": "名称", "type": 1},
        {"field_name": "品牌", "type": 1},
        {"field_name": "类型", "type": 3, "property": {"options": [{"name": "SSD 固态硬盘"}, {"name": "HDD 机械硬盘"}]}},
        {"field_name": "容量", "type": 1},
        {"field_name": "编号", "type": 1},
        {"field_name": "序列号", "type": 1},
        {"field_name": "状态", "type": 3, "property": {"options": [{"name": x} for x in ["在库", "使用中", "客户", "暂时找不到", "永久出库", "待确认"]]}},
        {"field_name": "客户资产", "type": 7},
        {"field_name": "来源", "type": 3, "property": {"options": [{"name": "原始台账"}, {"name": "新增"}]}},
    ]
    rec_fields = [
        {"field_name": "设备ID", "type": 1},
        {"field_name": "设备名称", "type": 1},
        {"field_name": "日期", "type": 1},
        {"field_name": "动作", "type": 3, "property": {"options": [{"name": x} for x in ["入库", "出库", "检查在库", "永久出库", "记录"]]}},
        {"field_name": "经办人", "type": 1},
        {"field_name": "去向/项目", "type": 1},
        {"field_name": "备注", "type": 1},
    ]

    dev_table = existing.get("设备")
    if not dev_table:
        r = create_table("设备", dev_fields)
        print("建设备表:", r.get("code"), r.get("msg"))
        dev_table = r["data"]["table_id"] if r.get("code") == 0 else None
    rec_table = existing.get("流水")
    if not rec_table:
        r = create_table("流水", rec_fields)
        print("建流水表:", r.get("code"), r.get("msg"))
        rec_table = r["data"]["table_id"] if r.get("code") == 0 else None

    print("设备表:", dev_table, "| 流水表:", rec_table)
    if not dev_table or not rec_table:
        return

    data = json.load(open("drives.json", encoding="utf-8"))

    # 设备记录
    dev_records = []
    rec_records = []
    for d in data["devices"]:
        dev_records.append({"fields": {
            "台账ID": d["id"],
            "名称": d.get("nameCn") or d.get("nameEn") or "",
            "品牌": d.get("brand", ""),
            "类型": d.get("kind", ""),
            "容量": (d.get("capacity") or {}).get("label", ""),
            "编号": "",
            "序列号": d.get("serial", ""),
            "状态": d.get("status", "在库"),
            "客户资产": bool(d.get("clientOwned")),
            "来源": "原始台账",
        }})
        for e in d.get("events", []):
            rec_records.append({"fields": {
                "设备ID": d["id"],
                "设备名称": d.get("nameCn") or "",
                "日期": e.get("date") or "",
                "动作": ACTION_LABEL.get(e.get("action"), "记录"),
                "经办人": e.get("person") or "",
                "去向/项目": e.get("target") or e.get("project") or "",
                "备注": e.get("note") or "",
            }})

    def batch(table, records):
        ok = 0
        for i in range(0, len(records), 400):
            chunk = records[i:i + 400]
            r = call("POST", "/bitable/v1/apps/%s/tables/%s/records/batch_create" % (APP, table), {"records": chunk})
            if r.get("code") == 0:
                ok += len(chunk)
            else:
                print("  批次失败:", r.get("code"), r.get("msg"))
        return ok

    print("写入设备:", batch(dev_table, dev_records), "/", len(dev_records))
    print("写入流水:", batch(rec_table, rec_records), "/", len(rec_records))

    # 删除默认空表
    default_id = existing.get("数据表")
    if default_id:
        r = call("DELETE", "/bitable/v1/apps/%s/tables/%s" % (APP, default_id))
        print("删除默认表:", r.get("code"))

    print("多维表格地址: https://supremecreative.feishu.cn/base/%s" % APP)


if __name__ == "__main__":
    main()
