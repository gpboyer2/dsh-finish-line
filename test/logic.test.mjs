import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  DEFAULTS,
  FINISH_COMMAND,
  TRIGGER_PATH,
  buildStagePrompt,
  formatDecisionMessage,
  needsDecision,
  allIdle,
  busyAgentsInProject,
  chainAliveByAgents,
  chainCoversCurrentWork,
  sameProjectIdentity,
  sameRepo,
  manualVerdict,
  parseAnswerJson,
  resolveConfig,
  subagentActivationSpec,
  stageTitle,
  validateAnswers,
} from '../index.js'

const stages = [
  { id: 'a', titlePrefix: '收尾② 组件化整理', prompt: '整理公共函数' },
  { id: 'b', titlePrefix: '收尾③ 批判提交', prompt: '批判提交' },
]

test('resolveConfig 默认值：subagent 执行器、不传 agentOptions（继承父会话满血模型）', () => {
  const cfg = resolveConfig({})
  assert.equal(cfg.executor, 'subagent')
  assert.equal(cfg.subagent.agentOptions, null)
  assert.equal(cfg.requireToolCall, true)
  assert.equal(cfg.stages.length, 2)
})

test('静默期 idleMs 默认 20 分钟，越界被钳制', () => {
  assert.equal(resolveConfig({}).idleMs, 20 * 60 * 1000)
  assert.equal(resolveConfig({ idleMs: 1 }).idleMs, 30000, '低于 30 秒钳到 30 秒')
  assert.equal(resolveConfig({ idleMs: 9 * 60 * 60 * 1000 }).idleMs, 2 * 60 * 60 * 1000, '高于 2 小时钳到 2 小时')
  // 旧的 quietMs 已彻底移除，传了也不生效
  assert.ok(!('quietMs' in resolveConfig({ quietMs: 1 })))
})

test('人格不是开关：enabled/provider/model/decideOnStuck 谁传都进不来', () => {
  const cfg = resolveConfig({
    subagent: { decideOnStuck: false },
    persona: { enabled: false, provider: 'magpie', model: 'local-31-99/qwen3.8-27b' },
  })
  assert.ok(!('decideOnStuck' in cfg.subagent), 'subagent.decideOnStuck 必须不存在')
  assert.ok(!('enabled' in cfg.persona), 'persona.enabled 必须不存在')
  assert.ok(!('provider' in cfg.persona), 'persona.provider 必须不存在（人格路由跟随宿主默认模型）')
  assert.ok(!('model' in cfg.persona), 'persona.model 必须不存在（人格路由跟随宿主默认模型）')
})

test('人格文件默认随插件仓库分发，不指向用户家目录的散落文件', () => {
  const cfg = resolveConfig({})
  assert.ok(cfg.persona.file.endsWith(['persona', 'persona.md'].join('/')), `实际值：${cfg.persona.file}`)
  assert.ok(cfg.persona.file.includes('dsh-finish-line'), `实际值：${cfg.persona.file}`)
})

test('决策台账默认落在 ~/.dsh，可被配置覆盖，记录人类可读', () => {
  const cfg = resolveConfig({})
  assert.match(cfg.decisionsFile, /finish-line\.decisions\.jsonl$/)
  const custom = resolveConfig({ decisionsFile: '/tmp/x.jsonl' })
  assert.equal(custom.decisionsFile, '/tmp/x.jsonl')
})

test('formatDecisionMessage 把问题、全部选项、人格选择都写进会话可见文本', () => {
  const questions = [
    {
      id: 'q1',
      header: '杠杆倍数',
      question: '群委会主席用几倍？',
      options: [
        { label: '3 倍', description: '默认值' },
        { label: '5 倍', description: '用户指定' },
      ],
    },
    { id: 'q2', header: '保证金模式', question: '共享还是分开？', options: [] },
  ]
  const text = formatDecisionMessage(questions, [
    { id: 'q1', selected: ['5 倍'] },
    { id: 'q2', selected: [], custom: '共享' },
  ])
  assert.match(text, /杠杆倍数 — 群委会主席用几倍？/)
  assert.match(text, /- 3 倍：默认值/)
  assert.match(text, /- 5 倍：用户指定/)
  assert.match(text, /人格选择：5 倍/)
  assert.match(text, /人格选择：共享/)
})

