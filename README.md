# 移动硬盘借还台账

Geek Dept 的移动硬盘出入库台账，纯前端单页应用，**双击 `index.html` 即可打开**，不需要服务器、不需要联网。

## 功能

- **卡片 / 表格** 两种视图，展示 51 台硬盘；含硬盘照片、序列号贴纸照，点开可看大图
- **状态** 取自原表单元格底色：在库 / 使用中 / 永久出库 / 客户
- **余量概览**：按「品牌 × 固态 SSD / 机械 HDD」分开统计，永久出库不计入余量与总容量
- **出入库登记**：单独的登记窗口，快速记录出库 / 入库 / 永久出库 / 检查在库
- **贴盘编号**：给每台硬盘贴的编号，可在表格里批量填写；修改已有编号会二次确认
- **新增硬盘入库**：台账里没有的新盘可直接录入
- 搜索、筛选、状态排序、导出 CSV

## 使用

用浏览器打开 `index.html` 即可（推荐 Chrome / Edge / Safari 最新版）。

记录（新增流水、编号、别名、人工改状态、新增硬盘）保存在浏览器 localStorage，不修改原始飞书表格；导出的 CSV 会包含这些记录。

## 数据来源与重建

原始数据来自飞书表格导出的 `drives_source.xlsx`（因超过 GitHub 100MB 单文件限制，未纳入仓库）。

`build_from_xlsx.py` 负责解析台账流水、读取状态底色、抽取照片，生成 `drives.js` / `drives.json`：

```bash
python3 build_from_xlsx.py
```

`build_drives.py` 是基于 CSV 导出的兜底解析脚本。

## 目录结构

```
index.html          页面
app.js              交互逻辑
drives.js / drives.json   设备、流水、照片索引数据
photos/             照片原图（jpg）
photos/thumbs/      卡片缩略图
build_from_xlsx.py  xlsx → 数据 + 照片
build_drives.py     csv → 数据（兜底）
```

## 部署到 GitHub Pages

1. 把本仓库推到 GitHub；
2. 仓库 **Settings → Pages**，Source 选 `main` 分支、`/ (root)`；
3. 稍等片刻，访问 `https://<用户名>.github.io/<仓库名>/` 即可。

> 页面使用相对路径，`file://` 打开和 Pages 部署都能正常显示照片。

## 部署到 Vercel（云后端，团队可访问）

仓库里已带 `api/` 目录（Serverless 函数），Vercel 会自动把根目录当静态站点、`/api/*` 当接口。

1. 用 GitHub 登录 [vercel.com](https://vercel.com)，**Add New → Project**，Import 本仓库；
2. 在 **Environment Variables** 里填下面 5 个（值见本地 `feishu_config.json`，不要提交到仓库）：
   - `FEISHU_APP_ID`
   - `FEISHU_APP_SECRET`
   - `BITABLE_APP_TOKEN`
   - `DEV_TABLE_ID`
   - `REC_TABLE_ID`
3. 点 **Deploy**，完成后得到 `https://<项目名>.vercel.app`；
4. 打开该地址，页面顶部出现「已连接飞书」即成功，团队可直接使用。

> 本地调试仍可用 `python3 feishu_server.py`（监听 127.0.0.1:8765）。

### 接口
- `GET /api/health`
- `GET /api/devices`
- `POST /api/record`  `{deviceId, date, action, person, target, note}`
- `POST /api/code`   `{deviceId, code}`
