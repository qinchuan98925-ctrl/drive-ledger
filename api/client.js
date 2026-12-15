import { fs, txt, records } from "./_feishu.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  if (req.method !== "POST") return res.status(405).json({ ok: false, error: "POST only" });
  const b = req.body || {};
  const app = process.env.BITABLE_APP_TOKEN;
  try {
    const devRows = await records(process.env.DEV_TABLE_ID);
    const dev = devRows.find((r) => txt(r.fields["台账ID"]) === b.deviceId);
    if (!dev) return res.status(404).json({ ok: false, error: "device not found" });
    const r = await fs("PUT", `/bitable/v1/apps/${app}/tables/${process.env.DEV_TABLE_ID}/records/${dev.record_id}`, {
      fields: { "客户资产": !!b.clientOwned },
    });
    res.status(200).json({ ok: r.code === 0, result: r });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
}