test('stageTitle 在 80 字节内', () => {
  const title = stageTitle(stages[0], '一个很长很长很长很长很长很长很长很长很长很长很长很长的会话标题')
  assert.ok(Buffer.byteLength(title, 'utf8') <= 80)
  assert.ok(title.startsWith('收尾② 组件化整理 ← '))
})

test('两步首条提示与用户原文逐字相等，一个多余的字都没有', () => {
  assert.equal(DEFAULTS.stages[0].prompt, 'git diff 将公共函数整理到 utils 相关模块中，要求在组件化、模块化的指导思路下举一反三，以此类推；')
  assert.equal(DEFAULTS.stages[1].prompt, '调用技能 cc-git-commit 同步并推送代码，分批，注意 diff 的过程中批判下、看看有没有隐患、bug、遗漏；')
})

test('硬约束：buildStagePrompt 的输出与步骤原话逐字相等，任何额外内容都算违约', () => {
  // 这是对「不要额外提示词」的硬约束：改了 buildStagePrompt 的拼接逻辑、
  // 往子代理首条消息里塞协议或上下文，这里立刻红。
  for (const stage of [stages[0], stages[1], { id: 'x', prompt: '随便一句原话\n带换行' }, { id: 'y', prompt: '' }]) {
    assert.equal(buildStagePrompt(stage), stage.prompt, `步骤 ${stage.id} 的提示词被篡改`)
  }
  assert.equal(buildStagePrompt(stages[1]), '批判提交')
  assert.doesNotMatch(buildStagePrompt(stages[1]), /子代理|NEED-DECISION|人格|协议|流水线|风格依据/)
})

test('硬约束：源码里不得重新引入拼接额外提示词的函数或配置', () => {
  // 直接静态检查源码文本：任何人想加回 buildSubagentPrompt、subagentRules
  // 或在首条消息里拼接协议，测试直接失败。
  const source = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.js'), 'utf8')
  assert.ok(!/buildSubagentPrompt/.test(source), '不允许重新引入 buildSubagentPrompt')
  assert.ok(!/subagentRules/.test(source), '不允许重新引入 persona.subagentRules')
  assert.ok(!/NEED-DECISION/.test(source), '源码里不得出现 NEED-DECISION 协议字样')
  // 两处发首条提示的位置都必须直接用 buildStagePrompt(stage)，不能有别的拼法。
  const promptHits = source.match(/text:\s*buildStagePrompt\(stage\)/g) ?? []
  assert.equal(promptHits.length, 1, `subagent 首条提示必须是 buildStagePrompt(stage)，实际命中 ${promptHits.length} 处`)
  assert.match(source, /const\s+text\s*=\s*buildStagePrompt\(stage\)/, 'session 首条提示也必须是 buildStagePrompt(stage)')
})

test('人格介入靠信号检测，不靠给子代理的额外提示词', () => {
  assert.ok(DEFAULTS.subagent.decideKeywords.includes('需要拍板'))
  assert.ok(DEFAULTS.subagent.decideKeywords.includes('无法确定'))
  assert.ok(!('subagentRules' in DEFAULTS.persona), 'persona.subagentRules 必须不存在')
})

test('needsDecision 只在子代理自认卡住时才为真', () => {
  const keywords = ['无法确定', '需要拍板', '请你决定']
  assert.equal(needsDecision('已整理完毕，提交完成。', keywords), false)
  assert.equal(needsDecision('这个选择我无法确定，需要你来定。', keywords), true)
  assert.equal(needsDecision('', keywords), false)
})

test('validateAnswers 单选/多选/自定义/无选项', () => {
  const questions = [
    { id: 'q1', options: [{ label: 'A' }, { label: 'B' }] },
    { id: 'q2', multiSelect: true, options: [{ label: 'X' }, { label: 'Y' }] },
    { id: 'q3', options: [{ label: 'C' }] },
    { id: 'q4' },
  ]
  const ok = validateAnswers({
    answers: [
      { id: 'q1', selected: ['A'] },
      { id: 'q2', selected: ['X', 'Y'] },
      { id: 'q3', selected: [], custom: '我自己写' },
      { id: 'q4', selected: [], custom: '文本答案' },
    ],
  }, questions)
  assert.deepEqual(ok.answers[0], { id: 'q1', selected: ['A'] })
  assert.deepEqual(ok.answers[1], { id: 'q2', selected: ['X', 'Y'] })
  assert.deepEqual(ok.answers[2], { id: 'q3', selected: [], custom: '我自己写' })
  assert.deepEqual(ok.answers[3], { id: 'q4', selected: [], custom: '文本答案' })
})

