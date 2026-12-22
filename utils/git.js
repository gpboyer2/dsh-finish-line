/** git 探测：超时、失败一律降级为 null / 空信息，不阻断收尾判定。 */

import { execFile } from 'node:child_process'

/** 统计 git status --porcelain 的改动项数（忽略空行）。 */
export function countStatusEntries(status) {
  if (typeof status !== 'string') return 0
  return status.split('\n').filter((line) => line.trim() !== '').length
}

/** 创建带超时的 git 客户端。 */
export function createGit({ timeoutMs }) {
  function run(cwd, args) {
    return new Promise((resolve) => {
      execFile('git', ['-C', cwd, ...args], { timeout: timeoutMs, maxBuffer: 1 << 20 }, (error, stdout) => {
        resolve(error ? null : stdout)
      })
    })
  }

  async function info(cwd) {
    if (typeof cwd !== 'string' || cwd === '') return { repo: false, dirty: false }
    const inside = await run(cwd, ['rev-parse', '--is-inside-work-tree'])
    if (inside === null || inside.trim() !== 'true') return { repo: false, dirty: false }
    const [status, branch, stat] = await Promise.all([
      run(cwd, ['status', '--porcelain=v1']),
      run(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
      run(cwd, ['diff', '--stat', 'HEAD']),
    ])
    const porcelain = (status ?? '').trim()
    return {
      repo: true,
      dirty: porcelain !== '',
      status: porcelain,
      branch: (branch ?? '').trim(),
      stat: (stat ?? '').trim(),
    }
  }

  return { run, info }
}
