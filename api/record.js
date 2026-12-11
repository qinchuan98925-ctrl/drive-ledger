import { fs, txt, records } from "./_feishu.js";

const ACTION_LABEL = { IN: "入库", OUT: "出库", LOST: "永久出库", CHECK: "检查在库", PERM_OUT: "永久出库", UNKNOWN: "记录" };
const STATUS_BY_ACTION = { IN: "在库", CHECK: "在库", OUT: "使用中", PERM_OUT: "永久出库", LOST: "永久出库" };

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });
  const b = req.body || {};
  const app = process.env.BITABLE_APP_TOKEN;
  try {
    const devRows = await records(process.env.DEV_TABLE_ID);
    const dev = devRows.find((r) => txt(r.fields["台账ID"]) === b.deviceId);
    const name = dev ? txt(dev.fields["名称"]) : "";
    const label = ACTION_LABEL[b.action] || "记录";
    const note = (b.note || "").trim() ||
      [b.date, label, b.target, b.person && "经办人 " + b.person].filter(Boolean).join(" ");
    const r = await fs("POST", `/bitable/v1/apps/${app}/tables/${process.env.REC_TABLE_ID}/records`, {
      fields: {
        "设备ID": b.deviceId || "",
        "设备名称": name,
        "日期": b.date || "",
        "动作": label,
        "经办人": b.person || "",
        "去向/项目": b.target || "",
        "备注": note,
      },
    });
    if (r.code === 0 && dev && STATUS_BY_ACTION[b.action]) {
      await fs("PUT", `/bitable/v1/apps/${app}/tables/${process.env.DEV_TABLE_ID}/records/${dev.record_id}`, {
        fields: { "状态": STATUS_BY_ACTION[b.action] },
      });
    }
    res.status(200).json({ ok: r.code === 0, result: r });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
}