test('validateAnswers 拒绝瞎选：选项标签必须存在、单选必须一个', () => {
  assert.throws(() => validateAnswers({ answers: [{ id: 'q1', selected: ['Z'] }] }, [{ id: 'q1', options: [{ label: 'A' }] }]))
  assert.throws(() => validateAnswers({ answers: [{ id: 'q1', selected: ['A', 'B'] }] }, [{ id: 'q1', options: [{ label: 'A' }, { label: 'B' }] }]))
  assert.throws(() => validateAnswers({ answers: [] }, [{ id: 'q1', options: [{ label: 'A' }] }]))
})

test('parseAnswerJson 容忍代码围栏与前后废话', () => {
  assert.deepEqual(parseAnswerJson('好的：\n```json\n{"answers":[]}\n```\n完'), { answers: [] })
  assert.deepEqual(parseAnswerJson('前言 {"answers":[]} 后语'), { answers: [] })
  assert.throws(() => parseAnswerJson('没有 JSON'))
})

test('allIdle 必须包含触发会话自己：它自己还在跑就不许收尾', () => {
  const idle = { session: { id: 'b' }, status: 'idle', inbox: { nextTurn: [], nextStep: [] } }
  const selfRunning = { session: { id: 'a' }, status: 'running', inbox: { nextTurn: [], nextStep: [] } }
  const selfQueued = { session: { id: 'a' }, status: 'idle', inbox: { nextTurn: [{}], nextStep: [] } }

  assert.equal(allIdle([]), true)
  assert.equal(allIdle([idle]), true)
  // 2026-11-28 事故：会话自己还在 turn 里干活，旧的「排除自己」把它当空闲放行
  assert.equal(allIdle([selfRunning, idle]), false)
  assert.equal(allIdle([selfQueued, idle]), false)
})

test('manualVerdict 只认两件事：链在跑 / 工作区有改动', () => {
  // 1) 收尾链正在运行 → 提示等待（带阶段名）
  const running = manualVerdict({ chainStage: '收尾② 组件化整理' })
  assert.equal(running.ok, false)
  assert.equal(running.running, true)
  assert.match(running.text, /收尾② 组件化整理 正在运行/)
  assert.match(running.text, /等它结束即可/)

  // 2) 工作区有未提交改动 → 允许触发
  const allowed = manualVerdict({ repo: true, dirty: true, changed: 3 })
  assert.equal(allowed.ok, true)
  assert.match(allowed.text, /3 项未提交改动/)

  // 边界：不是 git 仓库 / 没有改动 → 不触发
  assert.equal(manualVerdict({ repo: false }).ok, false)
  assert.equal(manualVerdict({ repo: true, dirty: false }).ok, false)
  assert.match(manualVerdict({ repo: true, dirty: false }).text, /没有未提交改动/)
})

test('僵尸链判定：子代理不再 running 且过了宽限，就视为已死', () => {
  const now = 1_000_000
  const running = { status: 'running' }
  const idle = { status: 'idle' }
  const grace = 2 * 60 * 1000

  // 有 agent 在跑 → 活
  assert.equal(chainAliveByAgents([running], now - 3_600_000, now, grace), true)
  // 没有 agent 在跑，但刚更新过（步骤切换）→ 算活
  assert.equal(chainAliveByAgents([idle], now - 10_000, now, grace), true)
  // 没有 agent 在跑、且早已不更新 → 死链（2026-11-30 blocked 悬案）
  assert.equal(chainAliveByAgents([idle], now - 3_600_000, now, grace), false)
  assert.equal(chainAliveByAgents([], now - 3_600_000, now, grace), false)
})

test('sameRepo：同目录或父子目录算同一项目', () => {
  assert.equal(sameRepo('/p/ppll', '/p/ppll'), true)
  assert.equal(sameRepo('/p/ppll', '/p/ppll/sub'), true)
  assert.equal(sameRepo('/p/ppll/sub', '/p/ppll'), true)
  assert.equal(sameRepo('/p/ppll', '/p/other'), false)
  assert.equal(sameRepo('', '/p/ppll'), false)
})

