/**
 * 人格组件：读蒸馏人格文件、组装系统提示、调宿主默认模型完成拍板 / 代答。
 * 推理路由只跟随宿主 agentDefaultModel 的当前选择，不绑定任何机器。
 */

import fs from 'node:fs'
import { randomUUID } from 'node:crypto'

import { describeError } from './errors.js'
import { parseAnswerJson, questionsForModel, validateAnswers } from './questions.js'
import { sessionDigest } from './text.js'

/** 代答的系统提示（人格文件之后追加）。 */
export const PERSONA_RULES = [
  '',
  '硬性规则：',
  '1. 只能从给出的 options 里选 label，不要发明新选项；只有所有选项都不合适，才用 custom 补充理由。',
  '2. 单选：selected 恰好一个；给 custom 时 selected 置空（custom 覆盖单选）。',
  '3. 多选：selected 可多个，可再补 custom。',
  '4. 没有 options 的问题（纯填空）：selected 为空，只能给 custom。',
  '5. 只输出一个 JSON 对象，不要 Markdown、不要解释：',
  '   {"answers":[{"id":"<问题id>","selected":["<选项label>"],"custom":"<可选>"}]}',
  '6. 每个问题的 id 必须恰好出现一次；不确定时选最保守的那个选项，并在 custom 里写一句为什么。',
].join('\n')

/** 构造一条插件代答的 user 消息（producer-owned source kind）。 */
export function buildUserMessage(text, sourceKind) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: sourceKind },
  }
}

/**
 * @param {{ctx: object, cfg: object, log: Function, sourceKind: string}} options
 */
export function createPersonaClient({ ctx, cfg, log, sourceKind }) {
  let personaCache

  function readPersona() {
    if (personaCache !== undefined) return personaCache
    let text = ''
    try {
      text = fs.readFileSync(cfg.persona.file, 'utf8').trim()
    } catch (error) {
      throw new Error(`人格文件缺失/不可读（${cfg.persona.file}）：${describeError(error)}。本插件的人格随仓库分发，丢了这个文件等于安装损坏`)
    }
    if (text === '') throw new Error(`人格文件是空的：${cfg.persona.file}`)
    personaCache = text
    return personaCache
  }

  /**
   * 人格的推理路由：跟宿主 agentDefaultModel 的当前选择（GUI 里选的默认模型）。
   * 不配置独立路由、不指向任何特定机器；换环境自动换路由。
   */
  function personaRoute() {
    const defaultModel = ctx.get('agentDefaultModel')
    if (defaultModel === undefined || typeof defaultModel.currentSelection !== 'function') {
      throw new Error('缺少 agentDefaultModel 服务，人格拿不到当前模型路由')
    }
    const selection = defaultModel.currentSelection()
    if (typeof selection?.provider !== 'string' || selection.provider === '' || typeof selection?.model !== 'string' || selection.model === '') {
      throw new Error('agentDefaultModel 当前没有可用的 provider/model 选择')
    }
    return { provider: selection.provider, model: selection.model }
  }

  async function resolveReasoningEffort(llm, route) {
    try {
      await llm.resolveCallConfig({ provider: route.provider, model: route.model, reasoningEffort: 'off' })
      return 'off'
    } catch {
      return undefined
    }
  }

  async function streamPersonaLlm(system, userText, session) {
    const llm = ctx.get('llm')
    if (llm === undefined) throw new Error('缺少 llm 服务')
    const route = personaRoute()
    const effort = await resolveReasoningEffort(llm, route)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error('persona timeout')), cfg.persona.timeoutMs)
    try {
      const options = {
        provider: route.provider,
        model: route.model,
        messages: [buildUserMessage(userText, sourceKind)],
        system,
        maxTokens: cfg.persona.maxOutputTokens,
        sessionId: session?.id ?? 'finish-line',
        purpose: 'finish-line-persona',
        signal: controller.signal,
      }
      if (effort !== undefined) options.reasoningEffort = effort
      let text = ''
      let finish
      for await (const chunk of llm.stream(options)) {
        if (!chunk || typeof chunk !== 'object') continue
        if (chunk.type === 'text-delta') text += chunk.text
        else if (chunk.type === 'finish') finish = chunk.reason
      }
      if (finish && finish.kind && finish.kind !== 'stop') {
        throw new Error(`人格模型 finish=${finish.kind}${finish.failure?.message ? `: ${finish.failure.message}` : ''}`)
      }
      return text
    } finally {
      clearTimeout(timer)
    }
  }

  async function callPersonaModel(questions, context, session) {
    const system = `${readPersona()}\n${PERSONA_RULES}`
    const payload = JSON.stringify({ questions, context: context === '' ? '（无摘要）' : context }, null, 2)
    return streamPersonaLlm(system, payload, session)
  }

  /** 子代理卡住时请人格拍板，返回一句可执行的决定。 */
  async function decide(stage, summary, session) {
    const system = [
      readPersona(),
      '',
      '用户此刻不在场。你要替他把这个卡住的地方定下来：',
      '直接给可执行的决定，1-3 句；不要解释你的人格、不要 JSON、不要复述问题。',
    ].join('\n')
    const userText = `收尾步骤：${stage.id}\n子代理说自己卡住了，它的汇报：\n${summary.slice(0, 4000)}\n\n请给出一句可以执行的决定。`
    let lastError
    for (let attempt = 0; attempt <= cfg.persona.retries; attempt += 1) {
      try {
        const text = (await streamPersonaLlm(system, userText, session)).trim()
        if (text !== '') return text
        throw new Error('人格输出为空')
      } catch (error) {
        lastError = error
        log(`人格拍板第 ${attempt + 1} 次失败：${describeError(error)}`)
      }
    }
    throw lastError ?? new Error('人格拍板失败')
  }

  /** 收尾会话的提问由人格代答，返回校验过的 {answers}。 */
  async function answer(request, agent) {
    const questions = questionsForModel(request.questions)
    const context = sessionDigest(agent.session, cfg.persona.maxContextBytes)
    let lastError
    for (let attempt = 0; attempt <= cfg.persona.retries; attempt += 1) {
      try {
        const text = await callPersonaModel(questions, context, agent.session)
        return validateAnswers(parseAnswerJson(text), request.questions)
      } catch (error) {
        lastError = error
        log(`人格代答第 ${attempt + 1} 次失败：${describeError(error)}`)
      }
    }
    throw lastError ?? new Error('人格代答失败')
  }

  return { readPersona, stream: streamPersonaLlm, decide, answer }
}
