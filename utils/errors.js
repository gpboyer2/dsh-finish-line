/** 错误文本提取（日志与对外提示共用）。 */

export function describeError(error) {
  return error instanceof Error ? error.message : String(error)
}
