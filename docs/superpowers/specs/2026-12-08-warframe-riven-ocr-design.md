# Warframe 紫卡数值识别工具（离线本地版）设计规格

## 1. 目标与范围
构建一个**完全离线运行的本地网页工具**，用于识别《星际战甲（Warframe）》简体中文紫卡（Riven Mod）截图，自动提取武器、极性、等级、段位、循环次数与词条数值，并按当前统一的 **4 星倾向（`1.20`）** 精确计算每条词条的理论区间、中值偏差与评级（`S+` ~ `F`），同时支持界面快捷微调与本地历史记录。

- **项目路径**：`E:\Gemini project\warframe-riven-ocr`
- **技术栈**：Python 3.12 + FastAPI + Uvicorn + RapidOCR + OpenCV + Pillow；前端使用零构建原生 HTML/CSS/JS。
- **运行方式**：Windows 双击 `start.bat` 自动启动本地服务（`http://127.0.0.1:8765`）并打开默认浏览器；运行时不依赖外部网络或 API Key。

---

## 2. 目录结构

```text
warframe-riven-ocr/
├── start.bat                         # 一键启动 uvicorn 并打开浏览器
├── requirements.txt                  # Python 依赖清单
├── scripts/
│   ├── build_game_data.py            # 从 Public Export（优先读 raw_cache）生成 data/*.json
│   └── raw_cache/                    # 已预下载的原始 JSON（git ignored）
├── data/
│   ├── riven_stats.json              # 7 大类紫卡的精确基准值、单位、正负许可与中英文名称
│   └── weapons.json                  # 全武器中英文名 -> 所属紫卡大类映射库
├── backend/
│   ├── __init__.py
│   ├── app.py                        # FastAPI 应用、API 路由与静态文件托管
│   ├── models.py                     # Pydantic 请求/响应数据结构
│   ├── data_loader.py                # 加载 data/*.json 并提供查询索引
│   ├── card_detector.py              # 紫卡主区域定位与子区域划分
│   ├── vision_features.py            # OpenCV 极性识别（Y/D/—）与等级蓝点计数（0~8）
│   ├── ocr_engine.py                 # RapidOCR 封装与紫底去噪预处理
│   ├── parser.py                     # OCR 文本行结构化解析与武器模糊匹配
│   └── grader.py                     # 紫卡公式计算、等级折算、满级预估与 S+~F 评级
├── frontend/
│   ├── index.html
│   ├── style.css
│   └── app.js
└── tests/
    ├── fixtures/
    │   ├── verglas_card1.jpg         # 真实测试样本 1：冰凇 拆解-顽疾·增幅
    │   └── verglas_card2.jpg         # 真实测试样本 2：冰凇 扩容-恶意·顽疾
    ├── test_grader.py
    ├── test_parser.py
    └── test_e2e_ocr.py
```

---

## 3. 离线游戏数据构建（`scripts/build_game_data.py`）

`scripts/raw_cache/` 下已预先缓存以下 4 个官方导出文件：
- `ExportUpgrades.json`
- `ExportWeapons.json`
- `dict.zh.json`
- `dict.en.json`

`build_game_data.py` 应默认优先读取 `scripts/raw_cache/`（支持 `--fetch` 参数从 `https://browse.wf/warframe-public-export-plus/` 刷新缓存），并生成以下两份离线数据文件：

### 3.1 `data/riven_stats.json`
从 `ExportUpgrades.json` 读取全部 **7 大类紫卡**：
- `rifle`: `/Lotus/Upgrades/Mods/Randomized/LotusRifleRandomModRare`
- `shotgun`: `/Lotus/Upgrades/Mods/Randomized/LotusShotgunRandomModRare`
- `pistol`: `/Lotus/Upgrades/Mods/Randomized/LotusPistolRandomModRare`
- `melee`: `/Lotus/Upgrades/Mods/Randomized/PlayerMeleeWeaponRandomModRare`
- `kitgun`: `/Lotus/Upgrades/Mods/Randomized/LotusModularPistolRandomModRare`
- `zaw`: `/Lotus/Upgrades/Mods/Randomized/LotusModularMeleeRandomModRare`
- `archgun`: `/Lotus/Upgrades/Mods/Randomized/LotusArchgunRandomModRare`

