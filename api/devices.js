import { listDevices } from "./_feishu.js";

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  try {
    const devices = await listDevices();
    res.status(200).json({ ok: true, devices });
  } catch (e) {
    res.status(500).json({ ok: false, error: String(e) });
  }
}
