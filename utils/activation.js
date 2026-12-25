/**
 * 工作区激活状态：自动收尾默认对所有工作区激活。
 *
 * 只把“未激活”的工作区路径作为例外持久化，新工作区天然处于激活状态。
 * 热读与原子落盘走 utils/file.js 的公共仓库组件；这里只保留激活语义。
 */

import { canonicalPath, createHotJsonStore } from './file.js'

export const ACTIVATION_VERSION = 1

/** 规整落盘内容：兼容数组或 { inactive }，只收字符串路径并去重。 */
export function normalizeInactivePaths(raw) {
  const list = Array.isArray(raw)
    ? raw
    : raw !== null && typeof raw === 'object' && Array.isArray(raw.inactive)
      ? raw.inactive
      : []
  const paths = new Set()
  for (const entry of list) {
    const normalized = canonicalPath(entry)
    if (normalized !== '') paths.add(normalized)
  }
  return [...paths]
}

/** 目标工作区是否激活：工作区路径或会话目录在未激活记录里就不激活。 */
export function isWorkspaceActive(inactivePaths, candidates) {
  if (!Array.isArray(inactivePaths) || inactivePaths.length === 0) return true
  const inactive = new Set(inactivePaths)
  for (const candidate of candidates) {
    const normalized = canonicalPath(candidate)
    if (normalized !== '' && inactive.has(normalized)) return false
  }
  return true
}

/**
 * 激活状态仓库。启动时 load()；listInactive/isActive 每次都会按文件状态刷新。
 * setActive() 立即更新内存并原子写回，供设置页逐个开关使用。
 * @param {{file: string, log?: (message: string) => void}} options
 */
export function createActivationStore({ file, log = () => {} }) {
  const store = createHotJsonStore({
    file,
    fallback: [],
    normalize: normalizeInactivePaths,
    serialize: (inactive) => ({ version: ACTIVATION_VERSION, inactive }),
    log,
    label: '激活状态',
  })

  /** 当前未激活路径副本。 */
  function listInactive() {
    return [...store.get()]
  }

  /** 目标工作区是否处于自动收尾激活状态。 */
  function isActive(candidates) {
    return isWorkspaceActive(store.get(), candidates)
  }

  /** 激活或停用一个工作区，原子落盘并返回完整未激活列表。 */
  function setActive(workspacePath, active) {
    const normalized = canonicalPath(workspacePath)
    if (normalized === '') throw new Error('工作区路径为空')
    if (typeof active !== 'boolean') throw new Error('激活状态必须是布尔值')
    const next = new Set(store.get())
    if (active) next.delete(normalized)
    else next.add(normalized)
    const sorted = [...next].sort()
    store.save(sorted)
    log(`自动收尾已${active ? '激活' : '停用'}：${normalized}（未激活 ${sorted.length} 个工作区）`)
    return [...sorted]
  }

  return { load: store.load, refresh: store.refresh, listInactive, isActive, setActive }
}
