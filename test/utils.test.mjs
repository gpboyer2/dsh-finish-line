import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as plugin from '../index.js'
import { resolveConfig as resolveConfigInUtils } from '../utils/config.js'
import { canonicalPath, createHotJsonStore, readJsonFile, writeFileAtomic, writeJsonAtomic } from '../utils/file.js'
import { countStatusEntries } from '../utils/git.js'
import { createHostClient, findWorkspace, readProjection } from '../utils/host.js'
import { readJsonBody, registerJsonRoute } from '../utils/http.js'
import { formatDecisionMessage, answerDisplay, answerSummary, questionsForModel } from '../utils/questions.js'
import {
  allIdle,
  canResumeRunningChain,
  isAgentIdle,
  isInboxEmpty,
  sameRepo as sameRepoInUtils,
  sessionCwd,
} from '../utils/session.js'
import { normalizeChain } from '../utils/state.js'
import { contentBlocksText, resultText } from '../utils/text.js'

const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

test('模块边界：utils 不反向依赖 index.js，index.js 兼容导出与 utils 同源', () => {
  const utilsDir = path.join(rootDir, 'utils')
  for (const file of fs.readdirSync(utilsDir).filter((entry) => entry.endsWith('.js'))) {
    const source = fs.readFileSync(path.join(utilsDir, file), 'utf8')
    assert.ok(!/from\s+['"]\.\.\/index\.js['"]/.test(source), `${file} 不得反向依赖 index.js`)
  }
  assert.equal(plugin.resolveConfig, resolveConfigInUtils)
  assert.equal(plugin.sameRepo, sameRepoInUtils)
  assert.equal(plugin.questionsForModel, questionsForModel)
  assert.equal(typeof plugin.validateAnswers, 'function')
  assert.equal(typeof plugin.parseAnswerJson, 'function')
  assert.equal(typeof plugin.subagentActivationSpec, 'function')
})

test('utils 公共工具：改动计数、会话空闲判定、文本提取', () => {
  assert.equal(countStatusEntries(''), 0)
  assert.equal(countStatusEntries(' M a.js\n?? b.js\n'), 2)
  assert.equal(countStatusEntries(undefined), 0)

  assert.equal(isInboxEmpty(undefined), true)
  assert.equal(isInboxEmpty({ inbox: { nextTurn: [1], nextStep: [] } }), false)
  assert.equal(isAgentIdle({ status: 'running', inbox: { nextTurn: [], nextStep: [] } }), false)
  assert.equal(isAgentIdle({ status: 'idle', inbox: { nextTurn: [], nextStep: [] } }), true)
  assert.equal(allIdle([{ status: 'idle', inbox: { nextTurn: [], nextStep: [] } }]), true)

  const resume = { executor: 'session', stageCount: 2, hasStageSession: true, hasStageAgent: true }
  assert.equal(canResumeRunningChain({ stageIndex: 1 }, resume), true, '会话执行器最后一步会话还在，可接管')
  assert.equal(canResumeRunningChain({ stageIndex: 0 }, resume), false, '还在中间步骤，重启后接管不了')
  assert.equal(canResumeRunningChain({ stageIndex: 1 }, { ...resume, executor: 'subagent' }), false, '子代理链无法跨进程接管')
  assert.equal(canResumeRunningChain({ stageIndex: 1 }, { ...resume, hasStageAgent: false }), false, '阶段 agent 已不在，不能假等')

  assert.equal(sessionCwd({ header: { cwd: '/p/a' } }), '/p/a')
  assert.equal(sessionCwd({ header: {} }), '')
  assert.equal(sessionCwd(undefined), '')

  assert.equal(contentBlocksText([{ type: 'text', text: 'a' }, { type: 'image' }, { type: 'text', text: 'b' }]), 'a\nb')
  assert.equal(contentBlocksText([{ type: 'text', text: '  hi  ' }]), 'hi')
  assert.equal(resultText({ output: [{ type: 'text', text: '完成' }] }), '完成')
  assert.equal(resultText({}), '')
})

test('utils 状态与提问：normalizeChain 规整、answerDisplay 展示', () => {
  const chain = normalizeChain({ rootId: 'r1', stageIndex: '2', sessions: ['s1', 2], status: 'weird' })
  assert.equal(chain.rootId, 'r1')
  assert.equal(chain.stageIndex, 2)
  assert.deepEqual(chain.sessions, ['s1', '2'])
  assert.equal(chain.status, 'running')
  assert.equal(chain.updatedAt, 0)

  assert.equal(answerDisplay({ selected: ['A', 'B'] }), 'A / B')
  assert.equal(answerDisplay({ selected: [], custom: '自己写' }), '自己写')
  assert.match(formatDecisionMessage([{ id: 'q1', question: '选哪个？', options: [{ label: 'A' }] }], [{ id: 'q1', selected: ['A'] }]), /人格选择：A/)
})

test('host 组件：会话 / agent / 工作区 / 投影读取与收尾会话置顶', async () => {
  const logs = []
  const pinned = []
  const workspace = { id: 'w1', sessionIds: ['s1'] }
  const session = { id: 's1', header: { cwd: '/p/a', agentPreset: 'fallback' } }
  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: (id) => (id === 's1' ? session : undefined) }
      if (name === 'agents') {
        return {
          get: (id) => (id === 'a1' ? { id: 'a1' } : undefined),
          roots: () => [{ id: 'a1' }],
          list: () => [{ id: 'a1' }, { id: 'a2' }],
        }
      }
      if (name === 'workspaceRegistry') {
        return {
          list: () => [workspace],
          async pinSession(id) {
            pinned.push(id)
          },
        }
      }
      if (name === 'sessionProjections') {
        return {
          stateOf: (_session, key) => {
            if (key === 'title') return '会话标题'
            if (key === 'agentPreset') return 'projected-preset'
            return undefined
          },
        }
      }
      return undefined
    },
  }
  const host = createHostClient({ ctx, log: (line) => logs.push(line) })
  assert.equal(host.sessions().get('s1'), session)
  assert.equal(host.session('s1'), session)
  assert.equal(host.session('missing'), undefined)
  assert.equal(host.agent('a1').id, 'a1')
  assert.equal(host.roots().length, 1)
  assert.equal(host.agentList().length, 2)
  assert.equal(host.workspaceOf(session), workspace)
  assert.equal(host.title(session), '会话标题')
  assert.equal(host.preset(session), 'projected-preset')

  assert.equal(await host.pinSession('s1'), true)
  assert.deepEqual(pinned, ['s1'])
  assert.match(logs.at(-1), /收尾会话 s1 已置顶/)
})

