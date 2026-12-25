/**
 * 文件公共组件：路径规范化、原子写文本 / JSON、读取 JSON 文件、
 * 按文件变化热刷新的 JSON 仓库。
 */

import fs from 'node:fs'
import path from 'node:path'

import { describeError } from './errors.js'

/** 把路径规整成规范绝对路径：存在则解析软链，不存在退回 path.resolve。 */
export function canonicalPath(input) {
  const raw = typeof input === 'string' ? input.trim() : ''
  if (raw === '') return ''
  const resolved = path.resolve(raw)
  try {
    return fs.realpathSync.native(resolved)
  } catch {
    return resolved
  }
}

/**
 * 原子写文本：目录不存在就创建，先写同目录临时文件再 rename 覆盖目标。
 * 任何一步失败都清掉临时文件，绝不留下半截内容。
 */
export function writeFileAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  try {
    fs.writeFileSync(temp, text, 'utf8')
    fs.renameSync(temp, file)
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // 清理临时文件失败不覆盖原始错误
    }
    throw error
  }
}

/** 原子写 JSON：两空格缩进、结尾带换行，文件内容稳定可读。 */
export function writeJsonAtomic(file, value) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`)
}

/**
 * 读取并解析 JSON 文件。
 * 成功返回 { ok: true, value }；失败返回 { ok: false, missing, error }，
 * 由调用方决定是忽略、保留旧值还是重建。
 */
export function readJsonFile(file) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(file, 'utf8')) }
  } catch (error) {
    const missing = error !== null && typeof error === 'object' && error.code === 'ENOENT'
    return { ok: false, missing, error }
  }
}

/**
 * 热读 JSON 仓库组件：每次读取前按文件 mtime/size 判断是否变了，外部编辑立即生效。
 * - 文件不存在：回到 fallback（缺省即默认的场景）。
 * - 读 / 解析失败：保留上一次成功的值，绝不把半截内容当成新配置。
 * - save(value)：原子写回 serialize(value)，并同步内存值与文件戳。
 *
 * 内存里保存的是 normalize 之后的内部形状，文件里是 serialize 出来的原始文档。
 * @param {{
 *   file: string,
 *   fallback: any,
 *   normalize?: (document: any) => any,
 *   serialize?: (value: any) => any,
 *   log?: (message: string) => void,
 *   label?: string,
 * }} options
 */
export function createHotJsonStore({
  file,
  fallback,
  normalize = (document) => document,
  serialize = (value) => value,
  log = () => {},
  label = 'JSON',
}) {
  let value = fallback
  let stamp = ''
  let read = false

  function refresh() {
    let stat
    try {
      stat = fs.statSync(file)
    } catch (error) {
      const missing = error !== null && typeof error === 'object' && error.code === 'ENOENT'
      if (missing) {
        value = fallback
        stamp = ''
        read = true
        return
      }
      if (!read) log(`读取${label}失败（忽略并继续）：${describeError(error)}`)
      read = true
      return
    }
    const nextStamp = `${stat.mtimeMs}:${stat.size}`
    if (nextStamp === stamp) return
    const result = readJsonFile(file)
    if (!result.ok) {
      log(`解析${label}失败（忽略并继续）：${describeError(result.error)}`)
      stamp = nextStamp
      return
    }
    value = normalize(result.value)
    stamp = nextStamp
    read = true
  }

  /** 启动时载入；文件不存在等于使用 fallback。 */
  function load() {
    value = fallback
    stamp = ''
    read = false
    refresh()
  }

  /** 当前值（热刷新后）。调用方若要修改或对外暴露，自行复制。 */
  function get() {
    refresh()
    return value
  }

  /** 保存内部值：原子写回文件，并同步内存与文件戳。 */
  function save(next) {
    writeJsonAtomic(file, serialize(next))
    value = next
    try {
      const stat = fs.statSync(file)
      stamp = `${stat.mtimeMs}:${stat.size}`
    } catch {
      stamp = ''
    }
  }

  return { load, refresh, get, save }
}
