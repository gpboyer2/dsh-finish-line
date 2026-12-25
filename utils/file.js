/** 落盘公共组件：原子写文本 / JSON、读取 JSON 文件。 */

import fs from 'node:fs'
import path from 'node:path'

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
