/** 收尾步骤的标题与首条提示词（导出便于单测）。 */

/** 收尾会话标题：「收尾② 组件化整理 ← 原标题」，80 字节内。 */
export function stageTitle(stage, rootTitle) {
  const base = (rootTitle ?? '').trim() || '未命名会话'
  const head = `${stage.titlePrefix} ← `
  const budget = 80
  const headBytes = Buffer.byteLength(head, 'utf8')
  const room = Math.max(4, budget - headBytes)
  let tail = base
  while (Buffer.byteLength(tail, 'utf8') > room && tail.length > 0) tail = tail.slice(0, -1)
  return `${head}${tail}`
}

/**
 * 首条提示就只是那一步的原话，一个字都不多：上下文/人格/协议一律不预置。
 * 人格介入不靠告诉子代理任何协议，靠插件对汇报的信号检测自动触发。
 */
export function buildStagePrompt(stage) {
  return stage.prompt
}
