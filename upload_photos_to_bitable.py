#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把硬盘照片上传到多维表格「设备」表的附件字段，并建立画册视图。"""
import json
import os
import urllib.request
import urllib.error

APP = "Ymnlb6Cfyaoxkns7E8fc4UqTnWg"
DEV_TABLE = "tblJzL4kifUe7UqS"
API = "https://open.feishu.cn/open-apis"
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
                                 headers={"Authorization": "Bearer " + TOK, "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"http": e.code}


def upload(path, name):
    boundary = "----dshboundary" + str(os.getpid())
    data = open(path, "rb").read()

    def field(k, v):
        return (f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n").encode()

    body = b""
    body += field("file_name", name)
    body += field("parent_type", "bitable_file")
    body += field("parent_node", APP)
    body += field("size", len(data))
    body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
             f"Content-Type: image/jpeg\r\n\r\n").encode()
    body += data + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(API + "/drive/v1/medias/upload_all", data=body,
                                 headers={"Authorization": "Bearer " + TOK,
                                          "Content-Type": "multipart/form-data; boundary=" + boundary})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"http": e.code}


def main():
    # 1. 确保附件字段存在
    fields = call("GET", f"/bitable/v1/apps/{APP}/tables/{DEV_TABLE}/fields?page_size=50")
    names = [f["field_name"] for f in fields.get("data", {}).get("items", [])]
    if "照片" not in names:
        r = call("POST", f"/bitable/v1/apps/{APP}/tables/{DEV_TABLE}/fields", {"field_name": "照片", "type": 17})
        print("添加照片字段:", r.get("code"), r.get("msg"))

    # 2. 记录映射 台账ID -> record_id
    mapping = {}
    page = None
    while True:
        p = f"/bitable/v1/apps/{APP}/tables/{DEV_TABLE}/records?page_size=500"
        if page:
            p += "&page_token=" + page
        r = call("GET", p)
        if r.get("code") != 0:
            print("读取记录失败:", r)
            return
        for item in r["data"].get("items", []):
            tid = item["fields"].get("台账ID")
            if isinstance(tid, list):
                tid = tid[0].get("text") if tid and isinstance(tid[0], dict) else tid
            if tid:
                mapping[str(tid)] = item["record_id"]
        if not r["data"].get("has_more"):
            break
        page = r["data"].get("page_token")
    print("记录数:", len(mapping))

    # 3. 上传照片
    data = json.load(open("drives.json", encoding="utf-8"))
    total_ok = 0
    for d in data["devices"]:
        rid = mapping.get(d["id"])
        if not rid:
            continue
        files = []
        for p in (d.get("photos") or []) + (d.get("serials") or []):
            src = p.get("src")
            if src and os.path.exists(src):
                files.append(src)
        if not files:
            continue
        tokens = []
        for src in files:
            up = upload(src, os.path.basename(src))
            if up.get("code") == 0:
                tokens.append({"file_token": up["data"]["file_token"]})
            else:
                print("  上传失败:", src, up.get("code"), up.get("msg"))
        if tokens:
            r = call("PUT", f"/bitable/v1/apps/{APP}/tables/{DEV_TABLE}/records/{rid}",
                     {"fields": {"照片": tokens}})
            if r.get("code") == 0:
                total_ok += len(tokens)
            else:
                print("  附件写入失败:", d["id"], r.get("code"), r.get("msg"))
        print(f"  {d['id']}: {len(tokens)} 张")
    print("累计上传:", total_ok)

    # 4. 建画册视图
    views = call("GET", f"/bitable/v1/apps/{APP}/tables/{DEV_TABLE}/views?page_size=20")
    vnames = [v["view_name"] for v in views.get("data", {}).get("items", [])]
    if "卡片台账" not in vnames:
        r = call("POST", f"/bitable/v1/apps/{APP}/tables/{DEV_TABLE}/views",
                 {"view_name": "卡片台账", "view_type": "gallery"})
        print("建画册视图:", r.get("code"), r.get("msg"))


if __name__ == "__main__":
    main()
