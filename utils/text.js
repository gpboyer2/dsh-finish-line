/** 从会话事件 / 子代理结果里提取文本的公共函数。 */

/** 把 content blocks 拼成纯文本（只取 text 块）。 */
export function contentBlocksText(blocks) {
  if (!Array.isArray(blocks)) return ''
  return blocks
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** 从子代理结果里取纯文本（写日志用）。 */
export function resultText(result) {
  try {
    const text = contentBlocksText(result?.output)
    if (text !== '') return text
  } catch {
    // 往下走
  }
  return ''
}

/** 会话最近一条助手消息的纯文本。 */
export function lastAssistantText(session) {
  try {
    const events = Array.isArray(session.events) ? session.events : []
    for (let index = events.length - 1; index >= 0 && index >= events.length - 60; index -= 1) {
      if (events[index]?.type !== 'assistant/message') continue
      const text = contentBlocksText(events[index].data?.message?.content)
      if (text !== '') return text
    }
  } catch {
    // 读不到就算空
  }
  return ''
}

/** 会话最近若干条消息的文本摘要，按字节预算截断。 */
export function sessionDigest(session, maxBytes) {
  const lines = []
  try {
    const events = Array.isArray(session.events) ? session.events : []
    for (let index = events.length - 1; index >= 0 && index >= events.length - 200; index -= 1) {
      const event = events[index]
      if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
      const text = contentBlocksText(event.data?.message?.content)
      if (text === '') continue
      lines.unshift(`${event.type === 'user/message' ? '用户' : '助手'}：${text.slice(0, 3000)}`)
      if (Buffer.byteLength(lines.join('\n\n'), 'utf8') > maxBytes) break
    }
  } catch {
    // 摘要失败不影响代答（模型还能靠问题本身选）
  }
  const joined = lines.join('\n\n')
  if (Buffer.byteLength(joined, 'utf8') <= maxBytes) return joined
  return joined.slice(-Math.floor(maxBytes / 2))
}
