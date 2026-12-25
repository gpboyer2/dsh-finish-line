/**
 * 工作区黑名单：按工作区规范路径匹配，落盘为 JSON。
 *
 * 自动收尾只认这份黑名单；手动 `/finish` 不经过这里。文件每次判定前按
 * mtime/size 刷新，UI 与外部编辑都能立即生效，不需要重启插件。
 */

import fs from 'node:fs'
import path from 'node:path'

import { describeError } from './errors.js'
import { readJsonFile, writeJsonAtomic } from './file.js'

export const BLACKLIST_VERSION = 1

/** 把路径规整成规范绝对路径；路径不存在时退回 path.resolve。 */
export function normalizeBlacklistPath(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') return ''
  const resolved = path.resolve(raw)
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

/** 规整落盘内容：兼容数组或 { paths }，只收字符串路径并去重。 */
export function normalizeBlacklist(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray(raw.paths)
      ? raw.paths
      : []
  const paths = new Set()
  for (const entry of list) {
    const normalized = normalizeBlacklistPath(entry)
    if (normalized !== '') paths.add(normalized)
  }
  return [...paths]
}

/** 目标工作区是否命中黑名单：工作区路径或会话目录任一命中都算。 */
export function isBlacklisted(paths, candidates) {
  if (!Array.isArray(paths) || paths.length === 0) return false
  const blocked = new Set(paths)
  for (const candidate of candidates) {
    const normalized = normalizeBlacklistPath(candidate)
    if (normalized !== '' && blocked.has(normalized)) return true
  }
  return false
}

/**
 * 黑名单仓库。启动时 load()；blocked/list 每次都会按文件状态刷新。
 * set() 立即更新内存并原子写回，供插件配置页逐项开关使用。
 * @param {{file: string, log?: (message: string) => void}} options
 */
export function createBlacklistStore({ file, log = () => {} }) {
  let paths = []
  let stamp = ''
  let read = false

  function refresh() {
    let stat
    try {
      stat = fs.statSync(file)
    } catch (error) {
      const missing = error !== null && typeof error === 'object' && error.code === 'ENOENT'
      if (missing) {
        paths = []
        stamp = ''
        read = true
        return
      }
      if (!read) log(`读取黑名单失败（忽略并继续）：${describeError(error)}`)
      read = true
      return
    }
    const nextStamp = `${stat.mtimeMs}:${stat.size}`
    if (nextStamp === stamp) return
    const result = readJsonFile(file)
    if (!result.ok) {
      log(`解析黑名单失败（忽略并继续）：${describeError(result.error)}`)
      stamp = nextStamp
      return
    }
    paths = normalizeBlacklist(result.value)
    stamp = nextStamp
    read = true
  }

  /** 启动时载入；文件不存在等于空黑名单。 */
  function load() {
    paths = []
    stamp = ''
    read = false
    refresh()
  }

  /** 当前黑名单路径副本。 */
  function list() {
    refresh()
    return [...paths]
  }

  /** 目标工作区是否被拉黑。 */
  function blocked(candidates) {
    refresh()
    return isBlacklisted(paths, candidates)
  }

  /** 加入或移除一个工作区，原子落盘并返回完整列表。 */
  function set(workspacePath, isBlocked) {
    const normalized = normalizeBlacklistPath(workspacePath)
    if (normalized === '') throw new Error('工作区路径为空')
    refresh()
    const next = new Set(paths)
    if (isBlocked === true) next.add(normalized)
    else next.delete(normalized)
    const sorted = [...next].sort()
    writeJsonAtomic(file, { version: BLACKLIST_VERSION, paths: sorted })
    paths = sorted
    try {
      const stat = fs.statSync(file)
      stamp = `${stat.mtimeMs}:${stat.size}`
    } catch {
      stamp = ''
    }
    log(`黑名单已${isBlocked === true ? '加入' : '移除'}：${normalized}（共 ${sorted.length} 个工作区）`)
    return [...sorted]
  }

  return { load, refresh, list, blocked, set }
}
