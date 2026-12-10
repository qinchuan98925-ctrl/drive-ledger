#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把飞书导出的《Geek Dept_移动硬盘使用情况》CSV 解析成结构化 JSON。

CSV 结构：A=Portable storage device（英文名） B=移动硬盘（中文名） C=序列号
         D=状态（一格里用换行堆叠的全部出入库流水）
飞书表格里状态是用单元格底色表示的（灰=离家出走/红=使用中/黄=暂时找不到/粉=客户的），
CSV 导出会丢颜色，所以这里按最后一条流水推断状态，并在 UI 里允许人工纠正。
"""
import csv, json, re, sys, unicodedata

SRC = "drives_raw.csv"
OUT = "drives.json"

COLOR_LEGEND = {
    "灰": "离家出走",
    "红": "使用中",
    "黄": "暂时找不到",
    "粉": "客户",
}

def norm(s):
    return unicodedata.normalize("NFKC", s or "").strip()

def parse_date(line):
    """支持 20250531 / 20261026 以及手误多打一个 0 的 202500721、202600512。"""
    m = re.match(r"^(\d{6,9})", line)
    if not m:
        return None
    d = m.group(1)
    y = d[:4]
    rest = d[4:]
    if len(rest) == 4:
        mo, dd = rest[:2], rest[2:]
    elif len(rest) == 5:  # 多打了一个 0：04226 -> 04-22，00721 -> 07-21
        if 1 <= int(rest[:2]) <= 12 and 1 <= int(rest[2:4]) <= 31:
            mo, dd = rest[:2], rest[2:4]
        else:
            mo, dd = rest[1:3], rest[3:]
    elif len(rest) == 2:  # 只有年月
        mo, dd = rest, "01"
    else:
        return None
    try:
        if not (1 <= int(mo) <= 12 and 1 <= int(dd) <= 31):
            return None
        return f"{y}-{mo}-{dd}"
    except ValueError:
        return None

ACTION_RULES = [
    ("OUT", ["还在使用中"]),
    ("PERM_OUT", ["永久出库", "永久"]),
    ("LOST", ["离家出走", "找不到", "不在库"]),
    ("CHECK", ["检查在库", "检查"]),
    ("IN", ["入库", "入庫", "还回", "还库", "回家了", "回家", "归还", "送回", "返库", "重新入库"]),
    ("OUT", ["出库", "出庫", "送出", "借出", "出给", "拿走"]),
]

def parse_action(line):
    for act, kws in ACTION_RULES:
        for kw in kws:
            if kw in line:
                return act, kw
    return "UNKNOWN", None

BRANDS = [
    ("Crucial 英睿达", ["crucial", "英睿达"]),
    ("Samsung 三星", ["samsung", "三星"]),
    ("LaCie 莱斯", ["lacie", "莱斯"]),
    ("WD 西数", ["wd", "西数", "western"]),
    ("Seagate 希捷", ["seagate", "希捷"]),
    ("BGNing", ["bgning"]),
]

def parse_brand(*names):
    text = " ".join(names).lower()
    for brand, kws in BRANDS:
        for kw in kws:
            if kw in text:
                return brand, kw
    return "其他", None

def parse_capacity(*names):
    text = " ".join(norm(n) for n in names)
    m = re.search(r"(\d+(?:\.\d+)?)\s*(TB|T|GB|G)", text, re.I)
    if not m:
        return None
    num, unit = float(m.group(1)), m.group(2).upper()
    gb = num * 1024 if unit.startswith("T") else num
    return {"label": f"{int(num) if num == int(num) else num}{'TB' if gb >= 1024 else 'GB'}", "gb": int(gb)}

def parse_kind(*names):
    text = " ".join(norm(n) for n in names).upper()
    if "HDD" in text or "机械" in text:
        return "HDD 机械硬盘"
    if "SSD" in text or "固态" in text or "SHIELD" in text or " T7" in text or " T5" in text or "X9" in text:
        return "SSD 固态硬盘"
    return "未知"

TO_RE = re.compile(r"(?<![A-Za-z])to(?![A-Za-z])\s*(.+)", re.I)
PERSON_RE = re.compile(r"经办人\s*[：:]?\s*([^\s，,。;；（(]+)")

def split_to(line):
    """把 '... to 卡姐 经办人 志荣' 拆成 (before, target)。"""
    m = TO_RE.search(line)
    if not m:
        return line, None
    target = PERSON_RE.sub("", m.group(1))
    target = re.sub(r"\s+", " ", target).strip(" ，,。;；-")
    return line[: m.start()], (target or None)

def parse_people(line):
    before, _ = split_to(line)
    m = PERSON_RE.search(before)
    person = m.group(1) if m else None
    _, target = split_to(line)
    return person, target

def clean_project(line, date, kw, person, target):
    s = line
    if date:
        s = s[len(date) - len(date):]
        s = re.sub(r"^\d{6,8}\s*", "", s)
    s = re.sub(r"经办人\s*[：:]?\s*[^\s，,。;；]+", "", s)
    s = re.sub(r"\bto\s+[^，,]+", "", s)
    s = s.replace(kw or "", " ")
    s = re.sub(r"\s+", " ", s).strip(" ，,。;；-")
    return s or None

def main():
    rows = list(csv.reader(open(SRC, encoding="utf-8-sig")))
    devices, warnings = [], []
    for i, row in enumerate(rows):
        row = (row + [""] * 6)[:6]
        en, cn, serial, log = norm(row[0]), norm(row[1]), norm(row[2]), row[3]
        if i < 2 or not en or en.startswith(("（注", "(注")) or "豆包" in en or "AI 生成" in en:
            continue
        # 归一化名称里的多余空格；中文名若缺了英文名里的“08#/13#”这类编号，补上以便区分同名设备
        cn = re.sub(r"\s+", " ", cn).strip()
        m = re.search(r"(\d+#)\s*$", en)
        if m and "#" not in cn:
            cn = f"{cn} {m.group(1)}".strip()
        events = []
        for raw in log.split("\n"):
            line = norm(raw)
            if not line:
                continue
            date = parse_date(line)
            act, kw = parse_action(line)
            person, target = parse_people(line)
            events.append({
                "date": date,
                "action": act,
                "keyword": kw,
                "person": person,
                "target": target,
                "project": clean_project(line, date, kw, person, target),
                "note": line,
            })
            if act == "UNKNOWN":
                warnings.append(f"{en}: 无法识别动作 -> {line!r}")
            if not date:
                warnings.append(f"{en}: 无日期 -> {line!r}")
        # 保持原始先后顺序；缺日期的行沿用上一条日期，避免被打乱
        last_date = None
        for e in events:
            if e["date"]:
                last_date = e["date"]
            e["sortKey"] = last_date or "0000-00-00"
        cap = parse_capacity(en, cn)
        kind = parse_kind(en, cn)
        brand, _ = parse_brand(en, cn)
        dev = {
            "id": f"D{i-1:02d}",
            "nameEn": en,
            "nameCn": cn,
            "serial": serial,
            "brand": brand,
            "kind": kind,
            "capacity": cap,
            "events": events,
        }
        devices.append(dev)

    # 状态推断
    for d in devices:
        ev = d["events"]
        last = ev[-1] if ev else None
        status = "在库"
        if last:
            a = last["action"]
            status = {
                "IN": "在库", "CHECK": "在库",
                "OUT": "使用中", "PERM_OUT": "永久出库",
                "LOST": "暂时找不到" if ("找不到" in last["note"] or "不在库" in last["note"]) else "离家出走",
                "UNKNOWN": "待确认",
            }[a]
        # 文本里明确写了要还给客户 / 客户资产
        joined = " ".join(e["note"] for e in ev)
        if "客户的" in joined or "要还给客户" in joined or "还给客户" in joined or "客户to" in joined:
            d["clientOwned"] = True
        d["status"] = status

    meta = {
        "source": "Geek Dept_移动硬盘使用情况 - 工作表 1.csv",
        "generatedFrom": SRC,
        "legend": COLOR_LEGEND,
        "note": "原始飞书表格用单元格底色表示状态，CSV 丢失颜色；status 字段为按最后一条流水推断，可在页面里手动改。",
    }
    payload = {"meta": meta, "devices": devices}
    json.dump(payload, open(OUT, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    # 供页面用 file:// 直接打开（不走 fetch，避免 CORS）
    with open("drives.js", "w", encoding="utf-8") as f:
        f.write("/* 由 build_drives.py 生成，请勿手改 */\nwindow.DRIVE_DATA = ")
        json.dump(payload, f, ensure_ascii=False)
        f.write(";\n")

    print(f"设备 {len(devices)} 台，流水 {sum(len(d['events']) for d in devices)} 条 -> {OUT}")
    from collections import Counter
    print("状态分布:", dict(Counter(d["status"] for d in devices)))
    print("动作分布:", dict(Counter(e["action"] for d in devices for e in d["events"])))
    print(f"待确认 {len(warnings)} 条")
    for w in warnings[:25]:
        print("  -", w)

if __name__ == "__main__":
    main()
