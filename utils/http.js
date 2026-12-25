/** 路由公共组件：统一 JSON 响应、请求体读取与路由生命周期。 */

export function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/** 读取 JSON 请求体；不是合法 JSON（或没有 body）时返回 undefined。 */
export async function readJsonBody(request) {
  try {
    return await request.json()
  } catch {
    return undefined
  }
}

/**
 * 注册一条需要读取 body 的 fetch 路由，并挂到 child 的生命周期上。
 * 统一 requestBody 模式，后续新路由不必各自重复生命周期代码。
 */
export function registerJsonRoute(child, { path, methods, fetch, label }) {
  child.effect(
    () => child.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch }),
    label
  )
}
