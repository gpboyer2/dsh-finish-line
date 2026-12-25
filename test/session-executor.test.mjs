import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { apply, ACTIVATION_PATH, DEFAULTS, FINISH_COMMAND } from '../index.js'

function waitFor(check, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const startedAt = Date.now()
    const tick = () => {
      try {
        if (check()) return resolve()
      } catch (error) {
        return reject(error)
      }
      if (Date.now() - startedAt > timeoutMs) return reject(new Error(`等待超时（${timeoutMs}ms）`))
      setTimeout(tick, 5)
    }
    tick()
  })
}

function fakeHost(cwd) {
  const sessions = new Map()
  const agents = new Map()
  const handlers = new Map()
  const routes = new Map()
  const commands = new Map()
  const effects = []
  const requests = []
  const prompts = []
  const renames = []
  const subagentCalls = []
  const pinned = []
  let nextStage = 0

  const add = (id, header) => {
    const session = { id, header, events: [] }
    const agent = { id, session, status: 'idle', inbox: { nextTurn: [], nextStep: [] } }
    sessions.set(id, session)
    agents.set(id, agent)
    return { session, agent }
  }

  const root = add('root-1', { cwd })
  agents.get('root-1').status = 'running'

  const ctx = {
    get(name) {
      if (name === 'sessions') return { get: (id) => sessions.get(id) }
      if (name === 'agents') {
        return {
          get: (id) => agents.get(id),
          roots: () => [...agents.values()],
          list: () => [...agents.values()],
        }
      }
      if (name === 'sessionController') {
        return {
          async create(request) {
            requests.push(request)
            nextStage += 1
            const id = `stage-${nextStage}`
            const { session, agent } = add(id, { cwd: request.cwd, ...(request.agentPreset === undefined ? {} : { agentPreset: request.agentPreset }) })
            return { sessionId: session.id, agent }
          },
          async rename(args) {
            renames.push(args)
          },
          async prompt(request, signal) {
            prompts.push({ request, signal })
            // 模拟新会话开始跑这一轮；结束由测试发 turn/end 事件。
            const agent = agents.get(request.sessionId)
            if (agent !== undefined) agent.status = 'running'
          },
        }
      }
      if (name === 'subagents') {
        return {
          async startActivation(spec) {
            subagentCalls.push(spec)
            throw new Error('session 执行器不应调用子代理')
          },
        }
      }
      if (name === 'workspaceRegistry') {
        return {
          list: () => [],
          async pinSession(sessionId) {
            pinned.push(sessionId)
          },
        }
      }
      return undefined
    },
    on(event, handler) {
      const list = handlers.get(event) ?? []
      list.push(handler)
      handlers.set(event, list)
    },
    inject(_deps, callback) {
      callback({
        effect(fn) {
          const cleanup = fn()
          if (typeof cleanup === 'function') effects.push(cleanup)
        },
        commands: {
          register(command) {
            commands.set(command.name, command)
          },
        },
        connection: {
          fetch: {
            register(route) {
              routes.set(route.path, route)
            },
          },
        },
      })
    },
    effect(fn) {
      const cleanup = fn()
      if (typeof cleanup === 'function') effects.push(cleanup)
    },
  }

  const emit = (session, event) => {
    for (const handler of handlers.get('session/event') ?? []) handler(session, event)
  }

  return { ctx, root, sessions, agents, commands, routes, requests, prompts, renames, subagentCalls, pinned, effects, emit }
}

