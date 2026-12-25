/** 会话 / agent / 项目身份的纯判定（导出便于单测）。 */

/** 项目身份用的路径：只取会话自己的 header.cwd，绝不拿 defaultDirectory 兜底。 */
export function sessionCwd(session) {
  const cwd = session?.header?.cwd
  return typeof cwd === 'string' ? cwd : ''
}

/** agent 是否没有排队输入（只看 inbox，不看 status）。 */
export function isInboxEmpty(agent) {
  if (agent === undefined) return true
  const nextTurn = Array.isArray(agent.inbox?.nextTurn) ? agent.inbox.nextTurn.length : 0
  const nextStep = Array.isArray(agent.inbox?.nextStep) ? agent.inbox.nextStep.length : 0
  return nextTurn === 0 && nextStep === 0
}

/** 一个 agent 是否彻底空闲：不在跑 turn（含等审批/等回答），也没有排队输入。 */
export function isAgentIdle(agent) {
  if (agent === undefined) return true
  if (agent.status === 'running') return false
  return isInboxEmpty(agent)
}

/**
 * 这些 agent 是否都空闲（不在跑 turn、无排队输入）。
 *
 * **必须把自己也算进去**：2026-11-28 session-f3348634 就是触发会话自己还在
 * 干活（turn 1 跑了 40 分钟），旧的「排除自己」逻辑把它当空闲放行，收尾链
 * 在它干到一半时就启动了。现在用 20 分钟静默计时，触发时 status 早已稳定，
 * 不需要再为「turn/end 后 status 短暂滞后」让路。
 * @param {Array} agents 本项目内的 agent 列表（含触发会话自己）
 */
export function allIdle(agents) {
  return agents.every((agent) => agent === undefined || isAgentIdle(agent))
}

/**
 * 已结束的收尾链是否已经覆盖当前这一轮工作：自这条链启动以来，
 * 本项目再没有出现新的工具调用。
 *
 * 用来堵住「完成后删掉旧链 → 静默计时器到点 → 同一轮再收尾一次」的循环：
 * 会话的「本轮干过活」标志和最近回合结束原因都是整轮有效的，链一删，
 * 它们仍然为真，同一轮就会被反复收尾。
 *
 * 用「最后一次工作活动的时间」判定，而不是进程内递增序号：时间在
 * DSH 重启后仍然可比，序号会从 0 重新数，旧链会把重启后的新消息误拦掉。
 *
 * @param {{status?: string, workAt?: number}} chain
 * @param {number} currentWorkAt 本项目最后一次工具调用的时间
 */
export function chainCoversCurrentWork(chain, currentWorkAt) {
  if (chain === null || typeof chain !== 'object') return false
  if (chain.status === 'running') return true
  const at = Number(chain.workAt ?? 0)
  if (!Number.isFinite(at)) return false
  return Number(currentWorkAt) <= at
}

/**
 * 用户主动触发（`/finish`、HTTP）的判定：只认两件事——
 *   1. 收尾链是否正在运行（在跑就提示等待，不重复启动）；
 *   2. 工作区有没有未提交改动（有就允许触发）。
 * 不看「本轮有没有工具调用」「有没有 completed 回合」「别的会话是否在跑」：
 * 用户主动点，就按他的意图办，他自己负责时机。
 * @param {{chainStage?: string, repo?: boolean, dirty?: boolean, changed?: number}} state
 */
export function manualVerdict(state) {
  if (state.chainStage !== undefined) {
    return { ok: false, running: true, text: `${state.chainStage} 正在运行，等它结束即可（不用再点）。` }
  }
  if (state.repo === false) {
    return { ok: false, text: '当前目录不是 Git 仓库，没有可收尾的改动。' }
  }
  if (state.dirty !== true) {
    return { ok: false, text: '工作区没有未提交改动，不需要收尾。' }
  }
  return { ok: true, text: `工作区有 ${state.changed ?? 0} 项未提交改动，已启动收尾：组件化整理 → 批判提交。` }
}

