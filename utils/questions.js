/** 提问与人格代答的纯逻辑：裁剪、校验、解析、展示。 */

/** 把问题裁剪成给模型看的形状（不出卖宿主内部对象）。 */
export function questionsForModel(questions) {
  return questions.map((question) => ({
    id: question.id,
    header: question.header,
    question: question.question,
    detail: question.detail,
    multiSelect: question.multiSelect === true,
    options: (question.options ?? []).map((option) => ({
      label: option.label,
      description: option.description,
    })),
  }))
}

/**
 * 校验模型给出的答案：每个问题恰好一条、选项 label 必须来自问题本身。
 * @throws 校验失败时抛错，调用方降级给真人。
 */
export function validateAnswers(raw, questions) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.answers)) throw new Error('答案不是 {answers:[...]}')
  const out = []
  for (const question of questions) {
    const item = raw.answers.find((entry) => entry && entry.id === question.id)
    if (item === undefined) throw new Error(`问题 ${question.id} 没有答案`)
    const options = question.options ?? []
    const rawSelected = Array.isArray(item.selected) ? item.selected : []
    const selected = rawSelected.filter((label) => typeof label === 'string' && options.some((option) => option.label === label))
    const custom = typeof item.custom === 'string' && item.custom.trim() !== '' ? item.custom.trim() : undefined
    if (options.length === 0) {
      if (custom === undefined) throw new Error(`问题 ${question.id} 没有选项，需要 custom 文本`)
      out.push({ id: question.id, selected: [], custom })
      continue
    }
    if (question.multiSelect) {
      if (selected.length === 0 && custom === undefined) throw new Error(`问题 ${question.id} 是多选，但没选任何项`)
      out.push({ id: question.id, selected, ...(custom === undefined ? {} : { custom }) })
      continue
    }
    if (custom !== undefined) {
      out.push({ id: question.id, selected: [], custom })
      continue
    }
    if (selected.length !== 1) throw new Error(`问题 ${question.id} 是单选，需要恰好一个选项`)
    out.push({ id: question.id, selected })
  }
  return { answers: out }
}

/** 从模型输出里抠出 JSON（容忍 ```json 包裹与前后废话）。 */
export function parseAnswerJson(text) {
  const trimmed = (text ?? '').trim()
  if (trimmed === '') throw new Error('模型没有输出')
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : trimmed
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('模型输出里没有 JSON 对象')
  return JSON.parse(candidate.slice(start, end + 1))
}

/** 人格答案的可见文本：选了选项就列选项，纯 custom 就显示 custom。 */
export function answerDisplay(answer) {
  return answer.custom !== undefined && answer.selected.length === 0
    ? answer.custom
    : answer.selected.join(' / ')
}

/** 人格代答的可读摘要（写日志用）：问题标题 → 人格选择。 */
export function answerSummary(questions, answers) {
  return answers
    .map((item) => {
      const question = questions.find((entry) => entry.id === item.id)
      return `${question?.header ?? item.id} → ${answerDisplay(item)}`
    })
    .join('；')
}

/**
 * 把一次人格代答格式化成会话里肉眼可读的消息：问题、全部选项、人格选择。
 * 这条消息会以 user/message 追加进收尾会话，用户随时能看到、复盘。
 * @param {Array} questions 宿主给的原始问题（含 options）
 * @param {Array} answers 人格给出的答案（{id, selected, custom?}）
 */
export function formatDecisionMessage(questions, answers) {
  const lines = ['【人格代答】收尾会话的提问已由蒸馏人格替你决定：']
  for (const question of questions) {
    const answer = answers.find((item) => item && item.id === question.id)
    lines.push('')
    const head = question.header !== undefined && question.header !== '' ? `${question.header} — ` : ''
    lines.push(`问题：${head}${question.question ?? ''}`)
    if (Array.isArray(question.options) && question.options.length > 0) {
      lines.push('选项：')
      for (const option of question.options) {
        const desc = option.description !== undefined && option.description !== '' ? `：${option.description}` : ''
        lines.push(`- ${option.label}${desc}`)
      }
    }
    let chosen = '（无记录）'
    if (answer !== undefined) chosen = answerDisplay(answer)
    lines.push(`人格选择：${chosen}`)
  }
  return lines.join('\n')
}

/** 子代理汇报里出现「定不了」的信号，才请人格出场。 */
export function needsDecision(text, keywords) {
  if (typeof text !== 'string' || text === '') return false
  return keywords.some((keyword) => typeof keyword === 'string' && keyword !== '' && text.includes(keyword))
}
