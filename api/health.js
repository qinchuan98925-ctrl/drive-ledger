export default function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.status(200).json({
    ok: true,
    configured: !!(process.env.FEISHU_APP_ID && process.env.FEISHU_APP_SECRET && process.env.BITABLE_APP_TOKEN),
  });
}
