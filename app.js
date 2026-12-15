/* 移动硬盘借还台账 —— 纯前端，无依赖，file:// 直接打开可用 */
(function () {
  "use strict";

  const RAW = window.DRIVE_DATA;
  if (!RAW || !RAW.devices) {
    document.body.innerHTML = '<p style="padding:40px;font-family:system-ui">未找到数据：请确认 drives.js 与 index.html 在同一目录。</p>';
    return;
  }
  // 数据 = 原始台账 + 本机新增的硬盘（rebuildAll 时合并）
  let DEVICES = [];
  let ALL = [];

  /* ---------------- 状态 ---------------- */
  const STATUS = {
    "在库": { c: "var(--in)", bg: "rgba(47,107,79,.1)" },
    "使用中": { c: "var(--out)", bg: "rgba(191,68,54,.1)" },
    "暂时找不到": { c: "var(--missing)", bg: "rgba(192,138,28,.13)" },
    "客户": { c: "var(--client)", bg: "rgba(181,87,139,.12)" },
    "永久出库": { c: "var(--gone)", bg: "rgba(138,115,96,.13)" },
    "待确认": { c: "var(--unknown)", bg: "rgba(125,118,108,.1)" },
  };
  const STATUS_ORDER = ["在库", "使用中", "客户", "暂时找不到", "永久出库", "待确认"];
  const STAT_TILES = ["在库", "使用中", "客户", "永久出库", "暂时找不到"];
  const ACTION_STATUS = { IN: "在库", CHECK: "在库", OUT: "使用中", PERM_OUT: "永久出库" };
  const ACTION_LABEL = {
    IN: "入库", OUT: "出库", LOST: "永久出库", CHECK: "检查在库",
    PERM_OUT: "永久出库", UNKNOWN: "记录",
  };
  const ACTION_OPTIONS = [
    ["OUT", "出库 / 借出"], ["IN", "入库 / 归还"],
    ["CHECK", "检查在库"], ["PERM_OUT", "永久出库"],
  ];

  /* ---------------- 本地存储（新增流水 / 人工改状态 / 别名） ---------------- */
  const LS_KEY = "geek.drives.v1";
  let store = loadStore();
  function loadStore() {
    try {
      const s = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
      return { overrides: s.overrides || {}, events: s.events || {}, devices: s.devices || [] };
    } catch (e) {
      return { overrides: {}, events: {}, devices: [] };
    }
  }
  function saveStore() {
    try { localStorage.setItem(LS_KEY, JSON.stringify(store)); } catch (e) { /* 隐私模式忽略 */ }
  }
  const ov = (id) => store.overrides[id] || {};
  const customEvents = (id) => store.events[id] || [];
  // 是否通过本地后端连接了飞书多维表格（连上后数据以飞书为准）
  const SYNC = { on: false, map: null };
  const codeOf = (dev) => (SYNC.on ? (dev.code || "") : (ov(dev.id).code || "")).trim();

  /* ---------------- 小工具 ---------------- */
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
  const pad = (n) => String(n).padStart(2, "0");
  const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const daysBetween = (iso) => {
    if (!iso) return null;
    const t = Date.parse(iso + "T00:00:00");
    if (isNaN(t)) return null;
    return Math.max(0, Math.floor((Date.now() - t) / 86400000));
  };
  const fmtCn = (iso) => {
    if (!iso) return "—";
    const [y, m, d] = iso.split("-");
    return `${y}.${m}.${d}`;
  };

  function shortName(dev) {
    const alias = ov(dev.id).alias;
    if (alias) return alias;
    let s = dev.nameCn || dev.nameEn || dev.id;
    s = s.replace(/^(英睿达|三星|莱斯|西数|希捷|BGNing|Crucial|Samsung|LaCie|WD|Seagate)\s*/i, "")
      .replace(/\s+/g, " ")
      .trim();
    return s || dev.nameCn;
  }

  function eventsOf(dev) {
    if (SYNC.on) return (dev.events || []).slice();  // 飞书数据优先
    const base = (dev.events || []).map((e) => ({ ...e }));
    const list = base.concat(customEvents(dev.id));
    list.sort((a, b) => {
      const ka = a.date || a.sortKey || "0000", kb = b.date || b.sortKey || "0000";
      if (ka === kb) return 0;
      return ka < kb ? -1 : 1;
    });
    return list;
  }

  function actionStatus(e) {
    if (e.action === "LOST") return /找不到|不在库/.test(e.note || "") ? "暂时找不到" : "永久出库";
    return ACTION_STATUS[e.action] || "待确认";
  }

  function lastCustom(dev) {
    const c = customEvents(dev.id);
    if (!c.length) return null;
    return c.reduce((a, b) => {
      const ka = a.date || "0000", kb = b.date || "0000";
      if (ka === kb) return (b.ts || 0) > (a.ts || 0) ? b : a;
      return kb > ka ? b : a;
    });
  }

  function statusOf(dev) {
    if (SYNC.on) return dev.status || "在库";  // 飞书多维表格为准
    const forced = ov(dev.id).status;
    if (forced) return forced;
    const lc = lastCustom(dev);
    if (lc) return actionStatus(lc);   // 本机登记的最新一条优先
    if (dev.status) return dev.status; // 表格底色（权威）
    return dev.inferredStatus || "在库";
  }

  const isClientOwned = (dev) => !!(ov(dev.id).clientOwned ?? dev.clientOwned);

  function latestEvent(dev) {
    const evs = eventsOf(dev);
    return evs.length ? evs[evs.length - 1] : null;
  }

  function rowOf(dev) {
    const evs = eventsOf(dev);
    const last = evs.length ? evs[evs.length - 1] : null;
    const status = statusOf(dev);
    const days = status === "使用中" && last && last.date ? daysBetween(last.date) : null;
    return {
      dev, evs, last, status, days,
      name: shortName(dev),
      who: last ? (last.target || last.person || "") : "",
      proj: last ? (last.project || "") : "",
      lastDate: last ? (last.date || "") : "",
      events: evs.length,
      custom: customEvents(dev.id).length,
    };
  }

  /* ---------------- 状态 ---------------- */
  const state = {
    q: "", brand: "", kind: "", cap: "", status: "", person: "",
    client: false, sort: "recent", view: "cards",
  };

  /* 把原始数据 + 本机新增硬盘合并成 DEVICES，并重算派生行 */
  function rebuildAll() {
    DEVICES = RAW.devices.concat(store.devices || []).map((d, i) => ({ ...d, idx: i }));
    if (SYNC.on && SYNC.map) {
      DEVICES = DEVICES.map((d) => {
        const s = SYNC.map[d.id];
        if (!s) return d;
        return {
          ...d,
          status: s.status || d.status,
          inferredStatus: s.status || d.inferredStatus,
          code: s.code || "",
          serial: s.serial || d.serial,
          clientOwned: !!s.clientOwned,
          events: s.events || [],
        };
      });
    }
    ALL = DEVICES.map(rowOf);
  }

  function setView(v) {
    state.view = v;
    [...document.querySelectorAll("#viewSeg button")].forEach((b) => b.classList.toggle("on", b.getAttribute("data-view") === v));
  }

  /* ---------------- 飞书同步（有后端时才启用） ---------------- */
  async function refreshSync() {
    try {
      const d = await fetch("/api/devices").then((r) => r.json());
      if (!d.ok) return false;
      SYNC.map = {};
      d.devices.forEach((x) => { SYNC.map[x.id] = x; });
      rebuildAll();
      render();
      return true;
    } catch (e) {
      return false;
    }
  }

  async function initSync() {
    if (!/^https?:$/.test(location.protocol)) return;  // file:// 直接用静态数据
    try {
      const h = await fetch("/api/health").then((r) => r.json());
      if (!h.ok || !h.configured) return;
      SYNC.on = true;
      await refreshSync();
      render();
    } catch (e) {
      SYNC.on = false;  // 没有后端就保持静态
    }
  }

  async function postJSON(path, body) {
    try {
      return await fetch(path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }).then((r) => r.json());
    } catch (e) {
      return null;
    }
  }

  function filtered() {
    const q = state.q.trim().toLowerCase();
    let rows = ALL.filter((r) => {
      const d = r.dev;
      if (state.brand && d.brand !== state.brand) return false;
      if (state.kind && d.kind !== state.kind) return false;
      if (state.cap && (d.capacity ? d.capacity.label : "未知") !== state.cap) return false;
      if (state.status && r.status !== state.status) return false;
      if (state.client && !isClientOwned(d)) return false;
      if (state.person) {
        const hit = r.evs.some((e) => (e.person || "") === state.person || (e.target || "") === state.person);
        if (!hit) return false;
      }
      if (q) {
        const hay = [d.nameCn, d.nameEn, d.serial, d.brand, codeOf(d), r.name,
          ...r.evs.map((e) => [e.person, e.target, e.project, e.note].filter(Boolean).join(" "))].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const s = state.sort;
    rows.sort((a, b) => {
      if (s === "outdays") return (b.days ?? -1) - (a.days ?? -1);
      if (s === "events") return b.events - a.events;
      if (s === "brand") return (a.dev.brand + a.name).localeCompare(b.dev.brand + b.name, "zh");
      if (s === "capacity") return (b.dev.capacity?.gb || 0) - (a.dev.capacity?.gb || 0);
      if (s === "code") {
        const ca = codeOf(a.dev), cb = codeOf(b.dev);
        if (ca && cb) return ca.localeCompare(cb, "zh", { numeric: true });
        if (ca) return -1;   // 已贴编号的排前面
        if (cb) return 1;
        return a.dev.idx - b.dev.idx;
      }
      if (s === "status") {
        const ia = STATUS_ORDER.indexOf(a.status), ib = STATUS_ORDER.indexOf(b.status);
        if (ia !== ib) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
        return a.name.localeCompare(b.name, "zh");  // 同状态按名称
      }
      if (s === "id") return a.dev.idx - b.dev.idx;
      return (b.lastDate || "").localeCompare(a.lastDate || "");
    });
    return rows;
  }

  /* ---------------- 渲染：顶部计数 ---------------- */
  function renderSub() {
    const evTotal = ALL.reduce((n, r) => n + r.events, 0);
    const photoTotal = ALL.reduce((n, r) => n + (r.dev.photos ? r.dev.photos.length : 0), 0);
    const undated = ALL.reduce((n, r) => n + r.evs.filter((e) => !e.date).length, 0);
    const syncTag = SYNC.on ? " · <b style=\"color:var(--in)\">已连接飞书</b>" : "";
    $("#sub").innerHTML = esc(`${RAW.meta.source.replace(/\.(xlsx|csv)$/i, "")} · ${ALL.length} 台设备 · ${evTotal} 条流水 · ${photoTotal} 张照片`) +
      (undated ? ` · ${undated} 条无日期` : "") + syncTag;
  }

  function countByStatus() {
    const m = {};
    ALL.forEach((r) => { m[r.status] = (m[r.status] || 0) + 1; });
    return m;
  }

  function renderStats() {
    const c = countByStatus();
    const tiles = [
      ["全部", ALL.length, "", "var(--ink)"],
      ...STAT_TILES.map((s) => [s, c[s] || 0, s, STATUS[s].c]),
    ];
    $("#stats").innerHTML = tiles.map(([label, n, key, color]) => `
      <button class="stat ${(key === state.status || (!key && !state.status)) ? "on" : ""}" data-status="${esc(key)}" style="--c:${color}">
        <span class="k"><span class="dot" style="background:${color}"></span>${esc(label)}</span>
        <span class="v tnum">${n}<small>台</small></span>
      </button>`).join("");
  }

  /* ---------------- 渲染：左侧筛选 ---------------- */
  function countsBy(fn) {
    const m = new Map();
    ALL.forEach((r) => { const k = fn(r.dev); m.set(k, (m.get(k) || 0) + 1); });
    return m;
  }

  const BRAND_ORDER = ["Crucial 英睿达", "Samsung 三星", "LaCie 莱斯", "WD 西数", "Seagate 希捷", "BGNing", "其他"];

  function renderRail() {
    const brands = countsBy((d) => d.brand);
    const kinds = countsBy((d) => d.kind);
    const capOrder = new Map();
    ALL.forEach((r) => capOrder.set(r.dev.capacity ? r.dev.capacity.label : "未知", r.dev.capacity?.gb ?? -1));
    const caps = [...countsBy((d) => (d.capacity ? d.capacity.label : "未知")).entries()]
      .sort((a, b) => (capOrder.get(a[0]) ?? -1) - (capOrder.get(b[0]) ?? -1));
    const people = new Map();
    ALL.forEach((r) => r.evs.forEach((e) => {
      [e.person, e.target].filter(Boolean).forEach((p) => {
        if (p.length <= 6) people.set(p, (people.get(p) || 0) + 1);
      });
    }));
    const topPeople = [...people.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
    const clientCount = ALL.filter((r) => isClientOwned(r.dev)).length;

    $("#rail").innerHTML = `
      ${railGroup("品牌", [...brands.entries()].sort((a, b) => BRAND_ORDER.indexOf(a[0]) - BRAND_ORDER.indexOf(b[0]))
        .map(([k, n]) => chip(k, n, state.brand === k, 'data-f="brand"')))}
      ${railGroup("类型", [...kinds.entries()].sort().map(([k, n]) => chip(k.replace(" ", " · "), n, state.kind === k, 'data-f="kind"', k)))}
      ${railGroup("容量", caps.map(([k, n]) => chip(k, n, state.cap === k, 'data-f="cap"')))}
      ${railGroup("经办人 / 去向", topPeople.map(([k, n]) => chip(k, n, state.person === k, 'data-f="person"')))}
      <div class="fgroup">
        <h3>其他 <button data-clear="1">清除全部筛选</button></h3>
        <div class="chips">
          ${chip("客户资产", clientCount, state.client, 'data-client="1"')}
        </div>
        <p class="legend-note">
          <b>状态色取自原表「状态」列底色</b>：灰=永久出库 · 红=使用中 · 黄=暂时找不到 · 粉=客户 · 无底色=在库。<br>
          序列号、硬盘照片已从原表两列图片中抽出，点进详情可查看大图。
        </p>
      </div>`;
  }

  function railGroup(title, chips) {
    return `<div class="fgroup"><h3>${title}</h3><div class="chips">${chips.join("")}</div></div>`;
  }

  function chip(label, n, on, attr, value) {
    const v = attr === 'data-f="kind"' ? value : label;
    return `<button class="chip ${on ? "on" : ""}" ${attr}="${esc(value === undefined ? label : value)}" data-v="${esc(v)}">${esc(label)}<span class="n">${n}</span></button>`;
  }

  /* ---------------- 渲染：列表 ---------------- */
  function renderList() {
    const view = $("#view");
    if (state.view === "stock") {
      $("#resultCount").innerHTML = `余量概览 · 全部 <span class="val">${ALL.length}</span> 台`;
      $(".sorts").style.display = "none";
      view.innerHTML = stockHTML();
      return;
    }
    if (state.view === "log") {
      $("#resultCount").innerHTML = `登记 · 出入库记录`;
      $(".sorts").style.display = "none";
      view.innerHTML = logHTML();
      renderLogDevices();
      renderLogSel();
      renderLogRecent();
      return;
    }
    $(".sorts").style.display = "";
    const rows = filtered();
    $("#resultCount").innerHTML = `共 <span class="val">${rows.length}</span> / ${ALL.length} 台`;
    if (!rows.length) {
      view.innerHTML = `<div class="empty">没有匹配的设备。<br><span style="font-size:12px">试试清除筛选或换个关键词。</span></div>`;
      return;
    }
    if (state.view === "cards") {
      view.innerHTML = `<div class="grid">${rows.map(cardHTML).join("")}</div>`;
    } else {
      view.innerHTML = tableHTML(rows);
    }
  }

  function fmtGB(gb) {
    if (!gb && gb !== 0) return "—";
    if (gb >= 1024) {
      const t = gb / 1024;
      return (Number.isInteger(t) ? t : +t.toFixed(1)) + "TB";
    }
    return gb + "GB";
  }

  /* 余量概览：按 品牌 × SSD/HDD 汇总「在库可用」台数与容量（永久出库不计入） */
  function stockHTML() {
    const agg = {};
    const brands = [];
    const excl = { SSD: { n: 0, cap: 0 }, HDD: { n: 0, cap: 0 } };
    for (const r of ALL) {
      const d = r.dev;
      const b = d.brand;
      const k = d.kind.startsWith("SSD") ? "SSD" : d.kind.startsWith("HDD") ? "HDD" : null;
      if (!k) continue;
      if (!agg[b]) {
        agg[b] = { SSD: { n: 0, avail: 0, cap: 0, acap: 0 }, HDD: { n: 0, avail: 0, cap: 0, acap: 0 } };
        brands.push(b);
      }
      const gb = d.capacity && d.capacity.gb ? d.capacity.gb : 0;
      // 永久出库不再计入余量（台数、总容量都不算）
      if (r.status === "永久出库") { excl[k].n += 1; excl[k].cap += gb; continue; }
      const c = agg[b][k];
      c.n += 1; c.cap += gb;
      if (r.status === "在库") { c.avail += 1; c.acap += gb; }
    }
    brands.sort((a, b) => BRAND_ORDER.indexOf(a) - BRAND_ORDER.indexOf(b));

    const T = { SSD: { n: 0, avail: 0, cap: 0, acap: 0 }, HDD: { n: 0, avail: 0, cap: 0, acap: 0 } };
    for (const b of brands) for (const k of ["SSD", "HDD"]) for (const f of ["n", "avail", "cap", "acap"]) T[k][f] += agg[b][k][f];

    const totN = T.SSD.n + T.HDD.n;
    const availN = T.SSD.avail + T.HDD.avail;

    const typePanel = (label, tc, k) => {
      const c = T[k];
      const pct = c.cap ? Math.round(c.acap / c.cap * 100) : 0;
      return `<div class="type-panel" style="--tc:${tc}">
        <div class="tp-head">${label}<span class="hint">${c.n} 台</span></div>
        <div class="tp-num tnum">${c.avail}<small> / ${c.n} 台在库</small></div>
        <div class="tp-cap">在库容量 <b>${fmtGB(c.acap)}</b> · 总容量 ${fmtGB(c.cap)}</div>
        <div class="bar"><i style="width:${pct}%"></i></div>
      </div>`;
    };

    const cell = (c) => {
      if (!c || !c.n) return `<td class="cell">—</td><td class="cell">—</td>`;
      const pct = Math.round(c.avail / c.n * 100);
      return `<td class="cell"><div class="tnum">${c.avail} / ${c.n}</div><div class="bar"><i style="width:${pct}%"></i></div></td>
        <td class="cell tnum">${fmtGB(c.acap)}</td>`;
    };

    const rowsHTML = brands.map((b) => {
      const s = agg[b].SSD, h = agg[b].HDD;
      const tot = s.n + h.n;
      const sub = tot ? `合计 ${s.avail + h.avail}/${tot} 台` : `已全部永久出库`;
      return `<tr data-brand="${esc(b)}" style="cursor:pointer">
        <td class="brand-cell">${esc(b)}<small>${sub}</small></td>
        ${cell(s)}${cell(h)}
      </tr>`;
    }).join("");

    const totalRow = `<tr class="total">
      <td class="brand-cell">合计<small>${availN}/${totN} 台</small></td>
      ${cell(T.SSD)}${cell(T.HDD)}
    </tr>`;

    return `<div class="stock">
      <div class="stock-sum">
        ${typePanel("固态 SSD", "var(--ssd)", "SSD")}
        ${typePanel("机械 HDD", "var(--hdd)", "HDD")}
      </div>
      <table class="tbl stock-tbl">
        <thead>
          <tr>
            <th rowspan="2" style="vertical-align:middle">品牌</th>
            <th colspan="2" class="sub" style="color:var(--ssd)">固态 SSD</th>
            <th colspan="2" class="sub" style="color:var(--hdd)">机械 HDD</th>
          </tr>
          <tr>
            <th class="sub">在库 / 总数</th><th class="sub">在库容量</th>
            <th class="sub">在库 / 总数</th><th class="sub">在库容量</th>
          </tr>
        </thead>
        <tbody>${rowsHTML}${totalRow}</tbody>
      </table>
      <p class="hint" style="margin-top:10px">「余量」= 当前在库、可外借的硬盘。点击某个品牌行会切回卡片视图并按该品牌筛选。<br>
        已排除 <b>永久出库 ${excl.SSD.n + excl.HDD.n} 台</b>（固态 ${excl.SSD.n} 台 / ${fmtGB(excl.SSD.cap)}，机械 ${excl.HDD.n} 台 / ${fmtGB(excl.HDD.cap)}），不计入「总数」与「总容量」。</p>
    </div>`;
  }

  /* ---------------- 登记视图（出入库记录窗口） ---------------- */
  let logDeviceId = null;
  let logQ = "";

  function knownPeople() {
    const s = new Set();
    ALL.forEach((r) => r.evs.forEach((e) => {
      if (e.person && e.person.length <= 6) s.add(e.person);
      if (e.target && e.target.length <= 8) s.add(e.target);
    }));
    return [...s].sort((a, b) => a.localeCompare(b, "zh"));
  }

  function allCustomEvents() {
    const list = [];
    for (const id in store.events) store.events[id].forEach((e, i) => list.push({ id, e, i }));
    list.sort((a, b) => (b.e.ts || 0) - (a.e.ts || 0));
    return list;
  }

  function logHTML() {
    const people = knownPeople();
    return `<div class="log">
      <div class="log-cols">
        <div class="log-panel">
          <h4>登记一条出入库</h4>
          <form id="logForm" class="add">
            <div class="full"><label>动作</label>
              <div class="actseg">
                <button type="button" data-act="OUT" class="on out">出库 / 借出</button>
                <button type="button" data-act="IN" class="in">入库 / 归还</button>
                <button type="button" data-act="CHECK">检查在库</button>
                <button type="button" data-act="PERM_OUT">永久出库</button>
              </div>
              <input type="hidden" name="action" value="OUT">
            </div>
            <div class="full"><label>设备（搜索后点选）</label>
              <input id="logDeviceSearch" placeholder="输入品牌 / 型号 / 贴盘编号，如 LaCie、T7、A-01 或 D01" value="${esc(logQ)}">
              <div class="log-devs" id="logDeviceList"></div>
              <input type="hidden" id="logDeviceId">
              <div id="logDeviceSel" class="log-sel"></div>
            </div>
            <div><label>日期</label><input type="date" name="date" value="${todayISO()}"></div>
            <div><label>经办人</label><input name="person" list="logPeople" placeholder="卓欣 / kinsang"><datalist id="logPeople">${people.map((p) => `<option value="${esc(p)}">`).join("")}</datalist></div>
            <div class="full"><label>去向 / 项目</label><input name="target" placeholder="卡姐 / NIKE SU26"></div>
            <div class="full"><label>备注</label><textarea name="note" placeholder="选填"></textarea></div>
            <div class="actions"><button class="btn primary" type="submit">保存记录</button></div>
          </form>
        </div>
        <div class="log-panel">
          <h4>最近登记 <span class="hint">（本机 localStorage）</span></h4>
          <div id="logRecent"></div>
        </div>
      </div>
    </div>`;
  }

  function renderLogDevices() {
    const el = $("#logDeviceList");
    if (!el) return;
    const q = logQ.toLowerCase();
    const rows = ALL.filter((r) => {
      if (!q) return true;
      const d = r.dev;
      return [d.nameCn, d.nameEn, d.id, d.brand, d.serial, r.name, codeOf(d)].join(" ").toLowerCase().includes(q);
    });
    el.innerHTML = rows.map((r) => {
      const d = r.dev;
      const code = codeOf(d);
      return `<button type="button" class="log-dev ${logDeviceId === d.id ? "on" : ""}" data-logid="${esc(d.id)}">
        <span class="ld-name">${esc(r.name)}</span>
        <span class="ld-meta">#${esc(d.id)}${code ? " · 编号 " + esc(code) : ""} · ${esc(d.brand)} · ${esc(r.status)}</span>
      </button>`;
    }).join("") || `<p class="hint">没有匹配的设备。</p>`;
  }

  function renderLogSel() {
    const el = $("#logDeviceSel");
    if (!el) return;
    const dev = DEVICES.find((d) => d.id === logDeviceId);
    if (dev) {
      const r = rowOf(dev);
      el.innerHTML = `已选：<b>${esc(r.name)}</b>（#${esc(dev.id)} · ${esc(r.status)}）`;
      $("#logDeviceId").value = dev.id;
    } else {
      el.innerHTML = `<span class="hint">未选择设备——保存前请先在上面点选一台。</span>`;
      $("#logDeviceId").value = "";
    }
  }

  function renderLogRecent() {
    const el = $("#logRecent");
    if (!el) return;
    const list = allCustomEvents().slice(0, 80);
    if (!list.length) {
      el.innerHTML = `<p class="hint">还没有本机登记的记录。用左侧表单登记一条试试。</p>`;
      return;
    }
    el.innerHTML = `<div class="recent">${list.map(({ id, e, i }) => {
      const dev = DEVICES.find((d) => d.id === id);
      const name = dev ? shortName(dev) : id;
      const s = e.action === "IN" ? STATUS["在库"]
        : e.action === "LOST" ? STATUS["永久出库"]
        : e.action === "PERM_OUT" ? STATUS["永久出库"]
        : e.action === "CHECK" ? STATUS["待确认"]
        : STATUS["使用中"];
      return `<div class="rec" style="--c:${s.c}">
        <span class="rec-act" style="color:${s.c}">${esc(ACTION_LABEL[e.action] || "记录")}</span>
        <div class="rec-body">
          <div class="rec-top"><b>${esc(name)}</b> <span class="hint">#${esc(id)}</span></div>
          ${e.target ? `<div class="rec-line">→ ${esc(e.target)}</div>` : ""}
          ${e.person ? `<div class="rec-line">经办 ${esc(e.person)}</div>` : ""}
          ${e.note ? `<div class="rec-note">${esc(e.note)}</div>` : ""}
        </div>
        <span class="rec-date">${esc(fmtCn(e.date))}</span>
        <button class="rec-del" data-dev="${esc(id)}" data-i="${i}" title="删除这条">×</button>
      </div>`;
    }).join("")}</div>`;
  }

  /* ---------------- 新增硬盘入库 ---------------- */
  const BRAND_CN = {
    "Crucial 英睿达": "英睿达", "Samsung 三星": "三星", "LaCie 莱斯": "莱斯",
    "WD 西数": "西数", "Seagate 希捷": "希捷", "BGNing": "BGNing", "其他": "其他",
  };

  function parseCapJS(str) {
    const m = String(str || "").toUpperCase().match(/(\d+(?:\.\d+)?)\s*(TB|T|GB|G)/);
    if (!m) return { label: "—", gb: 0 };
    const num = parseFloat(m[1]);
    const isTB = m[2].startsWith("T");
    const gb = isTB ? Math.round(num * 1024) : Math.round(num);
    return { label: (num % 1 ? num.toFixed(1) : num) + (isTB ? "TB" : "GB"), gb };
  }

  function nextDeviceId() {
    let max = 0;
    (store.devices || []).forEach((d) => {
      const m = /^U(\d+)$/.exec(d.id || "");
      if (m) max = Math.max(max, +m[1]);
    });
    return "U" + String(max + 1).padStart(2, "0");
  }

  function openAddDrive() { $("#addDriveModal").classList.add("on"); }
  function closeAddDrive() { $("#addDriveModal").classList.remove("on"); }

  /* 修改编号前的二次确认 */
  let confirmCb = null;
  function askConfirm(msg, onOk, onCancel) {
    $("#confirmModal .confirm-msg").innerHTML = msg;
    confirmCb = { onOk, onCancel };
    $("#confirmModal").classList.add("on");
  }
  function settleConfirm(ok) {
    $("#confirmModal").classList.remove("on");
    const cb = confirmCb;
    confirmCb = null;
    if (!cb) return;
    if (ok) { cb.onOk && cb.onOk(); } else { cb.onCancel && cb.onCancel(); }
  }

  async function applyCode(devId, val) {
    if (SYNC.on) {
      const r = await postJSON("/api/code", { deviceId: devId, code: val });
      if (r && r.ok) {
        await refreshSync();
        if (currentId === devId && $("#drawer").classList.contains("on")) renderDrawer();
        toast("已写回飞书");
      } else {
        toast("写回飞书失败");
      }
      return;
    }
    store.overrides[devId] = { ...ov(devId), code: val };
    saveStore();
    render();
    if (currentId === devId && $("#drawer").classList.contains("on")) renderDrawer();
    toast("已保存编号");
  }

  function cardHTML(r) {
    const st = STATUS[r.status] || STATUS["待确认"];
    const d = r.dev;
    const spark = r.evs.slice(-9).map((e) => {
      const cls = { IN: "in", OUT: "out", LOST: "lost", CHECK: "check" }[e.action] || "";
      return `<i class="${cls}" title="${esc(e.date || "")} ${esc(ACTION_LABEL[e.action] || "")}"></i>`;
    }).join("");

    let tag = "";
    if (r.status === "使用中" && r.who) {
      tag = `<span>借给</span><span class="who">${esc(r.who)}</span>${r.proj ? `<span class="proj">· ${esc(r.proj)}</span>` : ""}`;
    } else if (r.status === "在库") {
      tag = `<span>最近入库</span><span class="who">${esc(fmtCn(r.lastDate))}</span>`;
    } else if (r.who || r.proj) {
      tag = `<span>最后去向</span><span class="who">${esc(r.who || "—")}</span>${r.proj ? `<span class="proj">· ${esc(r.proj)}</span>` : ""}`;
    } else if (r.status === "永久出库") {
      tag = `<span>永久出库</span><span class="who">${esc(fmtCn(r.lastDate))}</span>`;
    } else {
      tag = `<span class="proj">${esc(r.last ? r.last.note : "暂无流水")}</span>`;
    }

    const days = r.status === "使用中" && r.days != null
      ? `<span class="days ${r.days > 120 ? "warn" : ""}">已借出 ${r.days} 天</span>` : "";
    const client = isClientOwned(d) ? `<span class="dot" style="background:var(--client)" title="客户资产"></span>` : "";
    const thumb = r.dev.photos && r.dev.photos[0]
      ? `<img class="thumb" loading="lazy" src="${esc(r.dev.photos[0].thumb)}" alt="">` : "";

    const code = codeOf(d);

    return `<button class="card" data-id="${esc(d.id)}" style="--c:${st.c}">
      <div class="row1">
        <span class="status" style="--c:${st.c};--cbg:${st.bg}">${esc(r.status)}</span>
        ${client}
        ${d.custom ? '<span class="custom-tag">新增</span>' : ""}
        ${code ? `<span class="code-badge" title="贴盘编号">${esc(code)}</span>` : ""}
        <span style="flex:1"></span>
        ${thumb}
        <span class="id">#${esc(d.id)}</span>
      </div>
      <h3>${esc(r.name)}</h3>
      <div class="model">${esc(d.brand)} · ${esc(d.kind.split(" ")[0])}${d.serial ? " · SN " + esc(d.serial) : ""}</div>
      <div class="tagline">${tag}</div>
      <div class="meta">
        ${days}
        <span>${esc(fmtCn(r.lastDate))}</span>
        <span class="spark">${spark}</span>
      </div>
    </button>`;
  }

  function tableHTML(rows) {
    return `<div class="tbl-wrap"><table class="tbl">
      <thead><tr>
        <th class="code-col">编号</th><th>设备</th><th>类型 / 容量</th><th>状态</th><th>当前去向 / 项目</th><th>最近活动</th><th>流水</th>
      </tr></thead>
      <tbody>${rows.map((r) => {
        const st = STATUS[r.status] || STATUS["待确认"];
        return `<tr data-id="${esc(r.dev.id)}">
          <td><input class="code-input" data-dev="${esc(r.dev.id)}" value="${esc(codeOf(r.dev))}" placeholder="贴号" title="给这台盘贴的编号，改完自动保存"></td>
          <td><div class="name">${esc(r.name)}${isClientOwned(r.dev) ? ' <span class="dot" style="display:inline-block;background:var(--client)" title="客户资产"></span>' : ""}${r.dev.custom ? ' <span class="custom-tag">新增</span>' : ""}<small>#${esc(r.dev.id)} · ${esc(r.dev.brand)}${r.dev.serial ? " · SN " + esc(r.dev.serial) : ""}</small></div></td>
          <td>${esc(r.dev.kind.split(" ")[0])}${r.dev.capacity ? " · " + esc(r.dev.capacity.label) : ""}</td>
          <td><span class="status" style="--c:${st.c};--cbg:${st.bg}">${esc(r.status)}</span></td>
          <td>${esc(r.who || "—")}${r.proj ? `<div style="font-size:11px;color:var(--muted)">${esc(r.proj)}</div>` : ""}</td>
          <td class="tnum" style="font-variant-numeric:tabular-nums">${esc(fmtCn(r.lastDate))}${r.days != null ? `<div style="font-size:11px;color:${r.days > 120 ? "var(--accent)" : "var(--muted)"}">${r.days} 天未还</div>` : ""}</td>
          <td class="tnum" style="color:var(--muted)">${r.events}</td>
        </tr>`;
      }).join("")}</tbody>
    </table></div>`;
  }

  /* ---------------- 详情抽屉 ---------------- */
  let currentId = null;

  function openDrawer(id) {
    currentId = id;
    renderDrawer();
    $("#drawer").classList.add("on");
    $("#drawer").setAttribute("aria-hidden", "false");
    $("#scrim").classList.add("on");
    $("#drawer").scrollTop = 0;
  }
  function closeDrawer() {
    currentId = null;
    $("#drawer").classList.remove("on");
    $("#drawer").setAttribute("aria-hidden", "true");
    $("#scrim").classList.remove("on");
  }

  function renderDrawer() {
    const dev = DEVICES.find((d) => d.id === currentId);
    if (!dev) return;
    const r = rowOf(dev);
    const st = STATUS[r.status] || STATUS["待确认"];
    const o = ov(dev.id);

    const timeline = [...r.evs].reverse().map((e, i) => {
      const s = e.action === "LOST"
        ? (/找不到|不在库/.test(e.note || "") ? STATUS["暂时找不到"] : STATUS["永久出库"])
        : (STATUS[ACTION_STATUS[e.action] || "待确认"] || STATUS["待确认"]);
      const who = [e.person && "经办 " + e.person, e.target && "→ " + e.target].filter(Boolean).join("  ");
      return `<div class="ev ${i === 0 ? "hl" : ""}" style="--c:${s.c};--cbg:${s.bg}">
        <div class="l1"><span class="d">${esc(fmtCn(e.date))}</span><span class="a">${esc(ACTION_LABEL[e.action] || "记录")}</span></div>
        ${(e.project || who) ? `<div class="l2">${esc(e.project || "")}${e.project && who ? " · " : ""}${esc(who)}</div>` : ""}
        ${e.note && e.note !== e.project ? `<div class="l3">${esc(e.note)}</div>` : ""}
      </div>`;
    }).join("") || `<p class="hint">暂无流水记录。</p>`;

    $("#drawer").innerHTML = `
      <div class="dhead">
        <button class="x" data-close="1" title="关闭 (Esc)">✕</button>
        <h2>${esc(r.name)}</h2>
        <div class="sub2">#${esc(dev.id)} · ${esc(dev.brand)} · ${esc(dev.kind)}${dev.capacity ? " · " + esc(dev.capacity.label) : ""}</div>
        <div style="margin-top:10px;display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="status" style="--c:${st.c};--cbg:${st.bg};font-size:12px;padding:4px 9px">${esc(r.status)}</span>
          ${r.status === "使用中" && r.days != null ? `<span class="hint">已借出 ${r.days} 天${r.days > 120 ? " · 建议跟进" : ""}</span>` : ""}
          ${isClientOwned(dev) ? '<span class="hint" style="color:var(--client)">客户资产</span>' : ""}
        </div>
      </div>
      <div class="dbody">
        <div class="dsec">
          <h4>设备信息</h4>
          <dl class="kv">
            <dt>原始名称</dt><dd>${esc(dev.nameCn || "—")}</dd>
            <dt>英文名</dt><dd>${esc(dev.nameEn || "—")}</dd>
            <dt>贴盘编号</dt><dd><input id="f-code" value="${esc(o.code ?? "")}" placeholder="贴在硬盘上的编号，如 A-01 / 001" style="width:100%;border:1px solid var(--line);border-radius:7px;padding:4px 8px;font-size:12px;background:#fff"></dd>
            <dt>序列号</dt><dd><input id="f-serial" value="${esc(o.serial ?? dev.serial ?? "")}" placeholder="未登记，可手动补" style="width:100%;border:1px solid var(--line);border-radius:7px;padding:4px 8px;font-size:12px;background:#fff"></dd>
            <dt>别名</dt><dd><input id="f-alias" value="${esc(o.alias ?? "")}" placeholder="同名设备多，建议起个能认的别名" style="width:100%;border:1px solid var(--line);border-radius:7px;padding:4px 8px;font-size:12px;background:#fff"></dd>
            <dt>状态</dt><dd>
              <select id="f-status" style="border:1px solid var(--line);border-radius:7px;padding:4px 8px;font-size:12px;background:#fff">
                <option value="">自动（按表格底色）</option>
                ${STATUS_ORDER.map((s) => `<option value="${s}" ${o.status === s ? "selected" : ""}>${s}</option>`).join("")}
              </select>
              ${o.status ? '<span class="hint" style="margin-left:6px">已手动锁定</span>' : ""}
              ${!o.status && dev.inferredStatus && dev.inferredStatus !== dev.status ? `<span class="hint" style="margin-left:6px;color:var(--accent)">流水推断为「${esc(dev.inferredStatus)}」</span>` : ""}
            </dd>
            <dt>客户资产</dt><dd><label class="hint" style="display:flex;gap:6px;align-items:center;cursor:pointer"><input type="checkbox" id="f-client" ${isClientOwned(dev) ? "checked" : ""}> 标记为客户的盘（粉色）</label></dd>
          </dl>
        </div>

        <div class="dsec">
          <h4>加一条流水</h4>
          <form class="add" id="addForm">
            <div><label>日期</label><input type="date" name="date" value="${todayISO()}"></div>
            <div><label>动作</label><select name="action">${ACTION_OPTIONS.map(([v, t]) => `<option value="${v}">${t}</option>`).join("")}</select></div>
            <div><label>经办人</label><input name="person" placeholder="卓欣 / kinsang"></div>
            <div><label>去向 or 项目</label><input name="target" placeholder="卡姐 / NIKE SU26"></div>
            <div class="full"><label>备注</label><textarea name="note" placeholder="选填，原样保留"></textarea></div>
            <div class="actions">
              ${o.status || customEvents(dev.id).length ? '<button type="button" class="btn" data-reset="1">恢复原始记录</button>' : ""}
              <button class="btn primary" type="submit">保存</button>
            </div>
          </form>
          <p class="hint" style="margin-top:8px">记录只存在这台电脑的浏览器里（localStorage），不会改动飞书原表；导出的 CSV 会带上。</p>
        </div>

        <div class="dsec">
          <h4>照片 · ${(dev.photos || []).length} 张</h4>
          ${galleryHTML(dev.photos, "硬盘照片")}
        </div>

        <div class="dsec">
          <h4>序列号 · ${(dev.serials || []).length} 张</h4>
          ${galleryHTML(dev.serials, "序列号贴纸")}
        </div>

        <div class="dsec">
          <h4>流转记录 · ${r.evs.length} 条</h4>
          <div class="tl">${timeline}</div>
        </div>
      </div>`;
  }

  function galleryHTML(list, label) {
    if (!list || !list.length) return `<p class="hint">无${label}。</p>`;
    return `<div class="gallery">${list.map((p, i) =>
      `<img loading="lazy" class="gimg" src="${esc(p.thumb)}" data-full="${esc(p.src)}" data-label="${esc(label)} ${i + 1}" alt="${esc(label)}">`
    ).join("")}</div>`;
  }

  /* ---------------- 事件 ---------------- */
  function openLightbox(src, label) {
    const lb = $("#lightbox");
    lb.querySelector("img").src = src;
    lb.querySelector(".cap").textContent = label || "";
    lb.classList.add("on");
  }
  function closeLightbox() {
    const lb = $("#lightbox");
    lb.classList.remove("on");
    lb.querySelector("img").removeAttribute("src");
  }
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("on");
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove("on"), 1900);
  }

  document.addEventListener("click", (e) => {
    const t = e.target;

    // 灯箱（点大图 / 点遮罩关闭）
    const g = t.closest(".gimg");
    if (g) { openLightbox(g.getAttribute("data-full"), g.getAttribute("data-label")); return; }
    if (t.closest("#lightbox")) { closeLightbox(); return; }

    // 新增硬盘弹窗
    if (t.closest("#addDriveBtn")) { openAddDrive(); return; }
    if (t.closest("[data-close-modal]")) { closeAddDrive(); return; }
    if (t.id === "addDriveModal") { closeAddDrive(); return; }

    // 编号修改确认
    if (t.closest("[data-confirm-ok]")) { settleConfirm(true); return; }
    if (t.closest("[data-confirm-cancel]")) { settleConfirm(false); return; }
    if (t.id === "confirmModal") { settleConfirm(false); return; }

    // 点击表单控件时不要触发整行/整卡点击
    if (t.closest("input, textarea, select")) return;

    // 卡片 / 表格行
    const hit = t.closest("[data-id]");
    if (hit && !t.closest("[data-close]")) { openDrawer(hit.getAttribute("data-id")); return; }

    // 顶部统计
    const stat = t.closest(".stat");
    if (stat) {
      const v = stat.getAttribute("data-status");
      state.status = state.status === v ? "" : v;
      render();
      return;
    }

    // 左侧筛选
    const chip = t.closest(".chip");
    if (chip) {
      if (chip.hasAttribute("data-client")) {
        state.client = !state.client;
      } else {
        const f = chip.getAttribute("data-f");
        const v = chip.getAttribute("data-v");
        state[f] = state[f] === v ? "" : v;
      }
      render();
      return;
    }

    const clear = t.closest("[data-clear]");
    if (clear) {
      Object.assign(state, { q: "", brand: "", kind: "", cap: "", status: "", person: "", client: false });
      $("#q").value = "";
      render();
      return;
    }

    if (t.closest("[data-close]") || t.id === "scrim") { closeDrawer(); return; }

    // 视图切换
    const segBtn = t.closest("#viewSeg button");
    if (segBtn) {
      setView(segBtn.getAttribute("data-view"));
      renderList();
      return;
    }

    // 余量概览里点品牌行 → 切回卡片并按品牌筛选
    const brandRow = t.closest(".stock-tbl tbody tr[data-brand]");
    if (brandRow) {
      state.brand = brandRow.getAttribute("data-brand");
      setView("cards");
      render();
      return;
    }

    // 登记视图：动作切换 / 选设备 / 删除记录
    const actBtn = t.closest(".actseg button");
    if (actBtn) {
      const form = actBtn.closest("#logForm");
      form.querySelector('input[name="action"]').value = actBtn.getAttribute("data-act");
      [...form.querySelectorAll(".actseg button")].forEach((b) => b.classList.toggle("on", b === actBtn));
      return;
    }
    const ld = t.closest(".log-dev");
    if (ld) { logDeviceId = ld.getAttribute("data-logid"); renderLogDevices(); renderLogSel(); return; }
    const del = t.closest(".rec-del");
    if (del) {
      const id = del.getAttribute("data-dev");
      const i = +del.getAttribute("data-i");
      if (store.events[id]) {
        store.events[id].splice(i, 1);
        if (!store.events[id].length) delete store.events[id];
        saveStore(); renderLogRecent();
        toast("已删除该记录");
      }
      return;
    }

    // 重置单台记录
    if (t.closest("[data-reset]")) {
      delete store.overrides[currentId];
      delete store.events[currentId];
      saveStore(); renderDrawer(); render(); toast("已恢复为原始记录");
      return;
    }
  });

  // 表格里的贴盘编号：首次贴号直接存；修改已有编号要先确认
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.classList && t.classList.contains("code-input")) {
      const devId = t.getAttribute("data-dev");
      if (!devId) return;
      const _dev = DEVICES.find((d) => d.id === devId);
      const oldVal = ((_dev ? codeOf(_dev) : "") || ov(devId).code || "").trim();
      const newVal = t.value.trim();
      if (newVal === oldVal) return;
      if (oldVal) {
        askConfirm(
          `确认把编号从 <b>${esc(oldVal)}</b> 改为 <b>${esc(newVal || "（清空）")}</b> 吗？`,
          () => applyCode(devId, newVal),
          () => { t.value = oldVal; }
        );
      } else {
        applyCode(devId, newVal);
      }
      return;
    }
  });

  // 抽屉里的输入：贴盘编号 / 序列号 / 别名 / 状态 / 客户
  document.addEventListener("change", (e) => {
    const id = currentId;
    if (!id) return;
    const t = e.target;
    if (t.id === "f-code") {
      const _dev = DEVICES.find((d) => d.id === id);
      const oldVal = ((_dev ? codeOf(_dev) : "") || ov(id).code || "").trim();
      const newVal = t.value.trim();
      if (newVal === oldVal) return;
      if (oldVal) {
        askConfirm(
          `确认把编号从 <b>${esc(oldVal)}</b> 改为 <b>${esc(newVal || "（清空）")}</b> 吗？`,
          () => applyCode(id, newVal),
          () => { t.value = oldVal; }
        );
      } else {
        applyCode(id, newVal);
      }
      return;
    }
    if (t.id === "f-serial" || t.id === "f-alias") {
      const key = t.id === "f-serial" ? "serial" : "alias";
      store.overrides[id] = { ...ov(id), [key]: t.value.trim() };
      saveStore(); render(); renderDrawer();
      toast("已保存");
    } else if (t.id === "f-status") {
      if (SYNC.on) {
        if (!t.value) { toast("飞书里状态要选一个值"); return; }
        postJSON("/api/status", { deviceId: id, status: t.value }).then(async (r) => {
          if (r && r.ok) { await refreshSync(); renderDrawer(); toast("已写回飞书"); }
          else toast("写回飞书失败");
        });
        return;
      }
      store.overrides[id] = { ...ov(id) };
      if (t.value) store.overrides[id].status = t.value;
      else delete store.overrides[id].status;
      saveStore(); renderDrawer(); render();
    } else if (t.id === "f-client") {
      if (SYNC.on) {
        postJSON("/api/client", { deviceId: id, clientOwned: t.checked }).then(async (r) => {
          if (r && r.ok) { await refreshSync(); renderDrawer(); toast("已写回飞书"); }
          else toast("写回飞书失败");
        });
        return;
      }
      store.overrides[id] = { ...ov(id), clientOwned: t.checked };
      saveStore(); renderDrawer(); render();
    }
  });

  // 新增流水（详情抽屉里的表单 + 登记视图里的大表单）
  document.addEventListener("submit", async (e) => {
    if (e.target.id !== "addForm" && e.target.id !== "logForm") return;
    e.preventDefault();
    const fd = new FormData(e.target);
    const deviceId = e.target.id === "logForm" ? logDeviceId : currentId;
    if (!deviceId) { toast("请先选择设备"); return; }
    const action = fd.get("action");
    const date = fd.get("date") || todayISO();
    const person = (fd.get("person") || "").trim();
    const target = (fd.get("target") || "").trim();
    const note = (fd.get("note") || "").trim();
    const label = ACTION_LABEL[action] || "";

    if (SYNC.on) {
      const r = await postJSON("/api/record", { deviceId, date, action, person, target, note });
      if (!r || !r.ok) { toast("写回飞书失败"); return; }
      await refreshSync();
      if (e.target.id === "logForm") { e.target.target.value = ""; e.target.note.value = ""; }
      else renderDrawer();
      toast("已写回飞书：" + label + (target ? " → " + target : ""));
      return;
    }

    const autoNote = [date, label, target, person && "经办人 " + person].filter(Boolean).join(" ");
    store.events[deviceId] = customEvents(deviceId).concat([{
      date, action, person: person || null, target: target || null,
      project: target || null, note: note || autoNote, custom: true, ts: Date.now(),
    }]);
    saveStore();
    if (e.target.id === "logForm") {
      renderLogRecent();
      e.target.target.value = "";
      e.target.note.value = "";
      toast("已记录：" + label + (target ? " → " + target : ""));
    } else {
      renderDrawer(); render();
      toast("已记录：" + label + (target ? " → " + target : ""));
    }
  });

  // 新增硬盘入库
  document.addEventListener("submit", (e) => {
    if (e.target.id !== "addDriveForm") return;
    e.preventDefault();
    const fd = new FormData(e.target);
    const brand = fd.get("brand");
    const kind = fd.get("kind");
    const cap = parseCapJS(fd.get("cap"));
    const code = (fd.get("code") || "").trim();
    const serial = (fd.get("serial") || "").trim();
    const person = (fd.get("person") || "").trim();
    const model = (fd.get("name") || "").trim();
    const note = (fd.get("note") || "").trim();
    const today = todayISO();
    const cnBrand = BRAND_CN[brand] || brand;
    const autoName = `${cnBrand} ${kind.split(" ")[0]}${cap.label !== "—" ? " (" + cap.label + ")" : ""}`;
    const nameCn = model || autoName;
    const id = nextDeviceId();
    const dev = {
      id, nameEn: nameCn, nameCn, serial, brand, kind, capacity: cap,
      status: "在库", sheetStatus: null, inferredStatus: "在库",
      clientOwned: false, fill: null, photos: [], serials: [],
      events: [{
        date: today, action: "IN", keyword: "入库", person: person || null,
        target: null, project: null, note: note || `${today} 新入库`, sortKey: today,
      }],
      custom: true,
    };
    store.devices = (store.devices || []).concat([dev]);
    if (code) store.overrides[id] = { ...ov(id), code };
    saveStore();
    rebuildAll();
    closeAddDrive();
    e.target.reset();
    render();
    toast(`已新增：${nameCn}（#${id}${code ? " · 编号 " + code : ""}）`);
  });

  $("#q").addEventListener("input", (e) => { state.q = e.target.value; render(); });
  document.addEventListener("input", (e) => {
    if (e.target.id === "logDeviceSearch") { logQ = e.target.value; renderLogDevices(); }
  });
  $("#sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
  $("#exportBtn").addEventListener("click", () => {
    const rows = filtered();
    const head = ["内部ID", "贴盘编号", "别名/名称", "中文名", "序列号", "品牌", "类型", "容量", "状态", "当前去向", "最近活动", "流水条数", "完整流水"];
    const lines = rows.map((r) => {
      const d = r.dev;
      return [
        d.id, codeOf(d), r.name, d.nameCn, (ov(d.id).serial ?? d.serial) || "", d.brand, d.kind,
        d.capacity ? d.capacity.label : "", r.status, r.who || "", r.lastDate || "",
        r.events,
        r.evs.map((e) => `[${e.date || "无日期"}] ${ACTION_LABEL[e.action] || ""} ${[e.target, e.project, e.person && "经办" + e.person, e.note].filter(Boolean).join(" ")}`).join(" | "),
      ].map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",");
    });
    const csv = "\uFEFF" + [head.map((h) => `"${h}"`).join(",")].concat(lines).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `移动硬盘台账_${todayISO()}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 3000);
    toast(`已导出 ${rows.length} 台设备`);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if ($("#confirmModal").classList.contains("on")) { settleConfirm(false); return; }
      closeDrawer(); closeLightbox(); closeAddDrive();
    }
    if (e.key === "/" && document.activeElement !== $("#q")) {
      e.preventDefault(); $("#q").focus(); $("#q").select();
    }
  });

  /* ---------------- 启动 ---------------- */
  function render() {
    renderSub(); renderStats(); renderRail(); renderList();
  }
  rebuildAll();
  render();
  initSync();

  /* 供自动化自测 / 未来二次开发使用（不影响页面） */
  window.__drives = {
    get DEVICES() { return DEVICES; }, get ALL() { return ALL; }, state, store, SYNC,
    statusOf, eventsOf, rowOf, filtered, shortName, isClientOwned, codeOf,
    openDrawer, closeDrawer, render, renderDrawer, renderList, renderStats, renderRail,
    todayISO, daysBetween, rebuildAll, refreshSync, initSync,
  };
})();