test('默认执行器 session：/finish 串行打开两个新会话，前一个结束后才开下一个', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-session-'))
  const repo = path.join(base, 'repo')
  const profile = path.join(base, 'profile')
  const previousProfileDir = process.env.DSH_PROFILE_DIR
  fs.mkdirSync(repo, { recursive: true })
  fs.mkdirSync(profile, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: repo })
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n')
  execFileSync('git', ['add', 'base.txt'], { cwd: repo })
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { cwd: repo })
  fs.writeFileSync(path.join(repo, 'dirty.txt'), 'dirty\n')
  process.env.DSH_PROFILE_DIR = profile

  const host = fakeHost(repo)
  const logFile = path.join(profile, 'finish-line.log')
  try {
    apply(host.ctx, { logFile, decisionsFile: path.join(profile, 'decisions.jsonl') })
    const command = host.commands.get(FINISH_COMMAND)
    assert.ok(command, '/finish 命令应已注册')

    const first = await command.handler({ agent: host.root.agent, rawInput: '' })
    assert.equal(first.kind, 'success', first.text)
    assert.equal(host.requests.length, 1)
    assert.equal(host.prompts.length, 1)
    assert.equal(host.prompts[0].request.content[0].text, DEFAULTS.stages[0].prompt)
    assert.equal(host.subagentCalls.length, 0, '默认执行器不应调用子代理')
    assert.deepEqual(host.pinned, ['stage-1'], '第一个收尾会话打开后立即置顶')
    assert.match(host.renames[0].title, /^收尾② 组件化整理 ← /)

    // 第一步还在跑：手动再触发会被拦，不会提前开第二个会话。
    const second = await command.handler({ agent: host.root.agent, rawInput: '' })
    assert.equal(second.kind, 'error')
    assert.match(second.text, /正在运行/)
    assert.equal(host.requests.length, 1)
    assert.equal(host.prompts.length, 1)

    const stageOne = host.sessions.get('stage-1')
    const stageOneAgent = host.agents.get('stage-1')
    stageOneAgent.status = 'idle'
    host.emit(stageOne, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await waitFor(() => host.prompts.length === 2)

    assert.equal(host.requests.length, 2)
    assert.equal(host.prompts[0].request.sessionId, 'stage-1')
    assert.equal(host.prompts[1].request.sessionId, 'stage-2')
    assert.equal(host.prompts[1].request.content[0].text, DEFAULTS.stages[1].prompt)
    assert.match(host.renames[1].title, /^收尾③ 批判提交 ← /)
    assert.deepEqual(host.pinned, ['stage-1', 'stage-2'], '第二个收尾会话打开后也置顶')

    const stageTwo = host.sessions.get('stage-2')
    const stageTwoAgent = host.agents.get('stage-2')
    stageTwoAgent.status = 'idle'
    host.emit(stageTwo, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    const stateFile = path.join(profile, 'finish-line.state.json')
    await waitFor(() => {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
      return state.chains['root-1']?.status === 'done'
    })

    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    assert.deepEqual(state.chains['root-1'].sessions, ['stage-1', 'stage-2'])
    assert.equal(host.requests.length, 2, '两步结束后不再开第三个会话')
    assert.equal(host.subagentCalls.length, 0)
    const log = fs.readFileSync(logFile, 'utf8')
    assert.match(log, /执行器=session/)
    assert.match(log, /收尾第 1 步已在新会话 stage-1 开始/)
    assert.match(log, /收尾第 2 步已在新会话 stage-2 开始/)
    assert.match(log, /全部完成（2 个新会话）/)
  } finally {
    for (const cleanup of host.effects) cleanup()
    if (previousProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previousProfileDir
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('dryRun：/finish 对两种执行器都只写判定，不建会话也不启子代理', async () => {
  for (const executor of ['session', 'subagent']) {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-dry-run-'))
    const repo = path.join(base, 'repo')
    const profile = path.join(base, 'profile')
    const previousProfileDir = process.env.DSH_PROFILE_DIR
    fs.mkdirSync(repo, { recursive: true })
    fs.mkdirSync(profile, { recursive: true })
    execFileSync('git', ['init', '-q'], { cwd: repo })
    fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n')
    execFileSync('git', ['add', 'base.txt'], { cwd: repo })
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { cwd: repo })
    fs.writeFileSync(path.join(repo, 'dirty.txt'), 'dirty\n')
    process.env.DSH_PROFILE_DIR = profile

    const host = fakeHost(repo)
    const logFile = path.join(profile, 'finish-line.log')
    try {
      apply(host.ctx, {
        executor,
        dryRun: true,
        logFile,
        decisionsFile: path.join(profile, 'decisions.jsonl'),
      })
      const command = host.commands.get(FINISH_COMMAND)
      const result = await command.handler({ agent: host.root.agent, rawInput: '' })
      assert.equal(result.kind, 'error', `${executor} 下 dry-run 不应启动`)
      assert.match(result.text, /^\[dry-run\]/)
      assert.equal(host.requests.length, 0, `${executor} 下不应创建收尾会话`)
      assert.equal(host.prompts.length, 0, `${executor} 下不应发提示`)
      assert.equal(host.renames.length, 0, `${executor} 下不应命名收尾会话`)
      assert.equal(host.subagentCalls.length, 0, `${executor} 下不应启动子代理`)
      assert.match(fs.readFileSync(logFile, 'utf8'), /手动触发未启动：\[dry-run\]/)
    } finally {
      for (const cleanup of host.effects) cleanup()
      if (previousProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
      else process.env.DSH_PROFILE_DIR = previousProfileDir
      fs.rmSync(base, { recursive: true, force: true })
    }
  }
})

test('工作区激活：默认全部激活，关闭后自动跳过，手动 /finish 仍然可用', async (context) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-activation-flow-'))
  const repo = path.join(base, 'repo')
  const profile = path.join(base, 'profile')
  const previousProfileDir = process.env.DSH_PROFILE_DIR
  fs.mkdirSync(repo, { recursive: true })
  fs.mkdirSync(profile, { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: repo })
  fs.writeFileSync(path.join(repo, 'base.txt'), 'base\n')
  execFileSync('git', ['add', 'base.txt'], { cwd: repo })
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', 'commit', '-q', '-m', 'init'], { cwd: repo })
  fs.writeFileSync(path.join(repo, 'dirty.txt'), 'dirty\n')
  process.env.DSH_PROFILE_DIR = profile

  const activationFile = path.join(profile, 'finish-line.activation.json')
  const host = fakeHost(repo)
  const logFile = path.join(profile, 'finish-line.log')
  try {
    apply(host.ctx, {
      idleMs: 30000,
      logFile,
      decisionsFile: path.join(profile, 'decisions.jsonl'),
      activationFile,
    })

    const route = host.routes.get(ACTIVATION_PATH)
    assert.ok(route, '激活状态接口应已注册')
    const getEmpty = await route.fetch({ method: 'GET' })
    assert.deepEqual((await getEmpty.json()).inactive, [], '没有停用记录时全部工作区默认激活')
    const deactivated = await route.fetch({
      method: 'POST',
      json: async () => ({ path: repo, active: false }),
    })
    const deactivatedBody = await deactivated.json()
    assert.equal(deactivatedBody.ok, true)
    assert.equal(deactivatedBody.inactive.length, 1)
    assert.deepEqual(JSON.parse(fs.readFileSync(activationFile, 'utf8')).inactive, deactivatedBody.inactive)
    const getDeactivated = await route.fetch({ method: 'GET' })
    assert.deepEqual((await getDeactivated.json()).inactive, deactivatedBody.inactive)

    const rootAgent = host.agents.get('root-1')
    rootAgent.status = 'idle'
    context.mock.timers.enable({ apis: ['setTimeout'] })
    host.emit(host.root.session, { type: 'tool/call', data: {} })
    host.emit(host.root.session, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    context.mock.timers.tick(30000)
    context.mock.timers.reset()

    await waitFor(() => fs.readFileSync(logFile, 'utf8').includes('未激活自动收尾'))
    assert.match(fs.readFileSync(logFile, 'utf8'), /不启动收尾：工作区「.+」未激活自动收尾/)
    assert.equal(host.requests.length, 0, '未激活的工作区不应自动开收尾会话')
    assert.equal(host.prompts.length, 0)

    const command = host.commands.get(FINISH_COMMAND)
    const result = await command.handler({ agent: host.root.agent, rawInput: '' })
    assert.equal(result.kind, 'success', result.text)
    assert.equal(host.requests.length, 1, '手动 /finish 不受激活开关限制')
    assert.equal(host.prompts.length, 1)
  } finally {
    context.mock.timers.reset()
    for (const cleanup of host.effects) cleanup()
    if (previousProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previousProfileDir
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('重启恢复：会话执行器最后一步仍在跑时不误标 failed，阶段结束后收口 done', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-resume-'))
  const profile = path.join(base, 'profile')
  const previousProfileDir = process.env.DSH_PROFILE_DIR
  fs.mkdirSync(profile, { recursive: true })
  process.env.DSH_PROFILE_DIR = profile

  const host = fakeHost(base)
  const stageSession = { id: 'stage-1', header: { cwd: base }, events: [] }
  const stageAgent = { id: 'stage-1', session: stageSession, status: 'running', inbox: { nextTurn: [], nextStep: [] } }
  host.sessions.set('stage-1', stageSession)
  host.agents.set('stage-1', stageAgent)
  const now = Date.now()
  fs.writeFileSync(path.join(profile, 'finish-line.state.json'), JSON.stringify({
    version: 1,
    chains: {
      'root-1': {
        rootId: 'root-1',
        cwd: base,
        stageIndex: 1,
        currentSessionId: 'stage-1',
        sessions: ['stage-1'],
        status: 'running',
        startedAt: now,
        updatedAt: now,
        workAt: now,
      },
    },
  }))
  const logFile = path.join(profile, 'finish-line.log')
  try {
    apply(host.ctx, {
      logFile,
      decisionsFile: path.join(profile, 'decisions.jsonl'),
      activationFile: path.join(profile, 'finish-line.activation.json'),
    })
    const log = fs.readFileSync(logFile, 'utf8')
    assert.match(log, /在最后一步仍有会话，继续等待其结束/)
    assert.doesNotMatch(log, /已中断，标记为 failed/)

    stageAgent.status = 'idle'
    host.emit(stageSession, { type: 'turn/end', data: { reason: { kind: 'completed' } } })
    await waitFor(() => {
      const state = JSON.parse(fs.readFileSync(path.join(profile, 'finish-line.state.json'), 'utf8'))
      return state.chains['root-1']?.status === 'done'
    })
  } finally {
    for (const cleanup of host.effects) cleanup()
    if (previousProfileDir === undefined) delete process.env.DSH_PROFILE_DIR
    else process.env.DSH_PROFILE_DIR = previousProfileDir
    fs.rmSync(base, { recursive: true, force: true })
  }
})
