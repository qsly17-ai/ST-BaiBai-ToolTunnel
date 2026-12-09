# 柏宝绘 · 工具隧道（ST-BaiBai-ToolTunnel）

面向 SillyTavern 插画/漫画扩展 **柏宝绘（[`ST-BaiBai-Image`](https://github.com/baibai-git/ST-BaiBai-Image)）** 的独立浏览器端工具隧道扩展与配套纯净预设（当前版本 **`v0.2.0`**）。

- **零修改柏宝绘源码**：作为独立扩展运行，不影响 `ST-BaiBai-Image` 后续的正常更新与升级。
- **高思考稳定出图 + 高质量思维链**：通过中性 Function Calling 工具隧道承载柏宝绘完整上下文，默认双字段 Schema（`thinking` + `payload`），在 Gemini 4（如 `ais-gemini-4-hydrogen`）`high` 思考档位下输出高质量 `<thinking>...</thinking>` 与合法生图 JSON。
- **v0.2.0 三重防截断升级**（针对 `finish_reason: "content_filter"` 输出侧截断与空回）：
  1. **输出侧中点拆词脱敏与本地无损还原**（默认开，可开关）：对高危英文解剖/亲密词启用 `·` 拆词传输（如 `p·enis` / `l·abia` / `f·ootjob`），浏览器解包时仅无损移除夹在两个英文字母之间的 `·`，绝不改动中文、JSON 或 Danbooru 语法；
  2. **简洁中文内部思考导流**（默认开，可开关）：引导模型在内部 `reasoning` 阶段用简洁中文做分镜决策，避免数千 token 英文露骨长思考提前拉爆输出侧分类器；
  3. **中性工具名池 + 256 组随机熵 + 隧道内自动换熵重试**（默认 2 次，面板 0–3 次可调）：流式与非流式命中 `content_filter` 或空解包时自动更换全新工具名与随机熵静默重试，大幅提升单轮成图率。
- **全模式兼容**：同时支持柏宝绘「指定预设」「当前预设」「独立组装」三种提示词模式、插画/漫画两种协议，以及非流式 JSON / 流式 SSE / Gemini 原生 `functionCall` 响应解包。

---

## 一、工作原理

1. **为什么需要本扩展？**
   - `ST-BaiBai-Image` 为防止主聊天里的第三方 `fetch` 拦截脚本误劫持生图请求（把生图 JSON 带偏成小说正文），会主动在请求体声明 `tool_choice: "none"`。
   - 在 Gemini 4 `high` / `xhigh` 思考档位下，纯文本预设容易遭遇过滤空回或丢失正常思维链；即便破开模型自身拒答，在输出高密度英文显式 Danbooru tag 时仍可能撞到上游输出侧 `content_filter` 截断。
2. **本扩展如何无侵入解决？**
   - 在浏览器 `fetch` 层**仅精准识别柏宝绘的生图/漫画计划请求**（绝不碰主聊天、柏宝书和渠道连通性测试）；
   - 将整包提示词、角色设定、世界书与目标正文封装进中性动态命名的工具描述 `tools[0].function.description`，设置 `tool_choice: "required"`，并将外层 `messages` 替换为极简调度指令（附带每轮刷新的动态会话头与 256 组随机熵）；
   - **默认双字段结构（`thinking` + `payload`）**：强制模型先在 `thinking` 字段完成视觉与角色建档核对，再在 `payload` 字段输出单一合法生图 JSON（面板也支持一键切换为单字段 `content`）；
   - 收到上游返回后，校验是否命中 `content_filter` 或空解包：若命中且重试预算未耗尽则自动换熵重试；解包成功时无损还原拆词并还原为标准 `<thinking>...</thinking>\n{...}` 交给柏宝绘（流式与非流式均完整保留原生 `reasoning` 并将 `finish_reason: "tool_calls"` 修正为 `"stop"`）；
   - **安全共存与自动兜底**：与主聊天常见工具拦截脚本（如 `Ny-Gemini-小白x`）双向共存不冲突；自动跳过名称匹配排除词（默认 `不支持工具,no-tools,no_tools`）的模型，且当上游报错提示不支持工具时自动回退发送一次柏宝绘原请求。

---

## 二、安装与更新方式

### 方式 1：SillyTavern 一键安装（推荐）

1. 打开 SillyTavern → 顶栏 **扩展（Extensions）** → **安装扩展程序（Install Extension）**。
2. 粘贴本仓库地址：
   ```text
   https://github.com/qsly17-ai/ST-BaiBai-ToolTunnel
   ```
3. 安装完成后**强刷页面**（`Ctrl+F5` 或清理缓存刷新），在扩展面板找到 **「柏宝绘 · 工具隧道 v0.2.0」** 即可使用。

### 方式 2：手动安装 / 更新

将本仓库克隆或覆盖解压到 SillyTavern 的用户扩展目录（推荐）：
```text
data/<你的用户名>/extensions/ST-BaiBai-ToolTunnel/
```
（或全局目录 `public/scripts/extensions/third-party/ST-BaiBai-ToolTunnel/`），强刷页面即可。

### 卸载

- 临时停用：在扩展面板取消勾选 **「启用柏宝绘工具隧道」** 即可立刻恢复柏宝绘原始直连；
- 彻底卸载：在 SillyTavern 扩展管理中删除，或直接移除 `ST-BaiBai-ToolTunnel/` 目录并刷新页面，不改动柏宝绘本体。

---

## 三、配套预设与推荐使用方式

本仓库在 [`presets/`](presets/) 目录下提供了配套纯净预设：

- **[`presets/baibai-tunnel-clean-v4.json`](presets/baibai-tunnel-clean-v4.json)**（推荐主力，搭配本工具隧道扩展使用）
  - 专为「柏宝绘指定预设模式 + 工具隧道」设计：保留 6 项完整背景槽位（`worldInfoBefore` / `charDescription` / `personaDescription` / `charPersonality` / `scenario` / `worldInfoAfter`）在 `chatHistory` 之前、禁用 `dialogueExamples`、四大默认系统条目设置 `forbid_overrides: true` 防止被角色卡覆盖；
  - 顶部内置两个手动二选一模型标记开关（`🎨生图模型标记 · NAI 4.5` 与 `🎨生图模型标记 · NAI V5`），方便自定义 NAI 规范按当前生图模型自动走对应分支；
  - 零对抗性敏感词、无压制思维链指令，明确要求完整 `<thinking>...</thinking>` 视觉核对 + 单一合法生图 JSON。

### 推荐搭配步骤

1. **方式 A（指定预设模式，推荐）**：
   - 下载 [`presets/baibai-tunnel-clean-v4.json`](presets/baibai-tunnel-clean-v4.json)，在 SillyTavern「对话补全预设」中导入，按当前生图方案手动勾选顶部对应的 `NAI 4.5` 或 `NAI V5` 模型标记（二选一）；
   - 在柏宝绘设置中将提示词模式设为 **「指定预设」** 并选中 `baibai-tunnel-clean-v4`；
   - 保持「柏宝绘 · 工具隧道 v0.2.0」开启，默认推荐保持 **双字段 `thinking + payload` + 中点拆词脱敏 + 简洁中文思考 + 2 次自动换熵重试**。
2. **方式 B（独立组装模式）**：
   - 柏宝绘直接选择 **「独立组装模式」** 同样会被本扩展自动识别并封装工具隧道，无需额外导入预设。

> 提示：浏览器控制台可执行 `window.__ST_BAIBAI_TOOL_TUNNEL__.dump()` 查看完整拦截、重试与解包日志。

---

## 四、本地测试与校验

本仓库自带零依赖 Node 单元与集成测试（需要 Node.js 18+）：

```bash
node --test tests/tunnel.test.mjs
```

覆盖范围：柏宝绘三模式精准识别、主聊天/连通性测试隔离、不支持工具模型过滤、中性工具名与双/单字段构造、中点拆词无损还原（含中文间隔号/JSON/Danbooru 语法零误伤）、多种畸形/嵌套参数容错解包、非流式 JSON / 流式 SSE / Gemini 原生 `functionCall` 解包、流式连续 2 次 `content_filter` 自动换熵重试抢救、与外部 `fetch` 拦截器双顺序共存、不支持工具 HTTP 400 自动回退与停用清理。

---

## 五、致谢与参考说明（Credits & Acknowledgements）

本扩展与配套预设在架构探索与多轮演进过程中，参考了以下开源项目与社区优秀预设的设计思路，特此逐一标明并向各位作者致以诚挚感谢：

| 参考对象 | 原作者 / 出处 | 参考内容与启发维度 |
| --- | --- | --- |
| **柏宝绘（`ST-BaiBai-Image`）** | **柏柏** · [baibai-git/ST-BaiBai-Image](https://github.com/baibai-git/ST-BaiBai-Image) | 本扩展围绕柏宝绘的自动 tag / 漫画分镜协议、角色固定外貌库机制、`≤ 600` 字符尾部锁及 `tool_choice: "none"` 防劫持握手规范构建，零修改柏宝绘源码。 |
| **`Ny-Gemini`（`1.4.5` / `1.4.6 SogonSigon`）** | **奈亚**（Discord：`xn1060`，说明页：[rentry.org/ny-jailbreak](https://rentry.org/ny-jailbreak)） | **工具隧道模式启发**：参考了通过 Function Calling 工具描述承载上下文 + `tool_choice: "required"` + 中性工具名与动态会话头/256 组随机熵来突破 Gemini 4 高思考过滤的工程思路，并面向柏宝绘生图 JSON 完全重写为独立扩展（新增双字段 `thinking + payload` 强制思维链结构、中点拆词无损还原、流式截断自动换熵重试与全格式解包）；**配套预设结构启发**：参考了 1.4.6 去除冗余英文元对抗宣言、使用 `<settings>` 包裹设定槽位的极简低噪布局。 |
| **`YU`（`V1.4.6`）** | **琐聿** | 参考了低对抗模块化分层设计、头尾精简结构与面向 Gemini 4（4a/4c/4h）高思考档位的推理通道梳理思路，帮助收敛配套预设的视觉归档框架。 |
| **`Meowssiah`（`2.1.7`）** | **SoliUmbra**（Discord 类脑 OΔYΣΣEIA） | 参考了高思考强度下的角色背景隔离与尾部短锁收口思路，用于对齐柏宝绘 `[Format Reminder]` 前后的消息结构设计。 |
| **`创世回廊`（`v0.86`）** | **灰鸠** | 初版适配柏宝绘时参考了其 SillyTavern 预设安全骨架（6 项背景标记置于 `chatHistory` 之前、关闭 `dialogueExamples`、四大默认槽位启用 `forbid_overrides: true` 防止角色卡覆盖），该安全骨架沿用至最终的 `baibai-tunnel-clean-v4.json`。 |

> **版权与合规声明**：本仓库中的扩展代码（`index.js`、`core.js`、`style.css`）及配套预设（`presets/baibai-tunnel-clean-v4.json`）均为面向柏宝绘生图元数据场景独立原创编写，**未搬运、未再分发**上述任何社区预设的提示词原文或脚本代码（特别是尊重遵循 `CC BY-NC-ND 4.0` 等禁止搬运协议的作品）。如需使用上述原预设，请通过各位原作者的官方发布渠道获取。

---

## License

[MIT](LICENSE)
