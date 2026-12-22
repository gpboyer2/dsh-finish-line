/**
 * dsh-finish-line —— 任务会话结束后的「收尾流水线」
 *
 * 用户的一个任务（干活）结束后，本插件自动串行跑两个收尾步骤：
 *   ① 组件化整理（把公共函数收进 utils，按模块化举一反三）
 *   ② 批判式提交（调 cc-git-commit、分批推送、审 diff 找隐患/bug/遗漏）
 *
 * 两种执行器（config.executor）：
 *   - `session`（默认）：串行开两个全新顶层会话（侧边栏可见），每步一句
 *     步骤原话；这条路的人格介入形态是拦 user-questions/request 代答。
 *   - `subagent`：进程内 spawn 子代理。**不传 agentOptions → 继承父会话
 *     的 provider/model/推理档**（父会话是满血模型，子代理不再被 profile 里的
 *     27B 默认值拖低）；空对话开始 + 只发两句话，父上下文不会渗进来；子代理
 *     侧边栏隐藏，要接手在父会话的子代理面板里看。代价：子代理**不能**
 *     ask_user_question（宿主以 DELEGATED_CALLER 拒绝），所以遇到「该用户拍板」
 *     的事它会在汇报里说「定不了」，插件检测到信号就请蒸馏人格（本仓库
 *     persona/persona.md）替它拍板，决定发回同一个子代理继续。子代理只收
 *     步骤原话，不预置任何额外提示词。
 *
 * 人格（用户 2026-11-25 定死，不可退让）：
 *   - 蒸馏产物与本插件同仓库（persona/persona.md），装上就在，不依赖任何
 *     机器上的外部产物；读不到就是安装损坏，报错，不用内置假人格兜底。
 *   - 人格介入是必然业务：子代理汇报「定不了」必调、session 模式的收尾提问
 *     必代答。没有 enabled / decideOnStuck 这类开关。
 *   - 人格模型的推理路由跟随宿主 `agentDefaultModel` 的当前选择（GUI 里选的
 *     默认模型）；不绑定、不提及任何特定机器上的离线模型。
 *   - 代答失败不作假成功：session 模式交回真人（next()）；subagent 模式链停下
 *     并标 failed，把子代理卡点原文写进日志，绝不静默继续下一步。
 *
 * 规则（用户 2026-11-25 明确要求）：
 *   - 触发：会话所在目录是 Git 仓库且有改动 → 必然触发；纯问答不触发。
 *   - 「等所有的话都说完了」：不靠静默计时，靠「排队」判定——所有顶层会话都
 *     不在跑 turn、也没有排队输入时，才算全部干完，才启动收尾。
 *   - 任务会话本身绝不干预：那里 AI 提问就挂着等人（阻塞式提问时 turn 不会
 *     结束，链也不会启动）。
 *   - plan-review（计划审批）不代答，宁可挂住；代答失败一律 next() 交回真人。
 *
 * 本文件只做插件装配与流程编排；公共函数按职责拆在 utils/ 下：
 *   utils/config.js    配置默认值与校验
 *   utils/stage.js     步骤标题与首条提示词
 *   utils/questions.js 提问裁剪、答案校验/解析、代答展示、信号检测
 *   utils/session.js   agent / 项目 / 链的纯判定
 *   utils/subagent.js  子代理启动入参（宿主契约）
 *   utils/text.js      会话事件与子代理结果的文本提取
 *   utils/git.js       git 探测与改动统计
 *   utils/state.js     日志、决策台账、链状态落盘
 *   utils/persona.js   蒸馏人格组件（读人格、调宿主默认模型拍板/代答）
 *   utils/http.js      JSON 响应
 *   utils/errors.js    错误文本
 *
 * 只用 ctx 注入的宿主服务与 Node 内置模块，link 安装最稳。
 *
 * @module dsh-finish-line
 */

import { randomUUID } from 'node:crypto'

import { DEFAULTS, resolveConfig } from './utils/config.js'
import { describeError } from './utils/errors.js'
import { countStatusEntries, createGit } from './utils/git.js'
import { jsonResponse } from './utils/http.js'
import { buildUserMessage, createPersonaClient } from './utils/persona.js'
import {
  answerDisplay,
  formatDecisionMessage,
  needsDecision,
  questionsForModel,
} from './utils/questions.js'
import {
  allIdle,
  busyAgentsInProject,
  chainAliveByAgents,
  chainCoversCurrentWork,
  isAgentIdle,
  isInboxEmpty,
  manualVerdict,
  sameProjectIdentity,
  sessionHasToolCall,
} from './utils/session.js'
import { buildStagePrompt, stageTitle } from './utils/stage.js'
import { createDecisionLedger, createLogger, createStateStore, stateFile } from './utils/state.js'
import { subagentActivationSpec } from './utils/subagent.js'
import { lastAssistantText, resultText } from './utils/text.js'

/** 插件 id，需与 cordis.patch.yml 的 id 一致。 */
export const name = 'dsh-finish-line'

/** 依赖的宿主服务（subagents 只在 subagent 执行器下需要）。 */
export const inject = ['sessions', 'agents', 'sessionController', 'llm', 'subagents']

/** 代答消息的 producer-owned source kind（会话格式 v4 要求）。 */
const SOURCE_KIND = `plugin:${name}`

/** 手动触发收尾的斜杠命令名（宿主要求匹配 /^[a-z][a-z0-9_-]*$/）。 */
export const FINISH_COMMAND = 'finish'

