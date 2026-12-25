# 工作区会话自动收尾

> 一句话：本工作区的所有会话都完成（结束）后，自动、串行执行两段收尾命令——先组件化整理，再批判式提交推送。

[简体中文](README.md) · [English](README.en.md)

![DSH](https://img.shields.io/badge/DSH-DeepSeek%20Harness-1F6FEB?style=flat-square)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ESM-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Cordis](https://img.shields.io/badge/Cordis-plugin-FF6B6B?style=flat-square)
![tests](https://img.shields.io/badge/tests-42-brightgreen?style=flat-square)
![license](https://img.shields.io/badge/license-MITNC--1.0-red?style=flat-square)

一个 DeepSeek Harness（DSH）插件。本工作区的所有会话都完成（结束）后，自动、串行地调用两段命令：

1. `git diff` 将公共函数整理到 utils 相关模块中，要求在组件化、模块化的指导思路下举一反三，以此类推；
2. 调用技能 `cc-git-commit` 同步并推送代码，分批，注意 diff 的过程中批判下、看看有没有隐患、bug、遗漏。

## 触发条件

以下条件同时满足才启动：

- **本项目内所有会话都空闲**：本项目（同一工作区）里没有会话在跑 `turn`（`agent.status === 'running'`，含等审批/等回答），也没有任何排队输入。别的项目的会话在跑与本项目无关，不等。
- **同项目独占**：本项目内只要有**别的会话（含它的子代理）还在跑**，就放弃本次收尾——不排队、不重排计时，等于没来过。等别人跑完、或你下次有活动再重新起算；这样才能保证同项目永远只有一条收尾链在动，不会两个子代理抢同一个仓库。项目归属只按 workspaceId、或会话自己的 `header.cwd` 精确判断；**不拿默认目录兜底**，所以别的项目在跑绝不会拦到你（刚新建、还没确定目录的会话也不会被误算进某个项目）。
- **静默期**：本项目最后一次动静之后，还要整整 `idleMs`（默认 **20 分钟**）一次动静都没有。继续说话、开新会话、别的会话干活、工具调用——任何一样都算动静，**计时归零**。这是为了避免你干完一段、过几分钟又灵光一闪回来接着干时，和已经在跑的收尾子代理撞车。
- **活必须真干完**：该会话最近一次 `turn/end` 的结束原因是 `completed`。被额度卡断（`error`）、用户主动中断（`aborted`）一律不触发——没干完就不进收尾。
- **工作区已激活自动收尾**：默认全部激活；在「设置 → 工作区会话自动收尾」或插件「配置」页逐个开关，关闭的工作区自动跳过。只拦自动触发。
- 会话所在目录是 Git 仓库，且有改动。
- 本会话至少发生过一次工具调用。纯问答不触发。

同一工作区**只由最后一个完成的会话发起一条收尾链**，不是每个会话各跑一遍：A、B 先结束时若还有会话在跑就不动；等最后一个会话 C 结束、发现本工作区所有会话都空闲，才由 C 发起这一次收尾（`git diff` 是工作区级的，会把本工作区所有改动一起收拾）。收尾链正在跑时，同工作区再有会话结束也不会重复发起。本项目内本轮没有任何 `completed` 的会话（全被额度卡断/中断）则不发。

## 工作方式

```
本项目内所有会话都空闲 ──▶ 静默 20 分钟无任何动静（有动静就归零）
                                            │
                                            ▼
                              判定：Git 仓库 && 有改动 && 调过工具 && 活干完
                                            │
                                            ▼
                                 收尾新会话 A：组件化整理
                                            │ await result
                                            ▼
                                 收尾新会话 B：批判提交
                                            │
                                            ▼
                                           链完成
```

- 判定通过后打开收尾新会话 A，执行「组件化整理」：把 `git diff` 里的公共函数收进 utils / 公共模块。
- A 结束后打开收尾新会话 B，执行「批判提交」：调 `cc-git-commit` 分批审 diff、提交、推送。
- 两步各是一句原话，在 `stages` 里配置。收尾新会话从空对话开始，**只收到这一句，没有任何额外提示词**；自己看 `git diff`，结合仓库上下文干活。
- 收尾新会话继承父会话的 preset 与模型，不会被 profile 的默认值降级。
- 同一轮工作只收尾一次。链结束（完成或失败）后，只要没再出现新的工具调用，静默期到点也不会把同一轮再收尾一遍；用户后续又让 AI 干活（发生工具调用，即新工作），才允许起下一条链。手动 `/finish` 不受此限。链状态落盘，DSH 重启后从状态文件恢复。
- 任务会话里 AI 提问时回合不结束，收尾链不会启动；它不替你回答。

## 快速开始

```sh
# 直接从 GitHub 安装（命令行管理的 profile，如 web / main）
dsh plugin --profile <你的profile> add github:gpboyer2/dsh-finish-line

# 本地开发：克隆到 ~/.dsh/plugins/dsh-finish-line，改用本地软链安装
git clone https://github.com/gpboyer2/dsh-finish-line.git ~/.dsh/plugins/dsh-finish-line
dsh plugin --profile <你的profile> add link:$HOME/.dsh/plugins/dsh-finish-line

# 完整重启 DSH —— Host 插件只在启动时加载
```

`desktop` profile 由 DeepSeek Harness.app 独占，命令行会被拒。桌面版手动三步：在 `~/.dsh/profiles/desktop/node_modules/` 下建同名软链、`package.json` 的 `dependencies` 加 `"dsh-finish-line": "link:/绝对路径"`、`dsh.profile.bundles` 末尾加 `"dsh-finish-line"`，再重启。在应用内「插件」页安装也一样。

包内的 `cordis.patch.yml` 自动插入插件行并把执行器设为 `session`，不用手改 profile 的 patch 文件。

验证：在一个有改动的 Git 仓库里让 AI 干一件带工具调用的小活，然后输入 `/finish`（不等 20 分钟），看 `~/.dsh/logs/finish-line.log` 是否出现「启动收尾链」，以及两步的「已在新会话 … 开始」。

首次安装建议先 `dryRun: true`：只写日志、不动代码，确认触发时机后再关掉。

## 核心功能

| 能力 | 说明 |
| --- | --- |
| 自动触发 | 触发条件全部满足才动手，不做模糊判断。 |
| 静默期 | 本项目 20 分钟没有任何动静才启动收尾；任何活动都重置计时，避免和回来接着干的你撞车。 |
| 手动提前收尾 | 在任意会话输入 `/finish`，跳过静默期立即启动本项目收尾；同一项目共享一条链，重复触发会被拒。 |
| 工作区激活 | 默认所有工作区都激活自动收尾；在「设置 → 工作区会话自动收尾」或插件「配置」页逐个开关。列表实时列出 DSH 全部工作区，新增 / 改名 / 删除即时反映，保存即生效。 |
| 两步串行 | 前一步的新会话结束后才开下一个；顺序在 `stages` 里改。 |
| 收尾会话置顶 | 每开一个收尾会话就立即置顶，排在所在工作区会话列表最前面；链跑完仍保持置顶。 |
| 全新会话 | 不继承聊天记录、不预置上下文，只发步骤原话，一个字不多。 |
| 模型继承 | `agentOptions: null`，沿用父会话的模型与推理档。 |
| 两种执行器 | `session`（默认，两个新会话，侧栏可见）或 `subagent`（侧栏不列）。 |
| 人格必然介入 | 子代理汇报「定不了 / 需要拍板」→ 蒸馏人格必然拍板，决定发回同一子代理；session 模式的收尾提问必然由人格代答。**没有开关，是必然业务。** |
| 断点恢复 | 链状态落盘，保留 7 天、最多 300 条。 |
| 代答可见 | 人格代答时，问题、全部选项、人格选择会作为一条消息写进收尾会话，肉眼可见；同时落 JSONL 台账。 |
| dry-run | 只写判定与日志，不启新会话、不改代码。 |
| 零依赖 | 只用 DSH 注入的宿主服务与 Node 内置模块。 |

## 手动提前收尾

不想等 20 分钟时，在**任意一个本项目会话**里输入：

```
/finish
```

`/` 菜单里能看到「立即启动本项目收尾：组件化整理 + 批判提交（不等静默期）」。

- **每个会话都能用**，但**整个项目共享同一个收尾标记**：本项目已经有一条收尾链在跑，再点会被拒绝（「本项目已有收尾链在跑」），不会几个会话各跑一遍。
- **只认两件事**：① 本项目的收尾链是否正在运行——在跑就提示「正在运行，等它结束即可（不用再点）」；② 工作区有没有未提交改动——有就立刻启动。不再看「本轮有没有工具调用」「有没有 `completed` 回合」「别的会话是否在跑」：你主动触发，就按你的意图办。
- 你只会看到两种结果：**允许触发**（「工作区有 N 项未提交改动，已启动收尾」）或 **正在运行**（「收尾② 组件化整理 正在运行，等它结束即可」）。工作区干净或不是 Git 仓库时也会明确说一句，不会点了没反应。
- 「正在运行」只在**子代理真的还在跑**时才提示：插件直接扫描所有活着的 agent，本项目内除自己以外只要还有 agent 在 running（包括别的会话的子代理），就提示「正在运行，等它结束即可」；僵尸链（链标死但子代理早停）不算。DSH 重启后从磁盘恢复的 running 链一律标死。
- 触发的就是同一条链：组件化整理 → 批判提交，`git diff` 是工作区级的，把这个项目所有会话的改动一起收拾。
  - 也可以走 HTTP：`POST /api/finish-line.trigger`，body `{"sessionId":"session-..."}`，返回 `{"ok":true|false,"text":"..."}`。给将来的会话按钮或外部脚本用。

## 自动收尾激活

在**设置**里打开「工作区会话自动收尾」，或在「插件」页打开「工作区会话自动收尾」的**配置**，页面会实时列出 DSH 当前的全部工作区：

- **默认所有工作区都激活**：每个工作区默认参与自动收尾，页面上的开关全部打开。
- 关掉某个工作区的开关 = 停用：该工作区的会话结束后**不会自动启动收尾**；再打开 = 恢复自动收尾。
- 列表直接订阅 DSH 的工作区实时流，新增、改名、删除都会立刻反映，不用刷新页面。
- 开关保存即生效，不用重启 DSH；未激活记录落在 `~/.dsh/finish-line.activation.json`（可用 `activationFile` 改位置）。
- 每次切换成功后，页面顶部会弹出一条提示（如「已停用『某某工作区』的自动收尾，已生效」）；保存失败会提示未生效。
- 匹配用工作区规范路径：工作区改名不影响激活状态；工作区被删掉后未激活记录仍保留，显示在页面底部「已不在 DSH 工作区列表中的停用记录」，打开开关即可恢复。
- **只拦自动触发**。手动在会话里输入 `/finish`（或调用 HTTP 触发接口）仍按你的明确指令启动收尾。

## 配置

在 `~/.dsh/profiles/desktop/cordis.patch.yml` 里覆盖插件行的 `config:`：

```yaml
- id: finish-line
  name: dsh-finish-line
  config:
    enabled: true
    executor: session       # subagent | session
    dryRun: false
    requireToolCall: true
```

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关。 |
| `executor` | `session` | `session`：两个全新顶层会话，侧栏可见；`subagent`：进程内 spawn，空对话，侧栏不列。 |
| `dryRun` | `false` | 只写日志、不真跑。 |
| `idleMs` | `1200000`（20 分钟） | 静默期：本项目最后一次动静后要静多久才收尾。任何活动都重置计时。 |
| `requireToolCall` | `true` | 本会话至少一次工具调用才触发。 |
| `maxChainAgeMs` | `21600000` | 一条链最长存活 6 小时，超时不再恢复。 |
| `gitTimeoutMs` | `8000` | `git status` / `git diff` 的单次超时。 |
| `stages` | 两句原话 | `[{ id, titlePrefix, prompt }]`，每步一句，顺序与文案都在这里改。 |
| `subagent.provider` | `spawn` | 进程内子代理后端名。 |
| `subagent.agentOptions` | `null` | `null` = 不传，继承父会话模型。 |
| `subagent.decideKeywords` | 见源码 | 哪些汇报算「定不了」。命中则人格**必然**拍板，没有开关。 |
| `subagent.decideMaxWaitMs` | `600000` | 拍板发回后等它这一轮的上限。拍板失败 → 链标 `failed`，卡点原文写进日志，绝不静默跳过。 |
| `persona.file` | 仓库内 `persona/persona.md` | 蒸馏人格产物，随本仓库分发。读不到/为空 = 安装损坏，报错；**没有内置假人格兜底**。 |
| `persona.maxContextBytes` / `maxOutputTokens` | `24576` / `700` | session 模式代答的会话摘要上限 / 单次输出上限。 |
| `persona.timeoutMs` / `retries` | `90000` / `1` | 人格调用的超时与重试。 |
| `logFile` | `~/.dsh/logs/finish-line.log` | 日志位置。 |
| `decisionsFile` | `~/.dsh/finish-line.decisions.jsonl` | 决策台账：人格代答/拍板的完整记录，一行一次决策。 |
| `activationFile` | `~/.dsh/finish-line.activation.json` | 自动收尾的工作区激活状态；默认全部激活，只保存未激活的工作区，由设置页 / 插件配置页写入。 |

**人格的四条铁律（2026-11-25 用户定死，不可配置）：**

1. 收尾步骤（组件化整理或批判提交）遇到需要用户拍板的事，**必然**把蒸馏人格请出来判定：`session` 模式下代答收尾会话的提问，`subagent` 模式下决定发回同一个子代理继续。不给子代理任何额外提示词，也不靠开关。
2. 人格**不绑定任何特定机器上的离线模型**。推理路由跟随宿主 `agentDefaultModel` 的当前选择（GUI 里选的默认模型），换环境自动换。
3. 蒸馏人格产物 `persona/persona.md` **在本仓库里**，装上就有；不是 `~/.dsh` 下的散落文件，也没有「还没蒸馏就先用内置兜底」这一说。
4. 拍板/代答失败不作假成功：subagent 模式链停下并把卡点原文写进日志，session 模式交回真人。

人格文件是「拍板判据库」而不是人物传记——按用户的真实 pushback 建模为「意图 + 满足判据 + 触发条件」，每条判据附语料证据。要重蒸馏，改 `persona/persona.md` 即可，代码不用动。

## 两种执行器

| | `subagent` | `session`（默认） |
| --- | --- | --- |
| 形态 | 进程内 spawn，空对话，只有步骤原话 | 两个全新顶层会话，侧栏可见，一句原话 |
| 模型 | 继承父会话模型 | 继承父会话 preset 与模型 |
| 可见性 | 父会话的「子代理」目录，侧栏不列 | 侧栏独立会话，可随时接管 |
| 拿不定主意 | **必然**：检测到「定不了」→ 人格拍板 → 发回同一子代理 | **必然**：`ask_user_question` → 人格代答 |
| 能否提问 | 不能（宿主 `DELEGATED_CALLER` 拒绝），汇报里说「定不了」即被检测 | 能，由人格拦下代答 |

默认用 `session`（随时盯着、随时接手）；省 token 用 `subagent`。两种执行器的人格介入都是必然业务，只是形态不同。

## 日志与诊断

- `~/.dsh/logs/finish-line.log`：每步启动、`stopReason`、结果摘要、人格何时出场、拍板内容。触发判定也逐条记：非 Git 目录、工作区干净、还有排队输入、活没干完，各写一行原因。人格代答后还会写一行可读明细（问题 → 选了什么）。
- 人格代答时，问题、全部选项、人格选择会作为一条「【人格代答】…」消息**直接出现在收尾会话的消息流里**（`session` 执行器，侧栏可见），你不用猜它选了什么。
- `~/.dsh/finish-line.decisions.jsonl`：决策台账，一行一条。`kind=answer` 记录 session 模式代答（问题、全部选项、人格答案）；`kind=decide` 记录 subagent 模式拍板（子代理卡点原文、人格决定）。复盘时直接看这个文件，或 `jq` 过滤。
- `~/.dsh/finish-line.state.json`：按根会话记链，保留 7 天；设置了 `DSH_PROFILE_DIR` 时落在 profile 目录。

一次没触发，按日志最后一行定位：

| 日志里出现 | 含义 |
| --- | --- |
| 「不在 Git 仓库」 | 会话 cwd 不是 Git 仓库。 |
| 「工作区干净」 | 没有改动，按设计不触发。 |
| 「还有排队输入」 | 多敲的消息还没跑完，再等。 |
| 「启动收尾链」后没有「已在新会话 … 开始」 | 新会话没起来，看下一行错误。 |
| 「收尾第 N 步结束 stopReason=…」 | 该步结束，摘要里有它做了什么。 |

## 架构

```
index.js                  插件装配与流程编排：触发判定、链状态机、新会话 / 子代理执行器、事件接线
client.js                 「设置 → 工作区会话自动收尾」与插件「配置」共用页：实时列 DSH 工作区、逐个开关自动收尾
utils/config.js           默认配置与 resolveConfig 校验 / 钳制
utils/activation.js       工作区激活状态：默认激活、未激活记录、规范路径匹配、热读取
utils/file.js             路径规范化、原子写文本 / JSON、读取 JSON 文件、热读 JSON 仓库组件
utils/stage.js            步骤标题与首条提示词
utils/questions.js        提问裁剪、答案校验 / 解析、代答展示、信号检测
utils/session.js          agent / 项目 / 链的纯判定（空闲、存活、同一项目、重启后能否接管）
utils/host.js             宿主服务访问（会话、agent、工作区、投影、置顶）
utils/subagent.js         子代理启动入参（宿主契约）
utils/text.js             会话事件与子代理结果的文本提取
utils/git.js              git 探测与改动计数
utils/state.js            日志、决策台账、链状态原子落盘
utils/persona.js          蒸馏人格组件（读人格、调宿主默认模型拍板 / 代答）
utils/http.js             路由 JSON 响应、请求体读取、路由注册
utils/routes.js           HTTP 接口（手动触发、工作区激活开关）
utils/errors.js           错误文本提取
persona/persona.md        蒸馏人格产物（判据库），随仓库分发
cordis.patch.yml          bundle patch：插入插件行并给默认配置
locale/zh.json            插件市场里的中文名与一句话描述
locale/en.json            英文名与描述
icon.svg                  插件图标
test/logic.test.mjs       纯逻辑测试（23 条）
test/activation.test.mjs  工作区激活测试（5 条）
test/session-executor.test.mjs  默认 session 执行器、dry-run、激活与热重载恢复集成测试（4 条）
test/utils.test.mjs       utils 模块边界与公共工具测试（10 条）
```

只用 `ctx` 注入的宿主服务（`sessions` / `agents` / `sessionController` / `llm` / `subagents` / `agentDefaultModel` / `workspaceRegistry` / `sessionProjections`）与 Node 内置模块；没有构建步骤；状态与日志都落在 `~/.dsh` 下。

## 测试

```sh
npm test        # node --test，42 条
```

覆盖配置默认值与非法值钳制、人格无开关（enabled/provider/model/decideOnStuck 均不存在）、人格产物路径在仓库内、人格介入靠信号检测、「定不了」信号识别、提问答案校验（单选 / 多选 / 自定义 / 无选项）、模型输出解析容错、激活状态持久化与外部修改热读取、原子写与热读 JSON 组件、路径规范化、重启后链接管判定、HTTP 请求体解析与路由注册，以及 utils 模块边界（不反向依赖 index.js、index.js 兼容导出与 utils 同源）。

其中一条是**硬约束**：`buildStagePrompt` 的输出必须与步骤原话逐字相等，且源码里不得出现 `buildSubagentPrompt` / `subagentRules` / `NEED-DECISION` 字样，两处首条提示必须直接调用 `buildStagePrompt(stage)`。任何人想再给子代理加额外提示词，`npm test` 立刻报错——这是对「子代理只收原话」的回归防线。

## 边界

- 默认 `session`：收尾新会话侧栏可见，可随时接管；要省 token 可改 `executor: subagent`（侧栏不可见，去父会话的子代理目录看）。
- `subagent` 模式下「定不了」靠子代理汇报里的信号词自动检测（不靠任何额外提示词）；误判只会多一次人格调用，不会重复干活；漏判不会静默放过——拍板失败链会停下，卡点留在日志。
- 人格拍板用的模型是宿主 GUI 里选的默认模型（`agentDefaultModel.currentSelection()`），不绑定任何机器。没配过默认模型 → 拍板失败并记日志，链停下。
- 未跟踪的大目录也算改动。`git status` 会把它算作「有改动」，先提交或清理。
- `session` 模式不代答计划审批。`plan-review` 意图的提问不会被替答，宁可挂住等真人（默认执行器即此模式）。
- 必须重启 DSH 才生效。Host 半是进程内模块，只在启动时加载。
- 依赖宿主接缝：`ctx.sessions` / `ctx.subagents` / `ctx.llm` / `ctx.agentDefaultModel`；上游改这些接缝就得跟着改。

## 许可证

MITNC-1.0（MIT + NO CLAUDE）—— 见 [LICENSE](LICENSE)。
