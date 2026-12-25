/**
 * HTTP 路由组件：手动触发收尾、工作区黑名单配置。
 * 只做请求校验与响应封装；是否允许触发、黑名单如何保存由注入的组件决定。
 */

import { describeError } from './errors.js'
import { jsonResponse, readJsonBody, registerJsonRoute } from './http.js'

/** 手动触发收尾的 HTTP 路由，给会话按钮或外部脚本用。 */
export const TRIGGER_PATH = '/api/finish-line.trigger'

/** 工作区黑名单配置接口（GET 读、POST 逐项开关）。 */
export const BLACKLIST_PATH = '/api/finish-line.blacklist'

/**
 * 把两条路由挂到 connection 服务上。
 * @param {{child: any, host: any, blacklist: any, manualStart: Function, log: Function}} options
 */
export function registerRoutes({ child, host, blacklist, manualStart, log }) {
  registerJsonRoute(child, {
    path: TRIGGER_PATH,
    methods: ['POST'],
    label: 'finish-line: trigger route',
    fetch: async (request) => {
      const body = await readJsonBody(request)
      if (body === undefined) return jsonResponse({ ok: false, error: 'bad request' }, 400)
      const sessionId = typeof body?.sessionId === 'string' ? body.sessionId : ''
      const session = sessionId === '' ? undefined : host.session(sessionId)
      if (session === undefined) return jsonResponse({ ok: false, error: 'unknown session' }, 404)
      const result = await manualStart(session)
      log(`HTTP 手动触发 session=${sessionId}：${result.ok ? '已启动' : '未启动'} —— ${result.text}`)
      return jsonResponse({ ok: result.ok, text: result.text })
    },
  })

  registerJsonRoute(child, {
    path: BLACKLIST_PATH,
    methods: ['GET', 'POST'],
    label: 'finish-line: blacklist route',
    fetch: async (request) => {
      if (request.method === 'GET') return jsonResponse({ ok: true, paths: blacklist.list() })
      const body = await readJsonBody(request)
      if (body === undefined) return jsonResponse({ ok: false, error: 'bad request' }, 400)
      const workspacePath = typeof body?.path === 'string' ? body.path : ''
      if (workspacePath.trim() === '' || typeof body?.blocked !== 'boolean') {
        return jsonResponse({ ok: false, error: 'bad request' }, 400)
      }
      try {
        const paths = blacklist.set(workspacePath, body.blocked)
        return jsonResponse({ ok: true, paths })
      } catch (error) {
        log(`保存黑名单失败：${describeError(error)}`)
        return jsonResponse({ ok: false, error: describeError(error) }, 500)
      }
    },
  })
}