对每个大类的 `upgradeEntries`：
- 提取 `tag`、`canBeBuff`、`canBeCurse`、`upgradeValues[0].value`、`upgradeValues[0].locTag`。
- 利用 `dict.zh.json` 和 `dict.en.json` 映射标准中文名与英文名，并补充常见简中卡面别名（例如：`对科普斯的伤害` / `对克隆尼的伤害` / `对感染者的伤害`、`穿透`、`连击持续时间`、`攻击范围`、`初始连击`、`重击效率`、`滑行攻击时有几率造成暴击`、`暴击几率`、`暴击伤害`、`多重射击`、`触发几率`、`触发时间`、`弹匣容量`、`装填速度`、`最大弹药`、`射速`、`攻击速度`、`投射物速度`、`后坐力`、`变焦`、`伤害`、`近战伤害`、`冲击`、`穿刺`、`切割`、`火焰`、`冰冻`、`电击`、`毒素`、`终结伤害`、`额外连击几率`）。
- 仔细核对 `ExportUpgrades.json` 中每个 `tag` 的单位换算与 Rank 8 满级基准值（通常为 `abs(value) * 9`；百分比类再 `* 100`，但务必对照 `ExportUpgrades.json` 中的原始数值确认 `WeaponPunctureDepthMod`、`WeaponMeleeRangeIncMod`、`WeaponComboDurationMod`、`WeaponInitialComboMod` 等非百分比词条的精确缩放，确保如步枪 `伤害 = 165`、`触发几率 = 90`、`触发时间 = 100`、`弹匣容量 = 50`、`装填速度 = 50`、`派系伤害 = 45`、`穿透 = 2.7` 等与游戏面板一致）。
- 为每条词条标明：
  - `unit`: `"percent"` | `"faction_multiplier"` | `"meters"` | `"seconds"` | `"flat"`
  - `invert_sign`: 布尔值（如 `WeaponRecoilReductionMod` 后坐力，卡面显示 `-后坐力` 为正面增益、`+后坐力` 为负面减益）

### 3.2 `data/weapons.json`
- 基于 `ExportUpgrades.json` 各紫卡的 `compatibleItems`（以及 `ExportWeapons.json` 的 `productCategory` / `SentinelWeapons` 对应关系）构建全武器映射。
- 每条武器记录包含：`zh`（基础中文名）、`en`（基础英文名）、`category`（7 大类之一）、`aliases`（去变体前后缀与常见写法）。
- 确保守护武器（如 `冰凇` / `Verglas` -> `rifle`、`扫除者` -> `shotgun` 等）以及组合枪/组合近战/Archwing 枪械均正确归类。

---

## 4. 视觉识别与解析管线

### 4.1 卡片区域定位（`backend/card_detector.py`）
- 兼容两种输入：
  1. 已裁剪好的单张紫卡截图（宽高比约 `0.62 ~ 0.85`，如测试样本 `verglas_card1.jpg` / `verglas_card2.jpg`）；
  2. 带有游戏 UI 背景的较大截图（通过紫卡外框紫光/暗色文本面板定位主卡片矩形并裁剪）。
- 输出标准化卡片图与关键 ROI：右上角极性+容量区、中部文本区、底部段位/循环区、最底部等级蓝点条。

### 4.2 视觉特征识别（`backend/vision_features.py`）
- **等级识别（0~8 级）**：
  - 扫描卡片底部水平蓝点槽区域，统计高亮度青蓝色发光圆点数量（0~8）；
  - 与 OCR 识别到的右上角容量（`10 ~ 18`）做交叉校验（满级 8 对应容量 18；若容量清晰且与圆点相差较大，给出合理融合优先级）。
- **极性识别**：
  - 截取右上角容量数字右侧的极性图标区域，提取二值轮廓/形状特征，区分 `vazarin`（D，圆角倒三角/盾形）、`madurai`（Y/V 叉形）、`naramon`（横杠 `—`），无法确认时返回 `unknown`。

