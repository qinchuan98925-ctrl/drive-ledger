#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从飞书导出的 xlsx 重建台账数据 + 抽取照片。

相比 CSV，xlsx 保留了：
  1. 「状态」列的单元格底色（灰=永久出库 / 红=使用中 / 黄=找不到 / 粉=客户 / 无底色=在库）
  2. 「序列号」列里的序列号贴纸照片（C 列）
  3. 「照片」列里的硬盘实物照片（E 列）

产物：
  drives.json / drives.js —— 结构化数据（含状态、流水、照片路径）
  photos/                  —— 原图
  photos/thumbs/           —— 卡片缩略图
"""
import io, json, os, re, unicodedata

import openpyxl
from PIL import Image as PILImage
from PIL import ImageOps

import build_drives as bp  # 复用 CSV 版里已验证过的解析函数

XLSX = "drives_source.xlsx"
PHOTO_DIR = "photos"
THUMB_DIR = "photos/thumbs"
OUT_JSON = "drives.json"
OUT_JS = "drives.js"

# 飞书单元格底色 -> 状态（无底色 openpyxl 读成 FFFFFFFF）
# 灰色原先代表「离家出走」，现按业务统一改称「永久出库」
FILL_STATUS = {
    "FFFFFFFF": "在库",        # 无底色
    "FF8F959E": "永久出库",    # 灰（原「离家出走」）
    "FFF54A45": "使用中",      # 红
    "FFF57AC0": "客户",        # 粉
    "FFFFFF00": "暂时找不到",  # 黄（防御，本期数据里没有）
}

COLOR_LEGEND = {"灰": "永久出库", "红": "使用中", "黄": "暂时找不到", "粉": "客户", "无底色": "在库"}


def norm(s):
    return unicodedata.normalize("NFKC", s or "").strip()


def save_image(data, path, thumb_path, max_thumb=340, quality=92):
    """统一转成 JPEG：自动纠正 EXIF 朝向，把 iPhone 的 MPO(双图) 压成单张，保证浏览器一定能显示。"""
    im = ImageOps.exif_transpose(PILImage.open(io.BytesIO(data)))
    im = im.convert("RGB")
    path = os.path.splitext(path)[0] + ".jpg"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    im.save(path, "JPEG", quality=quality, optimize=True)
    th = im.copy()
    th.thumbnail((max_thumb, max_thumb))
    os.makedirs(os.path.dirname(thumb_path), exist_ok=True)
    th.save(thumb_path, "JPEG", quality=85)
    return path


def parse_events(log):
    events = []
    for raw in (log or "").split("\n"):
        line = norm(raw)
        if not line:
            continue
        date = bp.parse_date(line)
        act, kw = bp.parse_action(line)
        person, target = bp.parse_people(line)
        events.append({
            "date": date,
            "action": act,
            "keyword": kw,
            "person": person,
            "target": target,
            "project": bp.clean_project(line, date, kw, person, target),
            "note": line,
        })
    last_date = None
    for e in events:
        if e["date"]:
            last_date = e["date"]
        e["sortKey"] = last_date or "0000-00-00"
    return events


def inferred_status(events):
    if not events:
        return "在库"
    last = events[-1]
    if last["action"] == "LOST":
        # 「离家出走」已并入「永久出库」
        return "暂时找不到" if ("找不到" in last["note"] or "不在库" in last["note"]) else "永久出库"
    return {"IN": "在库", "CHECK": "在库", "OUT": "使用中", "PERM_OUT": "永久出库"}.get(last["action"], "待确认")


def main():
    wb = openpyxl.load_workbook(XLSX, data_only=False)
    ws = wb["工作表 1"]

    # 抽取全部图片，按 (0基行, 0基列) 归类；BytesIO 里是原图原始字节
    images = {}
    for im in ws._images:
        fr = im.anchor._from
        data = im.ref.getvalue() if hasattr(im.ref, "getvalue") else None
        if data is None:
            data = im._data()
        images.setdefault((fr.row, fr.col), []).append(data)

    # 标题区那张（A1，浅蓝底）当作 logo 单独存，不进设备
    logo = images.get((0, 0), [])
    if logo:
        save_image(logo[0], f"{PHOTO_DIR}/_logo.jpg", f"{THUMB_DIR}/_logo.jpg")
        del images[(0, 0)]

    devices = []
    for r in range(3, ws.max_row + 1):
        a, b, c, d = (ws.cell(r, col).value for col in (1, 2, 3, 4))
        if not a and not b:
            continue
        en, cn, serial = norm(a), norm(b), norm(c)
        if "豆包" in en or "AI 生成" in en or en.startswith(("（注", "(注")):
            continue

        # 中文名补编号（英文名里的 08#/13# 中文名常缺）
        cn2 = re.sub(r"\s+", " ", cn).strip()
        m = re.search(r"(\d+#)\s*$", en)
        if m and "#" not in cn2:
            cn2 = f"{cn2} {m.group(1)}".strip()

        # 状态底色
        fill = ws.cell(r, 4).fill
        rgb = (fill.fgColor.rgb if fill and fill.patternType else "FFFFFFFF") or "FFFFFFFF"
        rgb = str(rgb).upper()
        sheet_status = FILL_STATUS.get(rgb, "待确认")

        # 解析流水
        events = parse_events(d)

        # 照片 / 序列号照片
        did = f"D{r - 2:02d}"
        photos, serials = [], []
        for i, data in enumerate(images.get((r - 1, 4), []), 1):
            src = save_image(data, f"{PHOTO_DIR}/{did}_p{i}.jpg", f"{THUMB_DIR}/{did}_p{i}.jpg")
            photos.append({"src": src, "thumb": f"{THUMB_DIR}/{did}_p{i}.jpg"})
        for i, data in enumerate(images.get((r - 1, 2), []), 1):
            src = save_image(data, f"{PHOTO_DIR}/{did}_s{i}.jpg", f"{THUMB_DIR}/{did}_s{i}.jpg")
            serials.append({"src": src, "thumb": f"{THUMB_DIR}/{did}_s{i}.jpg"})

        joined = " ".join(e["note"] for e in events)
        client_owned = (rgb == "FFF57AC0") or ("客户" in joined and ("还给" in joined or "客户的" in joined))

        dev = {
            "id": did,
            "nameEn": en,
            "nameCn": cn2,
            "serial": serial,
            "brand": bp.parse_brand(en, cn)[0],
            "kind": bp.parse_kind(en, cn),
            "capacity": bp.parse_capacity(en, cn),
            "status": sheet_status,
            "sheetStatus": sheet_status,
            "inferredStatus": inferred_status(events),
            "clientOwned": client_owned,
            "fill": rgb,
            "photos": photos,
            "serials": serials,
            "events": events,
        }
        devices.append(dev)

    meta = {
        "source": "Geek Dept_移动硬盘使用情况.xlsx",
        "generatedFrom": XLSX,
        "legend": COLOR_LEGEND,
        "note": "状态取自 xlsx「状态」列单元格底色（权威）；流水按时间线解析。照片来自「序列号」「照片」两列。",
    }
    payload = {"meta": meta, "devices": devices}
    json.dump(payload, open(OUT_JSON, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    with open(OUT_JS, "w", encoding="utf-8") as f:
        f.write("/* 由 build_from_xlsx.py 生成，请勿手改 */\nwindow.DRIVE_DATA = ")
        json.dump(payload, f, ensure_ascii=False)
        f.write(";\n")

    from collections import Counter
    n_photo = sum(len(x["photos"]) for x in devices)
    n_serial = sum(len(x["serials"]) for x in devices)
    print(f"设备 {len(devices)} 台，流水 {sum(len(x['events']) for x in devices)} 条")
    print("状态分布:", dict(Counter(x["status"] for x in devices)))
    print(f"照片 {n_photo} 张，序列号照片 {n_serial} 张")
    print("缺照片:", [x["id"] for x in devices if not x["photos"]])
    print("缺序列号照:", [x["id"] for x in devices if not x["serials"]])
    diff = [(x["id"], x["status"], x["inferredStatus"]) for x in devices if x["status"] != x["inferredStatus"]]
    print(f"底色状态与流水推断不一致 {len(diff)} 台:")
    for i, s, t in diff:
        print(f"   {i} 底色={s} 流水推断={t}")


if __name__ == "__main__":
    main()