/** 手动触发收尾的 HTTP 路由，给会话按钮或外部脚本用。 */
export const TRIGGER_PATH = '/api/finish-line.trigger'

/* ------------------------------------------------------------------ *
 * 兼容导出：公共函数已迁入 utils/，这里保留原有导出面
 * ------------------------------------------------------------------ */

export {
  DEFAULTS,
  buildStagePrompt,
  formatDecisionMessage,
  needsDecision,
  allIdle,
  busyAgentsInProject,
  chainAliveByAgents,
  chainCoversCurrentWork,
  sameProjectIdentity,
  manualVerdict,
  questionsForModel,
  resolveConfig,
  subagentActivationSpec,
  stageTitle,
  resultText,
}
export { parseAnswerJson, validateAnswers } from './utils/questions.js'
export { sameRepo } from './utils/session.js'

/* ------------------------------------------------------------------ *
 * 插件入口
 * ------------------------------------------------------------------ */

/** 宿主插件入口。 */
export function apply(ctx, config = {}) {
  const cfg = resolveConfig(config)
  const chains = new Map()
  const stageSessions = new Map()
  /** 项目级静默计时器：key（workspaceId 或 cwd）→ { timer, sessionId }。 */
  const projectTimers = new Map()
  /** 正在启动收尾的项目（同步占位，堵住两会话计时器同时到期的竞态）。 */
  const startingProjects = new Set()
  const toolCalled = new Map()
  const aborts = new Map()
  const childWaiters = new Map()
  /** 每个会话最近一次 turn/end 的 reason.kind（completed / error / aborted / …）。 */
  const turnEnds = new Map()
  /**
   * 每个项目最后一次「工作活动」的时间：工具调用。
   * 每条收尾链启动时记下它；链结束后时间没变，说明还是同一轮工作，
   * 不再重复收尾。只认工具调用，turn/end、agent/created、子代理和
   * 收尾阶段会话自身的活动都不算「新工作」；用户只发一句话没调工具，
   * 那也只是问候或问答，不算新的一轮工作。
   * 用时间而不是进程内序号，是为了 DSH 重启后仍能正确区分「同一轮」与「新一轮」。
   */
  const projectLastWorkAt = new Map()

  /* ---------------- 组件装配 ---------------- */

  const log = createLogger({ file: cfg.logFile, dryRun: cfg.dryRun })
  const recordDecision = createDecisionLedger({ file: cfg.decisionsFile, log })
  const stateStore = createStateStore({ file: stateFile(), chains, stageSessions, log })
  const loadState = stateStore.load
  const persist = stateStore.persist
  const persona = createPersonaClient({ ctx, cfg, log, sourceKind: SOURCE_KIND })
  const gitClient = createGit({ timeoutMs: cfg.gitTimeoutMs })

  /** 链状态落盘并记一行日志（done / failed 的收口统一走这里）。 */
  function settleChain(chain, status, message) {
    chain.status = status
    chain.updatedAt = Date.now()
    persist()
    log(message)
  }

  /* ---------------- 宿主服务 ---------------- */

  function sessionsService() {
    return ctx.get('sessions')
  }

  function liveAgent(sessionId) {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.get !== 'function') return undefined
    return agents.get(sessionId)
  }

  function workspaceOf(session) {
    try {
      const registry = ctx.get('workspaceRegistry')
      if (registry === undefined || typeof registry.list !== 'function') return undefined
      for (const workspace of registry.list()) {
        if (Array.isArray(workspace.sessionIds) && workspace.sessionIds.includes(session.id)) return workspace
      }
    } catch {
      // 没有工作区服务时退回 cwd
    }
    return undefined
  }

  /** 读会话投影里的字符串值；读不到返回 undefined。 */
  function sessionProjection(session, key) {
    try {
      const value = ctx.get('sessionProjections')?.stateOf(session, key)
      if (typeof value === 'string' && value !== '') return value
    } catch {
      // 没有投影服务或读失败时退回调用方的兜底
    }
    return undefined
  }

  function selectedPreset(session) {
    return sessionProjection(session, 'agentPreset') ?? session.header.agentPreset
  }

  function sessionTitle(session) {
    return sessionProjection(session, 'title') ?? ''
  }

  /**
   * 只看排队输入是否清空，不看 agent.status。
   * 病根：turn/end 提交时 agent.status 还是 'running'，要等 driver 后续微任务
   * 才落到 'idle'。若这里看 status，刚结束的会话会被判成「还在跑」，而它不会
   * 再产生下一次 turn/end，于是永远不再评估。
   */
  function inboxIdle(session) {
    return isInboxEmpty(liveAgent(session.id))
  }

  /** 所有顶层会话（root agents）。 */
  function rootAgents() {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.roots !== 'function') return []
    return agents.roots()
  }

  /**
   * 当前会话「本项目」的会话 id 集合：同一 workspace 内的会话。
   * 拿不到 workspace 时退回「同一个 cwd 的顶层会话」，绝不去等别的项目。
   */
  function projectSessionIds(session) {
    const workspace = workspaceOf(session)
    if (workspace !== undefined && Array.isArray(workspace.sessionIds) && workspace.sessionIds.length > 0) {
      return workspace.sessionIds
    }
    const cwd = identityCwd(session)
    if (cwd === '') return [session.id]
    const ids = rootAgents()
      .filter((agent) => agent?.session !== undefined && identityCwd(agent.session) === cwd)
      .map((agent) => agent.session.id)
    if (!ids.includes(session.id)) ids.push(session.id)
    return ids
  }

  /** 本项目内的顶层 agent 列表（只算本项目，别的项目不参与）。 */
  function projectAgents(session) {
    const ids = new Set(projectSessionIds(session))
    const scoped = rootAgents().filter((agent) => ids.has(agent?.session?.id))
    return scoped.length > 0 ? scoped : [liveAgent(session.id)].filter(Boolean)
  }

  /**
   * 本项目内除「触发本次评估的会话自己」以外的会话是否都空闲。
   * 必须排除自己：它刚 turn/end，status 可能还没落到 idle；把它算进去就会
   * 出现「本项目还有 1 个会话在跑」——而那个 1 个正是它自己，之后它不会
   * 再产生 turn/end，收尾就永远不触发。
   */
  function allProjectIdle(session) {
    // 含触发会话自己：它自己必须也空闲，绝不能「活没干完就开始收尾」。
    return allIdle(projectAgents(session))
  }

  /**
   * 链是否真的还活着：它名下的子代理/阶段会话里必须有一个 agent 正处于
   * running；否则只给它一个很短的过渡宽限（步骤间切换、刚 spawn）。
   *
   * 病根：子代理第一回合就被 blocked 时，`activation.result` 可能永远不返回，
   * 链状态一直停在 running——2026-11-30 那条 software-factory 链就这样悬了
   * 两小时，还害得手动触发误报「正在运行」。
   */
  const CHAIN_GRACE_MS = 2 * 60 * 1000

  function chainAlive(chain) {
    return chainAliveByAgents(
      chain.sessions.map((id) => liveAgent(id)),
      chain.updatedAt,
      Date.now(),
      CHAIN_GRACE_MS
    )
  }

  /**
   * 本项目内正在跑的收尾链（没有则 undefined）。
   * 同一工作区只允许一条；超过 maxChainAgeMs 或子代理早已不在的，
   * 当场标 failed，避免死链永远挡住手动触发。
   */
  function projectRunningChain(session) {
    const selfId = { workspaceId: workspaceOf(session)?.id, cwd: identityCwd(session) }
    const now = Date.now()
    for (const chain of chains.values()) {
      if (chain.status !== 'running') continue
      if (!sameProjectIdentity({ workspaceId: chain.workspaceId, cwd: chain.cwd }, selfId)) continue
      const expired = now - chain.startedAt > cfg.maxChainAgeMs
      if (expired || !chainAlive(chain)) {
        settleChain(
          chain,
          'failed',
          `收尾链 ${chain.rootId} 已无子代理在跑${expired ? '且超过最长存活' : ''}，标记为 failed，允许重新触发`
        )
        continue
      }
      return chain
    }
    return undefined
  }

  /**
   * 本项目内、除自己以外，还有哪些「活着的 agent」正在运行（含别的会话的
   * 子代理）。这是「别人在跑，我就让路」的硬依据：只认真实 agent 状态，
   * 不认链状态（链可能已 failed，但子代理还在跑）。
   */
  function projectLiveBusy(session) {
    const agentsService = ctx.get('agents')
    if (agentsService === undefined || typeof agentsService.list !== 'function') return []
    const target = { id: session.id, workspaceId: workspaceOf(session)?.id, cwd: identityCwd(session) }
    const snapshot = agentsService.list().map((agent) => {
      const scoped = agent?.session
      return {
        id: scoped?.id,
        status: agent?.status,
        workspaceId: scoped === undefined ? undefined : workspaceOf(scoped)?.id,
        cwd: scoped === undefined ? undefined : identityCwd(scoped),
      }
    })
    return busyAgentsInProject(snapshot, target)
  }

  /** 本项目内是否已有正在跑的收尾链。 */
  function projectHasRunningChain(session) {
    return projectRunningChain(session) !== undefined
  }

  /** 本项目内本轮是否有会话真正调过工具（纯问答项目不触发收尾）。 */
  function projectHadToolCall(session) {
    return projectAgents(session).some((agent) => {
      const id = agent?.session?.id
      if (typeof id !== 'string') return false
      const scoped = sessionsService()?.get(id)
      return scoped !== undefined && hasToolCall(scoped)
    })
  }

  /** 本项目内本轮是否有会话的回合是 completed（被额度卡断/中断的不算）。 */
  function projectHasCompletedTurn(session) {
    return projectAgents(session).some((agent) => {
      const id = agent?.session?.id
      return typeof id === 'string' && turnEnds.get(id) === 'completed'
    })
  }

  function hasToolCall(session) {
    if (toolCalled.get(session.id) === true) return true
    if (sessionHasToolCall(session)) {
      toolCalled.set(session.id, true)
      return true
    }
    return false
  }

  /* ---------------- 链 ---------------- */

  function isStageSession(sessionId) {
    return stageSessions.has(sessionId)
  }

  /**
   * 项目标识：同一 workspace 算一个项目；拿不到就用 cwd。
   *
   * 必须按会话缓存、冻结第一次算出的值：会话刚创建时 workspace 往往还没
   * 注册（agent/created 先于 workspace 落库），此时算出的 key 是 cwd；
   * 到 turn/start 时 workspace 已注册，key 变成 workspaceId。key 一变，
   * 早先按 cwd 设的计时器就再也清不掉，20 分钟后在会话正干活时炸掉
   * （2026-11-28 session-f3348634 就是这么提前收尾的）。
   */
  const projectKeyCache = new Map()

  /** 项目身份用的路径：只取会话自己的 header.cwd，绝不拿 defaultDirectory 兜底。 */
  function identityCwd(session) {
    const cwd = session?.header?.cwd
    return typeof cwd === 'string' ? cwd : ''
  }

  function projectKey(session) {
    const cached = projectKeyCache.get(session.id)
    const workspaceId = workspaceOf(session)?.id
    if (workspaceId !== undefined) {
      // workspace 一旦可用，就把 key 从 cwd 迁到 workspaceId，并清掉旧 key
      // 下遗留的计时器——否则它会在会话正干活时按旧时间炸掉。
      if (cached !== undefined && cached !== workspaceId) {
        const stale = projectTimers.get(cached)
        if (stale !== undefined) {
          clearTimeout(stale.timer)
          projectTimers.delete(cached)
        }
      }
      if (cached !== workspaceId) projectKeyCache.set(session.id, workspaceId)
      return workspaceId
    }
    if (cached !== undefined) return cached
    const key = identityCwd(session) || `session:${session.id}`
    projectKeyCache.set(session.id, key)
    return key
  }

  /**
   * 记一次「本项目有动静」：重置静默计时。
   * 任何活动（继续说话、新开会话、别的会话干活）都调这个；只有整整
   * cfg.idleMs（默认 20 分钟）内一次动静都没有，才真正去评估收尾。
   */
  function touchProject(session) {
    const key = projectKey(session)
    const previous = projectTimers.get(key)
    if (previous !== undefined) clearTimeout(previous.timer)
    const sessionId = session.id
    const timer = setTimeout(() => {
      projectTimers.delete(key)
      const live = sessionsService()?.get(sessionId) ?? session
      void evaluate(live).catch((error) => log(`评估会话 ${sessionId} 失败：${describeError(error)}`))
    }, cfg.idleMs)
    timer.unref?.()
    projectTimers.set(key, { timer, sessionId })
  }

  /** 手动触发时清掉本项目的静默计时器，避免稍后又自动触发一次。 */
  function clearProjectTimer(session) {
    const key = projectKey(session)
    const entry = projectTimers.get(key)
    if (entry !== undefined) {
      clearTimeout(entry.timer)
      projectTimers.delete(key)
    }
  }

  /** stage 会话结束时立即推进链，不参与静默期。 */
  function scheduleImmediate(session) {
    const timer = setTimeout(() => {
      void evaluate(session).catch((error) => log(`推进收尾链失败：${describeError(error)}`))
    }, 0)
    timer.unref?.()
  }

  /**
   * 尝试启动收尾链。自动触发（静默期到期）与手动触发（`/finish` 命令、
   * HTTP 路由）共用同一套门禁和同一条链；手动只是跳过静默期等待。
   * 「本项目已有链在跑 / 还有会话在跑」一律拒绝，保证全项目只有一条收尾。
   * @param {object} session 发起会话
   * @returns {Promise<{ok: boolean, text: string, busy?: boolean}>}
   */
  async function tryStartChain(session) {
    // 该会话上一条已结束（done / failed）的旧链：同一轮工作只收尾一次。
    // 只有链结束之后又出现了新的用户消息或工具调用，才允许再起一条。
    const previous = chains.get(session.id)
    if (previous !== undefined && previous.status === 'running') {
      return { ok: false, text: '该会话的收尾链还在运行。' }
    }
    if (previous !== undefined) {
      const currentWorkAt = projectLastWorkAt.get(projectKey(session)) ?? 0
      if (chainCoversCurrentWork(previous, currentWorkAt)) {
        log(`会话 ${session.id} 本轮已收尾过（${previous.status}），没有新的工具调用，不重复收尾`)
        return { ok: false, text: '本轮工作已经收尾过，没有新的工具调用，不重复收尾。' }
      }
    }

    // 同一工作区只跑一条收尾链，不管是谁、从哪个会话触发的。
    if (projectHasRunningChain(session)) {
      return { ok: false, busy: true, text: '本项目已有收尾链在跑，等它结束再来。' }
    }

    // 别人在跑我就让路：本项目内除自己以外，还有任何活着的 agent 在 running
    // （包括别的会话的子代理——链可能已 failed 但子代理仍在跑），就放弃本次。
    const elsewhere = projectLiveBusy(session)
    if (elsewhere.length > 0) {
      return { ok: false, busy: true, text: `同项目还有 ${elsewhere.length} 个子代理/会话在运行，放弃本次收尾。` }
    }

    // 本项目其它会话必须都空闲（含触发会话自己）。
    if (!allProjectIdle(session)) {
      const busy = projectAgents(session).filter((agent) => !isAgentIdle(agent)).length
      return { ok: false, busy: true, text: `本项目还有 ${busy} 个会话在跑或排队（含当前会话），等它们结束再来。` }
    }

    if (!inboxIdle(session)) {
      return { ok: false, text: '该会话还有排队输入，等它跑完再来。' }
    }
    if (cfg.requireToolCall && !projectHadToolCall(session)) {
      return { ok: false, text: '本项目本轮没干过活（没有工具调用），不启动收尾。' }
    }
    if (!projectHasCompletedTurn(session)) {
      return { ok: false, text: '本项目本轮没有正常完成的回合（被中断或额度卡断），不启动收尾。' }
    }

    // 同步占位：两个会话的静默计时器可能同一拍到期，各自都还没 spawn 子代理，
    // 光查链状态会互相看不见。占住项目后再做异步的 git 检查，杜绝双开。
    const key = projectKey(session)
    if (startingProjects.has(key)) {
      return { ok: false, busy: true, text: '本项目正在启动收尾，放弃本次。' }
    }
    startingProjects.add(key)
    try {
      const cwd = identityCwd(session)
      if (cwd === '') return { ok: false, text: '当前会话还没有确定的工作目录，暂不启动收尾。' }
      const git = await gitClient.info(cwd)
      if (!git.repo) return { ok: false, text: `会话不在 Git 仓库（${cwd}），没有可收尾的东西。` }
      if (!git.dirty) return { ok: false, text: `工作区干净（${cwd}），没有未提交改动。` }
      const changed = countStatusEntries(git.status)
      if (cfg.dryRun) return { ok: false, text: `[dry-run] 有 ${changed} 项改动，本该启动收尾。` }

      if (previous !== undefined) {
        chains.delete(session.id)
        for (const sid of previous.sessions) stageSessions.delete(sid)
        log(`会话 ${session.id} 出现了新工作，清掉已结束的旧链（${previous.status}）后重新收尾`)
      }
      clearProjectTimer(session)
      await startChain(session, cwd, git)
      return { ok: true, text: `已启动收尾：组件化整理 → 批判提交（${changed} 项改动）。` }
    } finally {
      startingProjects.delete(key)
    }
  }

  /**
   * 用户主动触发：只判「收尾链是否在跑」和「工作区有没有未提交改动」。
   * 与自动触发（tryStartChain）分开，不再用自动那套门禁去拦用户。
   */
  async function manualStart(session) {
    // 别人在跑我就让路：项目内已有收尾链、或任何别的会话/子代理还在 running，
    // 都直接放弃本次（提示等待即可，不排队、不留状态）。
    const running = projectRunningChain(session)
    const elsewhere = projectLiveBusy(session)
    if (running !== undefined || elsewhere.length > 0) {
      const stage = running !== undefined ? (cfg.stages[running.stageIndex]?.titlePrefix ?? '收尾') : '收尾子代理'
      const text = `${stage} 正在运行，等它结束即可（不用再点）。`
      log(`手动触发被拦：${text}｜本会话 ws=${workspaceOf(session)?.id ?? '-'} cwd=${identityCwd(session) || '-'}；在跑链 ws=${running?.workspaceId ?? '-'} cwd=${running?.cwd ?? '-'}；其它 running=${elsewhere.map((x) => x.id).join(',') || '-'}`)
      return { ok: false, running: true, text }
    }
    const key = projectKey(session)
    if (startingProjects.has(key)) {
      return { ok: false, running: true, text: '收尾正在启动，等它结束即可（不用再点）。' }
    }
    startingProjects.add(key)
    try {
      const cwd = identityCwd(session)
      if (cwd === '') return { ok: false, text: '当前会话还没有确定的工作目录，暂不触发。' }
      const git = await gitClient.info(cwd)
      const changed = countStatusEntries(git.status)
      const verdict = manualVerdict({ repo: git.repo, dirty: git.dirty === true, changed })
      if (!verdict.ok) {
        log(`手动触发未启动：${verdict.text}`)
        return verdict
      }
      if (cfg.dryRun) {
        const text = `[dry-run] 工作区有 ${changed} 项改动，本该启动收尾：组件化整理 → 批判提交。`
        log(`手动触发未启动：${text}`)
        return { ok: false, text }
      }
      clearProjectTimer(session)
      await startChain(session, cwd, git)
      log(`手动触发：${verdict.text}`)
      return verdict
    } finally {
      startingProjects.delete(key)
    }
  }

  async function evaluate(stale) {
    const session = sessionsService()?.get(stale.id) ?? stale
    if (session.header.origin === 'subagent') return

    // 收尾链自己的阶段会话结束后推进下一步；推进不受「全空闲」门禁影响。
    const chainRootId = stageSessions.get(session.id)
    if (chainRootId !== undefined) {
      await advance(chainRootId, session)
      return
    }

    const result = await tryStartChain(session)
    if (result.ok) return
    log(`不启动收尾：${result.text}`)
    // 别人在跑就让路：直接放弃本次，清掉计时器、不重排（等于从来没来过）。
    // 对方结束或用户再有新活动时会重新起算，不会在这里空转等待。
    if (result.busy === true) clearProjectTimer(session)
  }

  async function startChain(root, cwd, git) {
    const chain = {
      rootId: root.id,
      cwd,
      workspaceId: workspaceOf(root)?.id,
      rootTitle: sessionTitle(root),
      stageIndex: 0,
      currentSessionId: '',
      sessions: [],
      status: 'running',
      startedAt: Date.now(),
      updatedAt: Date.now(),
      workAt: projectLastWorkAt.get(projectKey(root)) ?? 0,
    }
    chains.set(root.id, chain)
    persist()
    log(`启动收尾链 root=${root.id} cwd=${cwd} 改动=${countStatusEntries(git.status)}项 执行器=${cfg.executor}`)
    if (cfg.executor === 'subagent') {
      void runSubagentChain(chain).catch((error) => {
        settleChain(chain, 'failed', `子代理收尾链失败：${describeError(error)}`)
      })
      return
    }
    await createStageSession(chain)
  }

  /* ---------------- 执行器 A：子代理（可选） ---------------- */

  async function runSubagentChain(chain) {
    const subagents = ctx.get('subagents')
    if (subagents === undefined || typeof subagents.startActivation !== 'function') throw new Error('缺少 subagents 服务')
    for (let stageIndex = 0; stageIndex < cfg.stages.length; stageIndex += 1) {
      chain.stageIndex = stageIndex
      chain.updatedAt = Date.now()
      persist()

      const parent = liveAgent(chain.rootId)
      if (parent === undefined) throw new Error(`父会话 ${chain.rootId} 的 agent 已不在线`)
      const root = sessionsService()?.get(chain.rootId)
      const stage = cfg.stages[stageIndex]
      const abort = new AbortController()
      aborts.set(chain.rootId, abort)
      // 首条提示就一句原话，一个字不多；不传 agentOptions：spawn 继承父会话
      // 的满血模型。
      const request = {
        prompt: [{ type: 'text', text: buildStagePrompt(stage) }],
        parent,
        cwd: chain.cwd,
        maxDepth: 1,
      }
      const preset = root === undefined ? undefined : selectedPreset(root)
      if (preset !== undefined && preset !== '') request.agentPreset = preset
      if (cfg.subagent.agentOptions !== null) request.agentOptions = cfg.subagent.agentOptions

      const activation = await subagents.startActivation(subagentActivationSpec({
        provider: cfg.subagent.provider,
        label: `${stage.titlePrefix} · ${chain.rootTitle || chain.rootId}`.slice(0, 60),
        request,
        signal: abort.signal,
      }))
      chain.currentSessionId = activation.childId
      chain.sessions.push(activation.childId)
      chain.updatedAt = Date.now()
      persist()
      log(`收尾第 ${stageIndex + 1} 步子代理已启动 ${activation.childId}（${stage.id}）`)

      const result = await activation.result
      const summary = resultText(result)
      log(`收尾第 ${stageIndex + 1} 步结束 stopReason=${String(result.stopReason)} 输出=${summary === '' ? '（空）' : summary.slice(0, 4000)}`)
      if (result.diagnostic !== undefined) log(`收尾第 ${stageIndex + 1} 步诊断：${String(result.diagnostic)}`)
      if (result.stopReason !== 'completed') {
        settleChain(chain, 'failed', `收尾链 ${chain.rootId} 在第 ${stageIndex + 1} 步停止（${String(result.stopReason)}）`)
        return
      }

      // 子代理定不了 → 必然把人格请出来拍板，决定发回同一个子代理（非开关）。
      // 拍板失败不作假成功：链标记 failed，把卡点原样留在日志里等人看。
      if (needsDecision(summary, cfg.subagent.decideKeywords)) {
        log(`收尾第 ${stageIndex + 1} 步子代理说定不了，请人格拍板`)
        try {
          const resumed = await decideAndContinue(chain, activation.childId, stage, summary, abort.signal)
          if (resumed !== '') log(`收尾第 ${stageIndex + 1} 步（人格拍板后）输出=${resumed.slice(0, 4000)}`)
        } catch (error) {
          settleChain(
            chain,
            'failed',
            `人格拍板失败，收尾链 ${chain.rootId} 在第 ${stageIndex + 1} 步停下（不作假成功）。卡点原文：${summary.slice(0, 2000)}；原因：${describeError(error)}`
          )
          return
        }
      }

      chain.updatedAt = Date.now()
      persist()
    }
    aborts.delete(chain.rootId)
    settleChain(chain, 'done', `收尾链 ${chain.rootId} 全部完成（${chain.sessions.length} 个子代理）`)
  }

  /** 把人格的决定发回同一个子代理，等它这一轮跑完。 */
  async function decideAndContinue(chain, childId, stage, summary, signal) {
    const subagents = ctx.get('subagents')
    const parent = liveAgent(chain.rootId)
    if (subagents === undefined || parent === undefined) throw new Error('父会话或 subagents 不可用')
    const session = sessionsService()?.get(childId) ?? sessionsService()?.get(chain.rootId)
    const decision = await persona.decide(stage, summary, session)
    if (decision === '') throw new Error('人格没有给出决定')
    // 台账：子代理卡在哪里、人格拍了什么板，供事后复盘。
    recordDecision({
      kind: 'decide',
      rootSessionId: chain.rootId,
      stageSessionId: childId,
      stageId: stage.id,
      stageTitle: stage.titlePrefix,
      stuckReport: summary,
      decision,
    })
    const wait = waitChildTurnEnd(childId, cfg.subagent.decideMaxWaitMs)
    await subagents.sendMessage(parent, childId, [{
      type: 'text',
      text: `【按用户风格拍板】${decision}\n按此继续做完，不要再回头问。`,
    }], { signal })
    log(`已把拍板发给子代理 ${childId}：${decision.slice(0, 300)}`)
    return await wait
  }

  function waitChildTurnEnd(childId, timeoutMs) {
    return new Promise((resolve) => {
      const entry = { done: false, timer: undefined, finish: undefined }
      const finish = (value) => {
        if (entry.done === true) return
        entry.done = true
        clearTimeout(entry.timer)
        const set = childWaiters.get(childId)
        if (set !== undefined) {
          set.delete(entry)
          if (set.size === 0) childWaiters.delete(childId)
        }
        resolve(value)
      }
      entry.finish = finish
      entry.timer = setTimeout(() => finish(''), timeoutMs)
      entry.timer.unref?.()
      const set = childWaiters.get(childId) ?? new Set()
      set.add(entry)
      childWaiters.set(childId, set)
    })
  }

  /* ---------------- 执行器 B：新会话（默认，可见，可代答） ---------------- */

  async function createStageSession(chain) {
    const controller = ctx.get('sessionController')
    if (controller === undefined) throw new Error('缺少 sessionController 服务')
    const root = sessionsService()?.get(chain.rootId)
    const stage = cfg.stages[chain.stageIndex]
    if (stage === undefined) throw new Error(`阶段 ${chain.stageIndex} 不存在`)
    const agentPreset = root === undefined ? undefined : selectedPreset(root)

    const request = chain.workspaceId !== undefined && chain.workspaceId !== ''
      ? { workspaceId: chain.workspaceId, ...(agentPreset === undefined ? {} : { agentPreset }) }
      : { cwd: chain.cwd, ...(agentPreset === undefined ? {} : { agentPreset }) }
    const created = await controller.create(request)
    chain.currentSessionId = created.sessionId
    chain.sessions.push(created.sessionId)
    chain.updatedAt = Date.now()
    stageSessions.set(created.sessionId, chain.rootId)
    persist()

    try {
      const title = stageTitle(stage, chain.rootTitle || (root === undefined ? '' : sessionTitle(root)))
      await controller.rename({ sessionId: created.sessionId, title })
    } catch (error) {
      log(`收尾会话命名失败：${describeError(error)}`)
    }

    if (cfg.dryRun) {
      log(`[dry-run] 本该在 ${created.sessionId} 发第 ${chain.stageIndex + 1} 步提示`)
      return
    }

    const text = buildStagePrompt(stage)
    const abort = new AbortController()
    try {
      await controller.prompt({
        requestId: randomUUID(),
        sessionId: created.sessionId,
        mode: 'queue',
        content: [{ type: 'text', text }],
      }, abort.signal)
    } catch (error) {
      settleChain(
        chain,
        'failed',
        `第 ${chain.stageIndex + 1} 步提示发送失败（${created.sessionId}）：${describeError(error)}`
      )
      return
    }
    log(`收尾第 ${chain.stageIndex + 1} 步已在新会话 ${created.sessionId} 开始（${stage.id}）`)
  }

  async function advance(rootId, stageSession) {
    const chain = chains.get(rootId)
    if (chain === undefined || chain.status !== 'running') return
    if (chain.currentSessionId !== stageSession.id) return
    if (Date.now() - chain.startedAt > cfg.maxChainAgeMs) {
      settleChain(chain, 'failed', `收尾链 ${rootId} 超时放弃`)
      return
    }
    if (!inboxIdle(stageSession)) {
      log(`收尾会话 ${stageSession.id} 还有排队输入，暂不推进`)
      return
    }
    if (chain.stageIndex >= cfg.stages.length - 1) {
      settleChain(chain, 'done', `收尾链 ${rootId} 全部完成（${chain.sessions.length} 个新会话）`)
      return
    }
    chain.stageIndex += 1
    chain.updatedAt = Date.now()
    persist()
    log(`收尾链 ${rootId} 推进到第 ${chain.stageIndex + 1} 步`)
    try {
      await createStageSession(chain)
    } catch (error) {
      settleChain(chain, 'failed', `收尾链 ${rootId} 第 ${chain.stageIndex + 1} 步开场失败：${describeError(error)}`)
    }
  }

  /* ---------------- 事件接线 ---------------- */

  ctx.on('session/event', (session, event) => {
    if (cfg.enabled !== true) return
    try {
      // 任何活动都算「本项目有动静」：继续说话、新会话开干、别的会话干活，
      // 都重置静默计时。收尾链自己的 stage 会话、以及子代理会话不算
      //（前者是链的一部分，后者属于链内部干活）。
      const isStage = stageSessions.has(session.id)
      const isSubagent = session.header?.origin === 'subagent'
      if (!isStage && !isSubagent && (event.type === 'tool/call' || event.type === 'user/message' || event.type === 'turn/start' || event.type === 'turn/end')) {
        touchProject(session)
      }
      if (!isStage && !isSubagent && event.type === 'tool/call') {
        projectLastWorkAt.set(projectKey(session), Date.now())
      }
      if (event.type === 'tool/call') {
        toolCalled.set(session.id, true)
        return
      }
      if (event.type !== 'turn/end') return
      // 记下这个会话最近一次回合结束的原因，供 evaluate() 判断「活干完了」。
      turnEnds.set(session.id, event.data?.reason?.kind ?? 'unknown')
      const waiters = childWaiters.get(session.id)
      if (waiters !== undefined && waiters.size > 0) {
        setTimeout(() => {
          const text = lastAssistantText(session)
          for (const entry of waiters) entry.finish?.(text)
        }, 0)
      }
      // stage 会话结束要立即推进下一步；任务会话只重置静默计时，到期再评估。
      if (isStage) scheduleImmediate(session)
    } catch (error) {
      log(`处理会话事件失败：${describeError(error)}`)
    }
  })

  // 人格代答：只在「新会话」执行器的收尾会话里抢答（必然业务，无开关）；
  // 子代理模式靠信号检测 + 拍板发回，其它会话一律 next()，
  // 绝不干扰任务会话。
  ctx.on('user-questions/request', async (request, next) => {
    try {
      if (cfg.executor !== 'session') return next()
      const agent = request.agent
      if (agent === undefined) return next()
      const sessionId = agent.session?.id
      if (typeof sessionId !== 'string' || !isStageSession(sessionId)) return next()
      if (request.questions.some((question) => question.intent !== undefined)) {
        log(`收尾会话 ${sessionId} 的提问带 plan-review 意图，交回真人`)
        return next()
      }
      const startedAt = Date.now()
      const answer = await persona.answer(request, agent)
      log(`收尾会话 ${sessionId} 已由人格代答（${request.questions.length} 问，${Date.now() - startedAt}ms）`)
      // 让代答肉眼可见：把问题、全部选项、人格选择作为一条消息追加进收尾会话。
      // 用 surfaceOp: 'append' 进可见消息流；source 不是 user，不会触发 agent 多跑一轮。
      if (agent.session !== undefined) {
        try {
          agent.session.append('user/message', buildUserMessage(formatDecisionMessage(request.questions, answer.answers), SOURCE_KIND), { surfaceOp: 'append' })
        } catch (error) {
          log(`写会话内代答记录失败（不影响代答）：${describeError(error)}`)
        }
      }
      // 台账：问题、全部选项、人格答案，供用户事后复盘。
      const rootId = stageSessions.get(sessionId)
      const chain = rootId === undefined ? undefined : chains.get(rootId)
      const stage = chain === undefined ? undefined : cfg.stages[chain.stageIndex]
      recordDecision({
        kind: 'answer',
        rootSessionId: rootId,
        stageSessionId: sessionId,
        stageId: stage?.id,
        stageTitle: stage?.titlePrefix,
        questions: questionsForModel(request.questions),
        answers: answer.answers,
      })
      // 日志里再写一行可读摘要，方便直接 tail。
      const readable = answer.answers
        .map((item) => {
          const question = request.questions.find((entry) => entry.id === item.id)
          return `${question?.header ?? item.id} → ${answerDisplay(item)}`
        })
        .join('；')
      log(`人格代答明细：${readable}`)
      return answer
    } catch (error) {
      log(`人格代答失败，交回真人：${describeError(error)}`)
      return next()
    }
  })

  ctx.on('agent/created', ({ agent }) => {
    if (agent === undefined || typeof agent.session?.id !== 'string') return
    if (isStageSession(agent.session.id)) {
      log(`收尾会话 ${agent.session.id} 的 agent 已就绪，代答生效`)
      return
    }
    if (agent.session.header?.origin === 'subagent') return
    // 新开会话也算「本项目有动静」：重置静默计时，避免刚开新会话就收尾。
    touchProject(agent.session)
  })

  // 手动入口一：斜杠命令 `/finish`。每个会话的 `/` 菜单里都能看到，
  // 用它跳过 20 分钟静默期、立即启动本项目收尾；同一项目只会有一次。
  ctx.inject(['commands'], (child) => {
    child.effect(
      () => child.commands.register({
        name: FINISH_COMMAND,
        description: '立即启动本项目收尾：组件化整理 + 批判提交（不等静默期）',
        handler: async (invocation) => {
          if (typeof invocation?.rawInput === 'string' && invocation.rawInput.trim() !== '') {
            return { kind: 'error', text: `/${FINISH_COMMAND} 不接受参数。` }
          }
          const session = invocation?.agent?.session
          if (session === undefined) return { kind: 'error', text: '拿不到当前会话，无法收尾。' }
          const result = await manualStart(session)
          log(`/${FINISH_COMMAND} 手动触发：${result.ok ? '已启动' : '未启动'} —— ${result.text}`)
          return { kind: result.ok ? 'success' : 'error', text: result.text }
        }
      }),
      'finish-line: /finish command'
    )
  })

  // 手动入口二：HTTP 路由，给将来的会话头部按钮或外部脚本用。
  ctx.inject(['connection'], (child) => {
    child.effect(
      () => child.connection.fetch.register({
        path: TRIGGER_PATH,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body
          try {
            body = await request.json()
          } catch {
            return jsonResponse({ ok: false, error: 'bad request' }, 400)
          }
          const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
          const session = sessionId === '' ? undefined : sessionsService()?.get(sessionId)
          if (session === undefined) return jsonResponse({ ok: false, error: 'unknown session' }, 404)
          const result = await manualStart(session)
          log(`HTTP 手动触发 session=${sessionId}：${result.ok ? '已启动' : '未启动'} —— ${result.text}`)
          return jsonResponse({ ok: result.ok, text: result.text })
        }
      }),
      'finish-line: trigger route'
    )
  })

  ctx.effect(() => {
    loadState()
    // 重启后恢复出来的 running 链一定是断的：进程内 spawn 的子代理已随进程
    // 消失，activation 的 Promise 也丢了，永远不会再推进。直接标 failed，
    // 否则它会一直冒充「正在运行」，挡住手动触发。
    let restoredDead = 0
    for (const chain of chains.values()) {
      if (chain.status !== 'running') continue
      chain.status = 'failed'
      chain.updatedAt = Date.now()
      restoredDead += 1
      log(`重启后恢复的收尾链 ${chain.rootId} 已中断，标记为 failed`)
    }
    if (restoredDead > 0) persist()
    log(`已启用（executor=${cfg.executor}，静默 ${Math.round(cfg.idleMs / 60000)} 分钟无动静才收尾，persona=${cfg.persona.file}，dryRun=${cfg.dryRun}）`)
    return () => {
      for (const entry of projectTimers.values()) clearTimeout(entry.timer)
      projectTimers.clear()
      projectKeyCache.clear()
      for (const abort of aborts.values()) abort.abort()
      aborts.clear()
    }
  })

  return {}
}
