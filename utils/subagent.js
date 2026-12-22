/**
 * 组装 subagents.startActivation 的入参。
 *
 * 宿主契约：SubagentActivationSpec 直接 extends SubagentStartRequest，
 * prompt / parent / cwd / maxDepth / agentPreset / agentOptions 都必须在顶层。
 * 早先把整包塞进 request 字段，宿主读 spec.parent.id 时 parent 是 undefined，
 * 于是每次启动子代理都抛「Cannot read properties of undefined (reading 'id')」。
 */
export function subagentActivationSpec({ provider, label, request, signal }) {
  return {
    provider,
    label,
    ...request,
    signal,
    delivery: 'caller',
  }
}