/**
 * 链是否真的活着：名下任一会话的 agent 在 running，或它刚更新过（过渡宽限）。
 *
 * 2026-11-30 那条 software-factory 链：子代理第一回合就 blocked，
 * activation.result 不再返回，链状态却一直停在 running，两小时后还冒充
 * 「组件化整理 正在运行」。这里以「有没有 agent 真在跑」为准。
 * @param {Array} agents 链名下会话的 live agent（可能含 undefined）
 * @param {number} updatedAt 链最后更新时间
 * @param {number} now 当前时间
 * @param {number} graceMs 步骤切换/刚 spawn 的宽限
 */
export function chainAliveByAgents(agents, updatedAt, now = Date.now(), graceMs = 0) {
  if (agents.some((agent) => agent !== undefined && agent.status === 'running')) return true
  return now - updatedAt < graceMs
}

/**
 * 重启后，一条 running 链是否还能由本进程接管。
 *
 * 只有「会话执行器 + 已在最后一步 + 阶段会话和 agent 都还在」这一种情况可以
 * 继续等它结束：它的 agent 归宿主管理，turn 结束后事件会把链收口。其余 running
 * 链（子代理、或阶段会话已没了）在进程内没有可等的结果，必须当场标 failed。
 * @param {{stageIndex?: number}} chain 落盘恢复出来的链
 * @param {{executor: string, stageCount: number, hasStageSession: boolean, hasStageAgent: boolean}} state
 */
export function canResumeRunningChain(chain, { executor, stageCount, hasStageSession, hasStageAgent }) {
  if (executor !== 'session') return false
  if (!Number.isFinite(chain?.stageIndex)) return false
  if (!Number.isFinite(stageCount) || chain.stageIndex < stageCount - 1) return false
  return hasStageSession === true && hasStageAgent === true
}

/** 两个路径是否同一项目（相同或互为父子目录）。 */
export function sameRepo(a, b) {
  if (a === b) return true
  if (typeof a !== 'string' || typeof b !== 'string' || a === '' || b === '') return false
  return a.startsWith(b + '/') || b.startsWith(a + '/')
}

/**
 * 判断两个会话是否同一项目。只信两样：workspaceId（两边都有才比）、
 * `session.header.cwd`（两边都非空才比，且要精确相等）。
 *
 * 绝不拿 workingDirectory.get() 的 defaultDirectory 兜底当项目身份——那会把
 * 刚建、还没有 header.cwd 的新会话错算进「上次用过的目录」项目里，
 * 从而被别的项目的收尾链误拦（2026-12-03 的事故）。不确定时按「不同项目」
 * 处理：宁可放行，也不误拦别人的项目。
 * @param {{workspaceId?: string, cwd?: string}} a
 * @param {{workspaceId?: string, cwd?: string}} b
 */
export function sameProjectIdentity(a, b) {
  if (a === undefined || b === undefined) return false
  if (a.workspaceId !== undefined && b.workspaceId !== undefined) return a.workspaceId === b.workspaceId
  const ac = typeof a.cwd === 'string' ? a.cwd : ''
  const bc = typeof b.cwd === 'string' ? b.cwd : ''
  if (ac !== '' && bc !== '') return ac === bc
  return false
}

/**
 * 从「活着的 agent 快照」里挑出本项目内、除自己以外、正在运行的。
 * 每条形如 { id, status, workspaceId, cwd }。
 *
 * 2026-12-01：c2fde946 的链已 failed、子代理 aa7e0d51 却仍在跑，只用链状态
 * 判断会漏掉它，结果和另一个会话（ff66b29f）的子代理抢同一个仓库。必须按
 * 「真实活着的 agent」判，不能按链状态判。
 */
export function busyAgentsInProject(list, target = {}) {
  return list.filter((item) => item !== undefined
    && item.status === 'running'
    && item.id !== target.id
    && sameProjectIdentity(item, target))
}

/** 会话最近的事件里是否出现过工具调用（只回看最近 300 条）。 */
export function sessionHasToolCall(session, lookback = 300) {
  try {
    const events = Array.isArray(session?.events) ? session.events : []
    for (let index = events.length - 1; index >= 0 && index >= events.length - lookback; index -= 1) {
      if (events[index]?.type === 'tool/call') return true
    }
  } catch {
    // 读不到就从没有算
  }
  return false
}
