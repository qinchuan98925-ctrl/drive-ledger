// 飞书多维表格访问封装（Vercel Serverless 共用）
const API = "https://open.feishu.cn/open-apis";
let cache = { token: null, exp: 0 };

async function getToken() {
  if (cache.token && Date.now() < cache.exp) return cache.token;
  const r = await fetch(API + "/auth/v3/tenant_access_token/internal", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      app_id: process.env.FEISHU_APP_ID,
      app_secret: process.env.FEISHU_APP_SECRET,
    }),
  });
  const d = await r.json();
  if (d.code !== 0) throw new Error("飞书鉴权失败: " + d.msg);
  cache.token = d.tenant_access_token;
  cache.exp = Date.now() + (d.expire || 7200) * 1000 - 120000;
  return cache.token;
}

export async function fs(method, path, body) {
  const tok = await getToken();
  const r = await fetch(API + path, {
    method,
    headers: { Authorization: "Bearer " + tok, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  return r.json();
}

export function txt(v) {
  if (v == null) return "";
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map((x) => (x && typeof x === "object" ? x.text || "" : String(x))).join("");
  if (typeof v === "object") return v.text || "";
  return String(v);
}

export async function records(table) {
  const app = process.env.BITABLE_APP_TOKEN;
  let items = [], page = null;
  for (;;) {
    let p = `/bitable/v1/apps/${app}/tables/${table}/records?page_size=500`;
    if (page) p += "&page_token=" + encodeURIComponent(page);
    const r = await fs("GET", p);
    if (r.code !== 0) throw new Error(JSON.stringify(r));
    items = items.concat(r.data.items || []);
    if (!r.data.has_more) break;
    page = r.data.page_token;
  }
  return items;
}

const LABEL_ACTION = { 入库: "IN", 出库: "OUT", 检查在库: "CHECK", 永久出库: "PERM_OUT", 记录: "UNKNOWN" };
const ACTION_LABEL = { IN: "入库", OUT: "出库", LOST: "永久出库", CHECK: "检查在库", PERM_OUT: "永久出库", UNKNOWN: "记录" };
const STATUS_BY_ACTION = { IN: "在库", CHECK: "在库", OUT: "使用中", PERM_OUT: "永久出库", LOST: "永久出库" };

export async function listDevices() {
  const devRows = await records(process.env.DEV_TABLE_ID);
  const recRows = await records(process.env.REC_TABLE_ID);
  const byDev = {};
  for (const r of recRows) {
    const f = r.fields;
    const did = txt(f["设备ID"]);
    (byDev[did] = byDev[did] || []).push({
      date: txt(f["日期"]),
      action: LABEL_ACTION[txt(f["动作"])] || "UNKNOWN",
      person: txt(f["经办人"]),
      target: txt(f["去向/项目"]) || null,
      project: null,
      note: txt(f["备注"]),
    });
  }
  return devRows.map((r) => {
    const f = r.fields;
    const did = txt(f["台账ID"]);
    return {
      id: did,
      name: txt(f["名称"]),
      brand: txt(f["品牌"]),
      kind: txt(f["类型"]),
      capacity: txt(f["容量"]),
      code: txt(f["编号"]),
      serial: txt(f["序列号"]),
      status: txt(f["状态"]) || "在库",
      clientOwned: !!f["客户资产"],
      recordId: r.record_id,
      events: (byDev[did] || []).sort((a, b) => (a.date || "").localeCompare(b.date || "")),
    };
  });
}

export { ACTION_LABEL, STATUS_BY_ACTION };
