# Warframe 紫卡鉴定台（离线版 & GitHub Pages 纯静态版）

纯浏览器离线识别《星际战甲（Warframe）》简体中文紫卡（Riven Mod）截图，自动提取武器、大类、极性、等级、段位、循环次数与词条数值（完整支持更新 44 **4 星统一 1.20 倾向** 与 **紫卡拼接词条**），实时计算理论区间、中值偏差与 `S+ ~ F` 评级。

## 特性
- **零后端纯静态版（`web/`）**：浏览器内直接运行 `onnxruntime-web` (WASM) + **PP-OCRv4** 模型，支持直接部署到 **GitHub Pages**，图片不上传任何服务器，首次加载缓存模型后离线秒开。
- **全武器与全词条词库**：内置 7 大类紫卡共 264 条词条（含更新 44 拼接词条：`异常状态伤害`、6 种复合元素、`弱点伤害`、`弱点暴击几率`、`弹药效率`、近战重击/震地词条及 `◆？？？` 待定负面占位符）与 420 个武器家族映射。
- **本地桌面版（`backend/` + `start.bat`）**：双击 `start.bat` 启动 FastAPI + RapidOCR 本地服务（默认 `http://127.0.0.1:18765/`）。

## 部署到 GitHub Pages
仓库已包含自动部署工作流 [`.github/workflows/deploy-pages.yml`](.github/workflows/deploy-pages.yml)：

1. 将本仓库推送到 GitHub（分支 `main`）。
2. 打开仓库 **Settings → Pages → Build and deployment → Source**，选择 **GitHub Actions**。
3. 等待 Actions 运行完成后，直接打开 `https://<你的用户名>.github.io/<仓库名>/` 即可在任意设备浏览器中使用。

## 本地开发与测试
```powershell
python -m pip install -r requirements.txt
pytest -v
```
- 启动本地 Python 版：双击 `start.bat`
- 本地预览纯静态 GitHub Pages 版：在 `web/` 目录下起任意静态服务器即可访问。