test('busyAgentsInProject：链已 failed 但子代理仍 running 也要算「别人在跑」', () => {
  const target = { id: 'self', workspaceId: 'w1', cwd: '/p/ppll' }
  const list = [
    { id: 'self', status: 'running', workspaceId: 'w1', cwd: '/p/ppll' },            // 自己，排除
    { id: 'other-session', status: 'idle', workspaceId: 'w1', cwd: '/p/ppll' },       // 别的会话空闲，不算
    { id: 'aa7e0d51', status: 'running', workspaceId: undefined, cwd: '/p/ppll' },    // 子代理：workspace 未知，靠 cwd 命中
    { id: 'other-project', status: 'running', workspaceId: 'w2', cwd: '/p/other' },   // 别的项目，不算
    { id: 'no-cwd', status: 'running', workspaceId: undefined, cwd: '' },             // 没有 cwd，不算任何项目
  ]
  const busy = busyAgentsInProject(list, target)
  assert.deepEqual(busy.map((x) => x.id), ['aa7e0d51'])
})

test('sameProjectIdentity：别的项目/无 cwd 都不会被误判成同一项目', () => {
  // 两边 workspaceId 都有 → 必须相等
  assert.equal(sameProjectIdentity({ workspaceId: 'w1', cwd: '/a' }, { workspaceId: 'w1', cwd: '/b' }), true)
  assert.equal(sameProjectIdentity({ workspaceId: 'w1', cwd: '/a' }, { workspaceId: 'w2', cwd: '/a' }), false)
  // 缺 workspaceId → 精确比 cwd
  assert.equal(sameProjectIdentity({ cwd: '/p/ppll' }, { cwd: '/p/ppll' }), true)
  assert.equal(sameProjectIdentity({ cwd: '/p/ppll' }, { cwd: '/p/other' }), false)
  // 2026-12-03 事故：新会话还没有 cwd（不能用 defaultDirectory 兜底去匹配别的项目）
  assert.equal(sameProjectIdentity({ cwd: '' }, { cwd: '/p/ppll' }), false)
  assert.equal(sameProjectIdentity({}, { cwd: '/p/ppll' }), false)
})

test('子代理入参按宿主契约铺平：parent/prompt 在顶层，没有 request 这一层', () => {
  // 2026-12-17 起的故障：整包塞进 request，宿主读 spec.parent.id 时 parent 为
  // undefined，启动子代理必然抛 Cannot read properties of undefined (reading 'id')。
  const parent = { id: 'session-root' }
  const prompt = [{ type: 'text', text: '整理公共函数' }]
  const request = { prompt, parent, cwd: '/p/ppll', maxDepth: 1, agentPreset: 'default' }
  const spec = subagentActivationSpec({
    provider: 'spawn',
    label: '收尾② 组件化整理 · 标题',
    request,
    signal: new AbortController().signal,
  })

  assert.equal(spec.parent, parent)
  assert.equal(spec.parent.id, 'session-root')
  assert.deepEqual(spec.prompt, prompt)
  assert.equal(spec.cwd, '/p/ppll')
  assert.equal(spec.maxDepth, 1)
  assert.equal(spec.agentPreset, 'default')
  assert.equal(spec.delivery, 'caller')
  assert.equal('request' in spec, false)
})

test('同一轮工作只收尾一次：链结束后没有新工具调用就不重复，有新工具调用才放行', () => {
  const done = { status: 'done', workAt: 1000 }
  assert.equal(chainCoversCurrentWork(done, 1000), true, '时间没变 = 还是同一轮')
  assert.equal(chainCoversCurrentWork(done, 900), true, '最后一次工作更早也不可能重来')
  assert.equal(chainCoversCurrentWork(done, 2000), false, '用户又让 AI 干活调了工具，允许新一轮收尾')
  assert.equal(chainCoversCurrentWork({ status: 'failed', workAt: 1000 }, 1000), true, '失败的旧链同样不空转重试')
  assert.equal(chainCoversCurrentWork({ status: 'failed', workAt: 1000 }, 2000), false, '有新工作可以再起一条')
  assert.equal(chainCoversCurrentWork({ status: 'running', workAt: 1000 }, 2000), true, '运行中的链始终挡住重复')
  assert.equal(chainCoversCurrentWork({ status: 'done' }, 0), true, '旧状态没记时间：重启后没有新动作就不重来')
  assert.equal(chainCoversCurrentWork({ status: 'done' }, 2000), false, '旧状态没记时间：有新的工具调用仍可触发')
})