test('host 组件：宿主缺服务或置顶失败时降级，不阻断收尾', async () => {
  const logs = []
  const missing = createHostClient({ ctx: { get: () => undefined }, log: (line) => logs.push(line) })
  assert.equal(missing.session('s1'), undefined)
  assert.equal(missing.agent('s1'), undefined)
  assert.deepEqual(missing.roots(), [])
  assert.deepEqual(missing.agentList(), [])
  assert.equal(missing.workspaceOf({ id: 's1' }), undefined)
  assert.equal(missing.title({ id: 's1', header: {} }), '')
  assert.equal(missing.preset({ id: 's1', header: { agentPreset: 'fallback' } }), 'fallback')
  assert.equal(await missing.pinSession('s1'), false)
  assert.deepEqual(logs, [])

  const failing = createHostClient({
    ctx: {
      get: () => ({
        list: () => [],
        async pinSession() {
          throw new Error('boom')
        },
      }),
    },
    log: (line) => logs.push(line),
  })
  assert.equal(await failing.pinSession('s1'), false)
  assert.match(logs.at(-1), /置顶失败（不影响收尾）：boom/)
})

test('host 组件：工作区列表异常与投影读取抛错时走兜底', () => {
  assert.equal(findWorkspace(undefined, 's1'), undefined)
  assert.equal(findWorkspace({ list: () => null }, 's1'), undefined)
  assert.equal(findWorkspace({ list: () => { throw new Error('boom') } }, 's1'), undefined)
  const ctx = { get: () => ({ stateOf: () => { throw new Error('boom') } }) }
  assert.equal(readProjection(ctx, { id: 's1' }, 'title'), undefined)
})

