# 配套预设说明

## 推荐预设

- **`baibai-tunnel-clean-v4.json`**（主力配套预设）
  - 专为 **柏宝绘（`ST-BaiBai-Image`）「指定预设模式」 + `ST-BaiBai-ToolTunnel` 工具隧道扩展** 设计。
  - **特点**：
    1. 完整保留 6 项 SillyTavern 背景槽位（`worldInfoBefore`、`charDescription`、`personaDescription`、`charPersonality`、`scenario`、`worldInfoAfter`）于 `chatHistory` 之前，禁用 `dialogueExamples`，并对 `main` / `nsfw` / `jailbreak` / `enhanceDefinitions` 设置 `forbid_overrides: true` 防止角色卡覆盖。
    2. 极简无对抗词，移除了会压掉思维链的指令（如 `thinking omitted`），明确要求输出完整 `<thinking>...</thinking>` 视觉核对与单一合法生图 JSON。
    3. 与工具隧道默认「双字段 `thinking + payload`」配合时，在 Gemini 4（如 `ais-gemini-4-hydrogen`）`high` 思考下可稳定输出生图 tag 与高质量思维链。
    4. 顶部内置两个手动二选一生图模型标记条目（均默认关闭，勿同时开启）：
       - `🎨生图模型标记 · NAI 4.5（手动二选一，勿与V5同开）` → 注入 `[ACTIVE IMAGE MODEL: NAI 4.5 / V4.5]`，让自定义规范锁定 **Branch A（NAI 4.5）**；
       - `🎨生图模型标记 · NAI V5（手动二选一，勿与4.5同开）` → 注入 `[ACTIVE IMAGE MODEL: NAI 5 / V5]`，让自定义规范锁定 **Branch B（NAI V5）**。

## 导入方法

1. 在 SillyTavern 顶栏打开 **对话补全预设（Chat Completion Presets）** → 点击导入，选择 `baibai-tunnel-clean-v4.json`。
2. 按柏宝绘当前使用的生图模型，在预设顶部手动开启 **`🎨生图模型标记 · NAI 4.5`** 或 **`🎨生图模型标记 · NAI V5`**（二选一，勿同时开启）。
3. 在柏宝绘插件设置中，将提示词模式切换为 **「指定预设」**，并选择 **`baibai-tunnel-clean-v4`**。
4. 确认已安装并启用 **「柏宝绘 · 工具隧道」** 扩展即可。

## 参考预设与致谢

本配套预设的架构演进参考了以下社区作品的设计思路（全部内容均为面向柏宝绘视觉元数据提取场景原创重写，未搬运任何原预设提示词原文或脚本）：

- **`ST-BaiBai-Image`（柏宝绘）** — 作者：**柏柏**（[GitHub](https://github.com/baibai-git/ST-BaiBai-Image)）
- **`Ny-Gemini`（`1.4.5` / `1.4.6 SogonSigon`）** — 作者：**奈亚**（Discord：`xn1060`，说明页：[rentry.org/ny-jailbreak](https://rentry.org/ny-jailbreak)）
- **`YU`（`V1.4.6`）** — 作者：**琐聿**
- **`Meowssiah`（`2.1.7`）** — 作者：**SoliUmbra**（Discord 类脑 OΔYΣΣEIA）
- **`创世回廊`（`v0.86`）** — 作者：**灰鸠**
