/**
 * 宿主服务访问组件：把 ctx.get(name) 的防御式读取收在一处。
 * 宿主缺服务时降级为 undefined / [] / false，由编排层决定如何处理。
 */

import { describeError } from './errors.js'

/** 在 registry.list() 里找包含该会话的工作区；无服务或列表异常时返回 undefined。 */
export function findWorkspace(registry, sessionId) {
  if (registry === undefined || registry === null || typeof registry.list !== 'function') return undefined
  try {
    const workspaces = registry.list()
    if (!Array.isArray(workspaces)) return undefined
    for (const workspace of workspaces) {
      if (Array.isArray(workspace?.sessionIds) && workspace.sessionIds.includes(sessionId)) return workspace
    }
  } catch {
    // 没有工作区服务或列表读失败时退回 cwd
  }
  return undefined
}

/** 读会话投影里的非空字符串；没有投影服务或读失败时返回 undefined。 */
export function readProjection(ctx, session, key) {
  try {
    const value = ctx.get('sessionProjections')?.stateOf(session, key)
    if (typeof value === 'string' && value !== '') return value
  } catch {
    // 没有投影服务或读失败时退回调用方的兜底
  }
  return undefined
}

/** 宿主服务组件：会话 / agent / 工作区 / 会话投影 / 收尾会话置顶。 */
export function createHostClient({ ctx, log }) {
  function sessions() {
    return ctx.get('sessions')
  }

  function session(sessionId) {
    return sessions()?.get(sessionId)
  }

  function agent(sessionId) {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.get !== 'function') return undefined
    return agents.get(sessionId)
  }

  function roots() {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.roots !== 'function') return []
    return agents.roots()
  }

  function agentList() {
    const agents = ctx.get('agents')
    if (agents === undefined || typeof agents.list !== 'function') return []
    return agents.list()
  }

  function workspaceOf(session) {
    try {
      return findWorkspace(ctx.get('workspaceRegistry'), session?.id)
    } catch {
      // 没有工作区服务时退回 cwd
      return undefined
    }
  }

  function projection(session, key) {
    return readProjection(ctx, session, key)
  }

  function title(session) {
    return projection(session, 'title') ?? ''
  }

  function preset(session) {
    return projection(session, 'agentPreset') ?? session?.header?.agentPreset
  }

  /**
   * 把收尾会话钉到侧栏最前：置顶会话在分组与平铺视图里都排在普通会话前面。
   * 宿主没有工作区服务或置顶失败时只写日志，不影响收尾链继续。
   */
  async function pinSession(sessionId) {
    const registry = ctx.get('workspaceRegistry')
    if (registry === undefined || typeof registry.pinSession !== 'function') return false
    try {
      await registry.pinSession(sessionId)
      log(`收尾会话 ${sessionId} 已置顶`)
      return true
    } catch (error) {
      log(`收尾会话 ${sessionId} 置顶失败（不影响收尾）：${describeError(error)}`)
      return false
    }
  }

  return { sessions, session, agent, roots, agentList, workspaceOf, projection, title, preset, pinSession }
}
