/** 运行时落盘：日志、决策台账、链状态（原子写）。 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { describeError } from './errors.js'

export const STATE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000
export const STATE_MAX_CHAINS = 300

export function guardHome() {
  return process.env.DSH_PROFILE_DIR ?? process.env.DSH_HOME ?? path.join(os.homedir(), '.dsh')
}

export function stateFile() {
  return path.join(guardHome(), 'finish-line.state.json')
}

/** 把落盘的原始链记录规整成固定形状。 */
export function normalizeChain(raw) {
  return {
    rootId: String(raw.rootId ?? ''),
    cwd: String(raw.cwd ?? ''),
    workspaceId: typeof raw.workspaceId === 'string' ? raw.workspaceId : undefined,
    rootTitle: String(raw.rootTitle ?? ''),
    stageIndex: Number.isFinite(Number(raw.stageIndex)) ? Number(raw.stageIndex) : 0,
    currentSessionId: String(raw.currentSessionId ?? ''),
    sessions: Array.isArray(raw.sessions) ? raw.sessions.map(String) : [],
    status: raw.status === 'done' || raw.status === 'failed' ? raw.status : 'running',
    startedAt: Number.isFinite(Number(raw.startedAt)) ? Number(raw.startedAt) : 0,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : 0,
    workAt: Number.isFinite(Number(raw.workAt)) ? Number(raw.workAt) : 0,
  }
}

/** 追加一行到文件，目录不存在就建；失败只回调，不抛出。 */
export function appendLine(file, line, onError) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.appendFileSync(file, `${line}\n`, 'utf8')
  } catch (error) {
    onError?.(error)
  }
}

/** 日志组件：带时间戳追加写文件；dryRun 时同时打印到控制台。 */
export function createLogger({ file, dryRun }) {
  return function log(message) {
    const line = `[${new Date().toISOString()}] ${message}`
    // 日志失败不影响主流程
    appendLine(file, line)
    if (dryRun) console.log(`[finish-line] ${message}`)
  }
}

/** 决策台账组件：一条 JSONL = 一次决策；写失败只记日志，绝不影响收尾主流程。 */
export function createDecisionLedger({ file, log }) {
  return function recordDecision(entry) {
    const row = { at: new Date().toISOString(), ...entry }
    appendLine(file, JSON.stringify(row), (error) => {
      log(`写决策台账失败（不影响收尾）：${describeError(error)}`)
    })
  }
}

/**
 * 链状态仓库：从磁盘恢复、按保留期/条数裁剪后原子写回。
 * @param {{file: string, chains: Map, stageSessions: Map, log: Function, retentionMs?: number, maxChains?: number}} options
 */
export function createStateStore({
  file,
  chains,
  stageSessions,
  log,
  retentionMs = STATE_RETENTION_MS,
  maxChains = STATE_MAX_CHAINS,
}) {
  function load() {
    let parsed
    try {
      parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch (error) {
      if (error && typeof error === 'object' && error.code === 'ENOENT') return
      log(`读取状态失败（忽略并重建）：${describeError(error)}`)
      return
    }
    const rows = parsed && typeof parsed === 'object' ? parsed.chains : undefined
    if (rows === null || typeof rows !== 'object') return
    const now = Date.now()
    for (const [rootId, raw] of Object.entries(rows)) {
      const chain = normalizeChain({ ...(raw ?? {}), rootId })
      if (chain.rootId === '' || now - chain.updatedAt > retentionMs) continue
      chains.set(chain.rootId, chain)
      for (const sessionId of chain.sessions) if (sessionId !== '') stageSessions.set(sessionId, chain.rootId)
    }
  }

  function persist() {
    const now = Date.now()
    const rows = [...chains.values()]
      .filter((chain) => now - chain.updatedAt <= retentionMs)
      .sort((left, right) => right.updatedAt - left.updatedAt)
      .slice(0, maxChains)
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      const temp = `${file}.${process.pid}.tmp`
      fs.writeFileSync(temp, `${JSON.stringify({ version: 1, chains: Object.fromEntries(rows.map((chain) => [chain.rootId, chain])) }, null, 2)}\n`, 'utf8')
      fs.renameSync(temp, file)
    } catch (error) {
      log(`写状态失败：${describeError(error)}`)
    }
  }

  return { load, persist }
}