### 4.3 OCR 与预处理（`backend/ocr_engine.py`）
- 单例初始化 `RapidOCR()`（完全离线运行）。
- 针对紫卡深色网格底纹+淡紫色字体，实现合适的图像预处理（必要时适度放大与对比度增强），保留每行文本的坐标框与置信度供解析器按纵坐标排序与分栏。

### 4.4 文本结构化解析（`backend/parser.py`）
- 纯逻辑模块（不直接依赖 OpenCV/RapidOCR，便于单元测试）。
- 按纵坐标聚类并划分：
  - **顶部容量**：提取 `10~18` 整数。
  - **标题行合并**：自动将跨 2 行的紫卡全称拼接（如 `冰凇 拆解-顽疾·增` + `幅` -> `冰凇 拆解-顽疾·增幅`）。
  - **武器名与大类匹配**：先按最长前缀匹配 `weapons.json`（注意：RapidOCR 有时会省略武器名与紫卡后缀间的空格，且可能把生僻字误识，如实测中 `冰凇` 被识别为 `冰淞` 或 `冰松`），因此必须支持「无空格前缀切分 + 模糊匹配（含同音/形近字如 淞/松→凇）」，返回 `weapon_zh`、`weapon_en`、`category`、`weapon_match_confidence`。
  - **词条解析**：
    - 支持 `±数值% 词条名`、`x1.51 对科普斯的伤害` / `×0.78 对克隆尼的伤害`、`+2.4 穿透`、`+5.6秒 连击持续时间`、`+1.8米 攻击范围` 等格式（注意数值与中文之间可能无空格，如 `x1.51对科普斯的伤害`、`+169.2%伤害`、`+92%火焰伤害`，且词条前可能有锁图标、词条中间可能有元素图标或鼠标指针）；
    - 自动兼容全角符号（`＋`/`－`/`％`/`×`/`．`）及 OCR 常见错字纠偏；
    - 正确识别正负属性归属（含 `x1.xx` > 1 为正、`x0.xx` < 1 为负，以及 `-后坐力` 为正、`+后坐力` 为负）。
  - **底部栏**：解析 `段位 N`（MR）与循环次数（注意循环图标常被 OCR 误识为前后缀字母如 `O19`、`O31`、`96G`，需剥离非数字图标误识字符并提取正确循环次数）。

---

## 5. 数值计算与评级引擎（`backend/grader.py`）

- **默认倾向系数**：`1.20`（4 星统一倾向，同时支持请求传入自定义 `disposition`）。
- **词条组合系数**：
  - 2 正 0 负：正 `0.99`
  - 2 正 1 负：正 `1.2375`，负 `0.495`
  - 3 正 0 负：正 `0.75`
  - 3 正 1 负：正 `0.9375`，负 `0.75`
- **等级系数**：`rank_factor = (rank + 1) / 9.0`（`rank` 为 `0..8`）。
- **单条理论区间**：
  - `mid = base_r8 * disposition * combo_mult * rank_factor`
  - `min_val = mid * 0.90`，`max_val = mid * 1.10`
  - `delta_pct = (effective_val / mid - 1.0) * 100.0`
  - `percentile = (effective_val - min_val) / (max_val - min_val) * 100.0`
- **派系歧视伤显示值转换**：
  - 正词条 `x1.51` -> `effective_val = 51.0`；展示区间转回 `x(1 + min/100)` ~ `x(1 + max/100)`；
  - 负词条 `x0.78` -> `effective_val = 22.0`；展示区间转回 `x(1 - max/100)` ~ `x(1 - min/100)`。
- **档位划分**：
  - 正词条：`quality = delta_pct`；负词条：`quality = -delta_pct`（扣减越接近 0.9x 下限，档位越高）：
    - `S+`: `>= +8.0%`
    - `S`: `+5.0% ~ +8.0%`
    - `A`: `+2.0% ~ +5.0%`
    - `B`: `-2.0% ~ +2.0%`
    - `C`: `-5.5% ~ -2.0%`
    - `D`: `-8.0% ~ -5.5%`
    - `F`: `< -8.0%`
