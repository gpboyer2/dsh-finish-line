# Workspace session auto-finish

> After all sessions in this workspace have finished, runs two wrap-up commands in series: componentization cleanup, then critical commit and push.

[English](README.en.md) · [简体中文](README.md)

![DSH](https://img.shields.io/badge/DSH-DeepSeek%20Harness-1F6FEB?style=flat-square)
![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?style=flat-square&logo=node.js&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ESM-F7DF1E?style=flat-square&logo=javascript&logoColor=black)
![Cordis](https://img.shields.io/badge/Cordis-plugin-FF6B6B?style=flat-square)
![tests](https://img.shields.io/badge/tests-42-brightgreen?style=flat-square)
![license](https://img.shields.io/badge/license-MITNC--1.0-red?style=flat-square)

A DeepSeek Harness (DSH) plugin. After all sessions in this workspace have finished, it automatically runs two commands in series:

1. `git diff` — move shared functions into utils / shared modules, following componentization and modularization, generalizing to all similar cases;
2. Call skill `cc-git-commit` — sync and push in batches, reviewing the diff critically for hidden risks, bugs, and omissions.

## Trigger conditions

All conditions must hold at once:

- **All sessions in this project are idle**: within this project (same workspace), no session is running a `turn` (`agent.status === 'running'`, including waiting on an approval or answer) and none has queued input. Sessions in other projects do not matter and are not waited on.
- **Project exclusivity**: if any **other session in this project (including its subagents) is still running**, this round is abandoned — no queueing, no timer reschedule, as if it never happened. It re-arms when the others finish or you next have activity. This guarantees at most one wrap-up chain per project, so two subagents never fight over the same repo. Project identity is decided only by workspaceId, or by the session's own `header.cwd` (exact match) — **never by the default directory** — so activity in another project can never block you, and a brand-new session without a resolved directory is not misattributed to some project.
- **Idle period**: after the project's last activity, a full `idleMs` (**20 minutes** by default) must pass with no activity at all. Sending another message, opening a new session, another session working, a tool call — any of these counts as activity and **resets the timer**. This prevents colliding with wrap-up subagents that are already running when you come back with a new idea a few minutes later.
- **The work must actually be done**: the most recent `turn/end` reason must be `completed`. Quota-cut short (`error`), user interruption (`aborted`), or anything else never triggers — unfinished work does not enter the wrap-up.
- **The workspace is active for auto-finish**: all workspaces are active by default; switch individual workspaces off in **Settings → Workspace session auto-finish** or on the plugin configuration page. Only automatic triggers are blocked.
- The session directory is a Git repository with changes.
- This session made at least one tool call. Pure Q&A does not trigger.

A workspace runs **exactly one wrap-up chain, started by the last session to finish** — not one run per session: if A and B finish while some session is still running, nothing happens; when the last session C finishes and finds every session in the workspace idle, C starts this one wrap-up (`git diff` is workspace-wide, so it picks up all changes in the workspace together). While a chain is running, another session finishing in the same workspace does not start a second one. If no session in the project has a `completed` turn this round (all quota-cut or interrupted), nothing starts.

## How it works

```
all sessions in this project idle ──▶ 20 minutes with no activity (any activity resets it)
                                            │
                                            ▼
                              check: Git repo && changes && tool called && work done
                                            │
                                            ▼
                                wrap-up session A: componentization cleanup
                                            │ await result
                                            ▼
                                wrap-up session B: critical commit
                                            │
                                            ▼
                                          chain done
```

- After the checks pass, wrap-up session A opens and runs "componentization cleanup": it moves shared functions from `git diff` into utils / shared modules.
- When A ends, wrap-up session B opens and runs "critical commit": it calls `cc-git-commit` to review the diff in batches, commit, and push.
- Each step is one verbatim sentence, configured in `stages`. Wrap-up sessions start from an empty conversation and receive **only that sentence, with no extra prompt**; they read `git diff` themselves and work from the repository context they find.
- Wrap-up sessions inherit the parent session's preset and model and are not downgraded to profile defaults.
- One chain per round of work. After a chain ends (done or failed), the quiet timer will not wrap the same round again unless a new tool call has happened; a later tool call means new work and allows a new chain. Manual `/finish` is not limited by this. Chain state is written to disk and restored from the state file after a DSH restart.
- A turn does not end while the AI is asking a question in the task session, so the chain does not start. It does not answer on the session's behalf.

## Quick start

```sh
# Install straight from GitHub (a CLI-managed profile such as web / main)
dsh plugin --profile <your-profile> add github:gpboyer2/dsh-finish-line

# Local development: clone to ~/.dsh/plugins/dsh-finish-line and install through a local link
git clone https://github.com/gpboyer2/dsh-finish-line.git ~/.dsh/plugins/dsh-finish-line
dsh plugin --profile <your-profile> add link:$HOME/.dsh/plugins/dsh-finish-line

# Fully restart DSH. Host plugins load only at startup.
```

The `desktop` profile is owned by DeepSeek Harness.app, and command-line changes to it are rejected. For the desktop build, do it manually in three steps: create a same-named symlink under `~/.dsh/profiles/desktop/node_modules/`, add `"dsh-finish-line": "link:/absolute/path"` to `dependencies` in `package.json`, append `"dsh-finish-line"` to `dsh.profile.bundles`, then restart. Installing from the in-app Plugins page has the same effect.

The bundled `cordis.patch.yml` inserts the plugin line and sets the executor to `session`; no manual edit of the profile's patch file is needed.

To verify: in a Git repository with changes, have the AI run a small task that makes a tool call, then type `/finish` (no 20-minute wait) and check `~/.dsh/logs/finish-line.log` for `启动收尾链` and the `已在新会话 … 开始` line of each step.

On a first install, run with `dryRun: true`: logs only, no code changes. Turn it off once the trigger timing is confirmed.

## Core features

| Capability | Description |
| --- | --- |
| Auto trigger | Acts only when every trigger condition holds; no fuzzy matching. |
| Idle period | Starts only after 20 minutes of no activity in this project; any activity resets the timer, so it never collides with you coming back to continue. |
| Manual early run | Type `/finish` in any session to start this project's wrap-up immediately, skipping the idle wait; the project shares one chain, so repeat triggers are refused. |
| Workspace activation | All workspaces are active for auto-finish by default; switch individual workspaces on or off in Settings → Workspace session auto-finish or on the plugin configuration page. The list covers every DSH workspace live, with additions / renames / deletions reflected at once and saves effective immediately. |
| Two serial steps | The next step starts only after the previous step's session ends; order is changed in `stages`. |
| Pinned wrap-up sessions | Each wrap-up session is pinned as soon as it opens, so it leads the session list in its Workspace; it stays pinned after the chain ends. |
| Fresh sessions | No inherited chat history or injected context; only the step sentence, nothing more. |
| Model inheritance | `agentOptions: null`; keeps the parent session's model and reasoning tier. |
| Two executors | `session` (default, two new sessions, visible in the sidebar) or `subagent` (not listed in the sidebar). |
| Persona is mandatory | When a subagent reports "can't decide / needs a decision", the distilled persona **always** decides and the decision is sent back to the same subagent; in `session` mode the persona **always** answers stage-session questions. **No switch — this is business logic, not an option.** |
| Resume | Chain state on disk, kept 7 days, at most 300 entries. |
| Visible answering | When the persona answers, the question, all options, and the persona's choice are appended to the stage session as a message you can see; a JSONL ledger is written as well. |
| dry-run | Writes the decision and logs only; starts no new session, changes no code. |
| Zero dependencies | Only host services injected by DSH and Node built-in modules. |

## Manual early run

When you do not want to wait 20 minutes, type this in **any session of this project**:

```
/finish
```

It appears in the `/` menu as "立即启动本项目收尾：组件化整理 + 批判提交（不等静默期）".

- **Every session can use it**, but **the whole project shares one wrap-up marker**: if this project already has a chain running, another trigger is refused ("本项目已有收尾链在跑") instead of running once per session.
- **Only two checks**: ① whether this project already has a wrap-up chain running — if so, it says "正在运行，等它结束即可（不用再点）"; ② whether the working tree has uncommitted changes — if so, it starts immediately. It no longer checks "did this round make a tool call", "is there a `completed` turn", or "are other sessions running": a manual trigger is your call.
- You will only see two outcomes: **allowed** ("工作区有 N 项未提交改动，已启动收尾") or **already running** ("收尾② 组件化整理 正在运行，等它结束即可"). A clean tree or a non-Git directory also says so explicitly, so a click never silently does nothing.
- "Already running" is only reported when a subagent is **actually still running**: the plugin scans every live agent, and if any agent in this project other than yourself is `running` (including another session's subagent), it says "already running, just wait". Zombie chains (marked dead while their subagent already stopped) are not counted. Chains restored from disk after a DSH restart are marked failed.
- It starts the same chain: componentization cleanup → critical commit, with a workspace-wide `git diff` covering every session's changes.
- HTTP is available too: `POST /api/finish-line.trigger` with `{"sessionId":"session-..."}` returns `{"ok":true|false,"text":"..."}` — for a future header button or external scripts.

## Auto-finish activation

Open **Workspace session auto-finish** in Settings, or the **Configure** page of **Workspace session auto-finish** on the Plugins page. It lists every current DSH workspace live:

- **All workspaces are active by default**: every workspace takes part in auto-finish, and every switch starts on.
- Switch a workspace off to deactivate it: after its sessions finish, the finish line **does not start automatically**. Switch it on to restore automatic finishing.
- The list subscribes to DSH's live workspace stream, so additions, renames, and deletions appear immediately without refreshing the page.
- A switch takes effect as soon as it is saved — no DSH restart. Inactive records live at `~/.dsh/finish-line.activation.json` (change the location with `activationFile`).
- After each successful switch, a toast appears at the top (for example, "Auto-finish deactivated for <workspace> — applied"); a failed save says it was not applied.
- Matching uses the workspace's canonical path: renaming a workspace keeps its activation state. A deleted workspace keeps its inactive record and appears at the bottom under "Inactive entries no longer in the DSH workspace list"; switch it on to restore.
- **Only automatic triggers are blocked.** A manual `/finish` in a session (or the HTTP trigger endpoint) still starts the finish line because you asked for it explicitly.

## Configuration

Override the plugin line's `config:` in `~/.dsh/profiles/desktop/cordis.patch.yml`:

```yaml
- id: finish-line
  name: dsh-finish-line
  config:
    enabled: true
    executor: session       # subagent | session
    dryRun: false
    requireToolCall: true
```

| Key | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Master switch. |
| `executor` | `session` | `session`: two new top-level sessions, visible in the sidebar; `subagent`: in-process spawn, empty conversation, not listed in the sidebar. |
| `dryRun` | `false` | Logs only, no real run. |
| `idleMs` | `1200000` (20 min) | Idle period: how long the project must be quiet after its last activity. Any activity resets the timer. |
| `requireToolCall` | `true` | Triggers only if the session made at least one tool call. |
| `maxChainAgeMs` | `21600000` | A chain lives at most 6 hours; after that it is not resumed. |
| `gitTimeoutMs` | `8000` | Per-call timeout for `git status` / `git diff`. |
| `stages` | Two verbatim sentences | `[{ id, titlePrefix, prompt }]`, one sentence per step; default titles `收尾② 组件化整理` / `收尾③ 批判提交`. Order and wording are changed here. |
| `subagent.provider` | `spawn` | In-process subagent backend name. |
| `subagent.agentOptions` | `null` | `null` = not passed; inherits the parent session's model. |
| `subagent.decideKeywords` | See source | Which reports count as "can't decide". A hit **always** triggers the persona; no switch exists. |
| `subagent.decideMaxWaitMs` | `600000` | Upper bound for waiting on that turn after the decision is sent back. If the decision fails, the chain is marked `failed`, the stuck report is logged verbatim; no silent skip. |
| `persona.file` | In-repo `persona/persona.md` | Distilled persona artifact shipped with this repository. Missing or empty = broken install, hard error; **no built-in fake persona fallback**. |
| `persona.maxContextBytes` / `maxOutputTokens` | `24576` / `700` | Session digest cap / per-call output cap for `session`-mode answering. |
| `persona.timeoutMs` / `retries` | `90000` / `1` | Timeout and retries for persona calls. |
| `logFile` | `~/.dsh/logs/finish-line.log` | Log location. |
| `decisionsFile` | `~/.dsh/finish-line.decisions.jsonl` | Decision ledger: one JSONL row per persona answer / decision. |
| `activationFile` | `~/.dsh/finish-line.activation.json` | Workspace activation state for auto-finish; all workspaces are active by default, and only inactive records are stored. Written by the settings / plugin configuration page. |

**Four non-negotiable rules for the persona (fixed by the user, 2026-11-25):**

1. When a wrap-up step (componentization cleanup or critical commit) needs a user decision, the distilled persona **must** decide: in `session` mode it answers questions in the wrap-up session, and in `subagent` mode the decision is sent back to the same subagent. No extra prompt is given to subagents, and no switch exists.
2. The persona is **not bound to any machine-specific offline model**. Its inference route follows the host's current `agentDefaultModel` selection (the default model chosen in the GUI); changing environments changes the route automatically.
3. The distilled artifact `persona/persona.md` **lives in this repository** — installed with the plugin, never a stray file under `~/.dsh`, and there is no "use a built-in placeholder until distilled" path.
4. Decision/answering failures are never faked as success: in `subagent` mode the chain stops and logs the stuck report; in `session` mode it hands back to a human.

The persona file is a **decision-criteria library**, not a character biography — model the user's pushback as intent + satisfaction criteria + trigger condition, each backed by corpus evidence. To re-distill, just edit `persona/persona.md`; no code change needed.

## Two executors

| | `subagent` | `session` (default) |
| --- | --- | --- |
| Form | In-process spawn, empty conversation, step sentence only | Two new top-level sessions, visible in the sidebar, one sentence |
| Model | Inherits the parent session's model | Inherits the parent session's preset and model |
| Visibility | Parent session's subagents directory; not listed in the sidebar | Standalone session in the sidebar; can be taken over at any time |
| Can't decide | **Mandatory**: detects "can't decide" → persona decides → decision sent back to the same subagent | **Mandatory**: `ask_user_question` → persona answers |
| Can it ask questions | No (host `DELEGATED_CALLER` refuses); "can't decide" in the report is detected | Yes, intercepted and answered by the persona |

`session` is the default (watch and take over at any time); use `subagent` to save tokens. The persona is mandatory in both executors; only the form differs.

## Logs and diagnostics

- `~/.dsh/logs/finish-line.log`: each step's start, `stopReason`, result summary, when the persona appeared, and the decision text. Trigger checks are also logged line by line: non-Git directory, clean working tree, pending queued input, and unfinished work each get one line with the reason. After an answer, a readable detail line (question → choice) is logged.
- When the persona answers, the question, all options, and the persona's choice are appended to the stage session as a "【人格代答】…" message **visible in the conversation** (`session` executor, listed in the sidebar). No need to guess what it chose.
- `~/.dsh/finish-line.decisions.jsonl`: the decision ledger, one row per entry. `kind=answer` records `session`-mode answering (question, all options, persona answer); `kind=decide` records `subagent`-mode decisions (the subagent's stuck report, the persona's decision). Review it directly or filter with `jq`.
- `~/.dsh/finish-line.state.json`: chains tracked per root session, kept 7 days; placed in the profile directory when `DSH_PROFILE_DIR` is set.

If it did not trigger, locate the cause from the last log line:

| Appears in the log | Meaning |
| --- | --- |
| `不在 Git 仓库` | The session cwd is not a Git repository. |
| `工作区干净` | No changes; does not trigger by design. |
| `还有排队输入` | Extra messages have not finished; wait longer. |
| `启动收尾链` with no `已在新会话 … 开始` after it | The new session did not start; read the error on the next line. |
| `收尾第 N 步结束 stopReason=…` | That step ended; the summary shows what it did. |

## Architecture

```
index.js                Plugin assembly and orchestration: trigger checks, chain state machine, session / subagent executors, event wiring
client.js               Shared Settings → Workspace session auto-finish and plugin configuration page: lists DSH workspaces live and toggles auto-finish per workspace
utils/config.js         Default config and resolveConfig validation / clamping
utils/activation.js     Workspace activation: active by default, inactive records, canonical-path matching, hot reads of external edits
utils/file.js           Path canonicalization, atomic text / JSON writes, JSON file reads, hot-reloading JSON store
utils/stage.js          Stage titles and first-prompt text
utils/questions.js      Question trimming, answer validation / parsing, decision display, signal detection
utils/session.js        Pure agent / project / chain predicates (idle, alive, same project, resumable after restart)
utils/host.js           Host service access (sessions, agents, workspaces, projections, pinning)
utils/subagent.js       Subagent activation spec (host contract)
utils/text.js           Text extraction from session events and subagent results
utils/git.js            Git probing and change counting
utils/state.js          Logger, decision ledger, atomic chain-state persistence
utils/persona.js        Distilled persona component (read persona, call host default model to decide / answer)
utils/http.js           Route JSON responses, request-body reading, route registration
utils/routes.js         HTTP routes (manual trigger, workspace activation switches)
utils/errors.js         Error text extraction
persona/persona.md      Distilled persona artifact (criteria library), shipped with the repository
cordis.patch.yml        bundle patch: inserts the plugin line and supplies default config
locale/zh.json          Chinese name and one-line description for the plugin market
locale/en.json          English name and description
icon.svg                Plugin icon
test/logic.test.mjs     Pure-logic tests (23)
test/activation.test.mjs  Workspace activation tests (5)
test/session-executor.test.mjs  Default session-executor, dry-run, activation, and hot-reload recovery integration tests (4)
test/utils.test.mjs     Utils module-boundary and shared-tool tests (10)
```

Uses only host services injected via `ctx` (`sessions` / `agents` / `sessionController` / `llm` / `subagents` / `agentDefaultModel` / `workspaceRegistry` / `sessionProjections`) and Node built-in modules; no build step; state and logs both live under `~/.dsh`.

## Tests

```sh
npm test        # node --test, 42 tests
```

Coverage: config defaults and clamping, persona has no switches (`enabled` / `provider` / `model` / `decideOnStuck` are all absent), persona artifact path is inside the repo, persona intervention via signal detection, detection of "can't decide" signals, validation of question answers (single choice / multiple choice / custom / no options), tolerant parsing of model output, activation persistence and hot reads of external edits, atomic writes, a hot-reloading JSON store, path canonicalization, the post-restart chain-resume predicate, HTTP request-body parsing and route registration, and utils module boundaries (no reverse dependency on index.js; index.js compatibility exports come from the same source as utils).

One of them is a **hard constraint**: `buildStagePrompt` output must equal the stage sentence verbatim, and the source must not contain `buildSubagentPrompt` / `subagentRules` / `NEED-DECISION`; both first-prompt sites must call `buildStagePrompt(stage)` directly. Anyone trying to add extra prompt text for subagents makes `npm test` fail — a regression guard for "subagents receive only the sentence".

## Limits

- The default `session` executor lists wrap-up sessions in the sidebar so you can take over at any time; switch to `executor: subagent` to save tokens (not listed in the sidebar; see the parent session's subagents directory).
- In `subagent` mode, "can't decide" is detected from signal phrases in the subagent's report (no extra prompt involved). A false positive costs one extra persona call and does not redo the work; a failed decision never passes silently — the chain stops and logs the stuck report.
- Persona inference uses the host's GUI-selected default model (`agentDefaultModel.currentSelection()`); no machine binding. No default model configured → failed decision logged, chain stops.
- A large untracked directory also counts as a change. `git status` reports it as "has changes"; commit or clean it first.
- `session` mode does not answer plan approvals. Questions with `plan-review` intent are not answered; the chain would rather hang and wait for a human (the default executor is this mode).
- A DSH restart is required. The host half is an in-process module and loads only at startup.
- Depends on host seams: `ctx.sessions` / `ctx.subagents` / `ctx.llm` / `ctx.agentDefaultModel`. If upstream changes these seams, this plugin has to follow.

## License

MITNC-1.0 (MIT + NO CLAUDE) — see [LICENSE](LICENSE).