test('answerSummary：按问题标题列出选择，缺标题退回问题 id', () => {
  assert.equal(
    answerSummary(
      [{ id: 'q1', header: '倍数' }, { id: 'q2' }],
      [{ id: 'q1', selected: ['5 倍'] }, { id: 'q2', selected: [], custom: '共享' }]
    ),
    '倍数 → 5 倍；q2 → 共享'
  )
})

test('file 组件：原子写 JSON、读回、缺失与坏文件可区分', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-file-'))
  try {
    const file = path.join(base, 'nested', 'state.json')
    writeJsonAtomic(file, { version: 1, paths: ['/a'] })
    assert.deepEqual(readJsonFile(file), { ok: true, value: { version: 1, paths: ['/a'] } })
    assert.equal(fs.existsSync(`${file}.${process.pid}.tmp`), false)
    assert.match(fs.readFileSync(file, 'utf8'), /\n$/)

    fs.writeFileSync(file, 'not json', 'utf8')
    const broken = readJsonFile(file)
    assert.equal(broken.ok, false)
    assert.equal(broken.missing, false)
    assert.ok(broken.error instanceof Error)

    const missing = readJsonFile(path.join(base, 'missing.json'))
    assert.equal(missing.ok, false)
    assert.equal(missing.missing, true)

    writeFileAtomic(file, 'plain text')
    assert.equal(fs.readFileSync(file, 'utf8'), 'plain text')

    assert.equal(canonicalPath(''), '')
    assert.equal(canonicalPath(undefined), '')
    assert.equal(canonicalPath(path.join(os.tmpdir(), '.')), canonicalPath(os.tmpdir()))
    const missingPath = path.join(base, 'not-created', 'nested')
    assert.equal(canonicalPath(missingPath), path.resolve(missingPath), '路径不存在时退回 resolve')

    const hotFile = path.join(base, 'hot.json')
    const hot = createHotJsonStore({
      file: hotFile,
      fallback: { count: 0 },
      normalize: (document) => ({ count: Number(document?.wrapped ?? document?.count) || 0 }),
      serialize: (value) => ({ wrapped: value.count }),
    })
    hot.load()
    assert.deepEqual(hot.get(), { count: 0 }, '文件不存在用 fallback')
    hot.save({ count: 2 })
    assert.deepEqual(JSON.parse(fs.readFileSync(hotFile, 'utf8')), { wrapped: 2 })
    assert.deepEqual(hot.get(), { count: 2 })
    fs.writeFileSync(hotFile, JSON.stringify({ count: 5 }), 'utf8')
    assert.deepEqual(hot.get(), { count: 5 }, '外部改写后按 mtime/size 热刷新')
    fs.writeFileSync(hotFile, 'not json', 'utf8')
    assert.deepEqual(hot.get(), { count: 5 }, '坏文件保留上一次有效值')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('http 组件：请求体是合法 JSON 才返回，坏 JSON 返回 undefined', async () => {
  assert.deepEqual(await readJsonBody({ json: async () => ({ path: '/a' }) }), { path: '/a' })
  assert.equal(await readJsonBody({ json: async () => null }), null)
  assert.equal(await readJsonBody({ json: async () => { throw new Error('bad json') } }), undefined)
})

test('http 组件：registerJsonRoute 统一 requestBody 并挂到生命周期', () => {
  const routes = []
  const labels = []
  const child = {
    effect(fn, label) {
      labels.push(label)
      fn()
    },
    connection: {
      fetch: {
        register(route) {
          routes.push(route)
        },
      },
    },
  }
  registerJsonRoute(child, { path: '/x', methods: ['GET'], label: 'test route', fetch: () => 'ok' })
  assert.deepEqual(labels, ['test route'])
  assert.equal(routes.length, 1)
  assert.equal(routes[0].path, '/x')
  assert.deepEqual(routes[0].methods, ['GET'])
  assert.equal(routes[0].requestBody, 'buffered')
  assert.equal(routes[0].fetch(), 'ok')
})