- **异常越界标记**：若 `effective_val` 超出 `[min_val * 0.985, max_val * 1.015]`（保留游戏小数四舍五入容差，派系伤保留 `±0.6` 百分点容差），标记 `out_of_range = true` 并给出中文提示。
- **未满级预估**：若 `rank < 8`，计算 `projected_max_val = effective_val * 9.0 / (rank + 1)`。

---

## 6. API 契约（`backend/app.py`）

- `GET /`：托管 `frontend/index.html`（静态资源挂载 `/static`）。
- `GET /api/metadata`：返回 7 大类名称、各类词条列表与基准值、武器字典精简列表、默认倾向 `1.20`。
- `POST /api/recognize`：接收 `multipart/form-data`（字段 `file`，可选 `disposition` 默认 `1.20`），返回完整识别与评级 JSON（含 `weapon`, `riven_name`, `category`, `polarity`, `capacity`, `rank`, `mr`, `rerolls`, `stats[]`, `warnings[]`, `raw_ocr[]`）。
- `POST /api/grade`：接收前端编辑后的结构化紫卡 JSON（`category`, `rank`, `disposition`, `stats[]`），纯计算并返回最新区间与评级结果。

---

## 7. 前端页面设计（`frontend/`）

- **视觉风格**：Warframe 暗紫科技风（深炭黑背景 + 柔和紫晶边框与清晰可读的高对比度文字，层级分明、不花哨）。
- **核心交互**：
  - **上传与粘贴区**：全局监听 `Ctrl+V` 剪贴板图片粘贴，同时支持拖拽上传、点击选图与当前截图预览；识别中显示清晰加载状态。
  - **卡面摘要与快捷修正区**：武器名（附带匹配的英文名，支持搜索选择）、紫卡全称、武器大类下拉框、极性切换（Y/D/—）、等级（0~8）、段位、循环次数、倾向系数（默认 1.20 可改）。
  - **词条数值评级表**：每条词条支持即时修改词条类型、正/负切换、数值输入，并配备可视化区间进度条（Min → Mid → Max 位置点）、偏差百分比、彩色档位徽章（`S+`~`F`）、越界黄色警告及未满级时的满级预估值；支持增删词条。任何修改自动防抖调用 `/api/grade` 实时刷新评级。
  - **历史记录面板**：识别成功后自动保存到 `localStorage`（带轻量缩略图、武器名、时间戳与词条摘要），支持点击回看、单条删除与一键清空。

---

## 8. 验收标准与测试要求

必须通过 `pytest` 全部单元测试与真实样本端到端测试：
1. **`tests/fixtures/verglas_card1.jpg`**：
   - 识别武器：`冰凇`（自动匹配大类 `rifle`）
   - 极性：`vazarin`（D）、等级：`8`、段位：`9`、循环：`19`
   - 4 条词条完整准确：`x1.51 对科普斯的伤害`、`+102.7% 触发时间`、`+169.2% 伤害`、`-73.4% 触发几率`
   - 在 `1.20` 倾向计算下 4 条均 `out_of_range == False`。
2. **`tests/fixtures/verglas_card2.jpg`**：
   - 识别武器：`冰凇`（自动匹配大类 `rifle`）
   - 极性：`vazarin`（D）、等级：`8`、段位：`9`、循环：`31`
   - 4 条词条完整准确：`+94.8% 触发几率`、`+53.9% 弹匣容量`、`+103.9% 触发时间`、`-42.1% 装填速度`
   - 在 `1.20` 倾向计算下 4 条均 `out_of_range == False`。
3. **`tests/fixtures/verglas_card3.jpg`**（含词条锁图标、火焰图标与鼠标指针遮挡）：
   - 识别武器：`冰凇`（自动匹配大类 `rifle`）
   - 极性：`vazarin`（D）、等级：`8`、段位：`9`、循环：`96`
   - 4 条词条完整准确：`+203.6% 伤害`（S+ 档，贴近上限 +204.2%）、`x1.51 对科普斯的伤害`、`+92% 火焰伤害`、`-83.5% 触发几率`
   - 在 `1.20` 倾向计算下 4 条均 `out_of_range == False`。
4. **API 与前端可用性**：FastAPI TestClient 测试 `/api/metadata`、`/api/recognize`、`/api/grade` 与 `/` 均返回 200 且结果结构合法。
