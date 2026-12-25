/**
 * 配置：默认值、钳制与校验。插件唯一的默认配置来源。
 */

import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 插件根目录（utils/ 的上一级；人格产物随仓库分发，装上就在）。 */
const PLUGIN_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** 本机 DSH 数据目录：日志、决策台账、激活状态默认都落在这里。 */
const DSH_HOME = path.join(os.homedir(), '.dsh')

export function clampNumber(value, min, max, fallback) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

export function nonEmptyString(value, fallback) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : fallback
}

/** 默认配置。 */
export const DEFAULTS = {
  enabled: true,
  /** `session`（默认，新会话，侧栏可见）或 `subagent`（省 token、满血、空对话）。 */
  executor: 'session',
  /** 只写日志、不真跑（首次安装先观察用）。 */
  dryRun: false,
  /**
   * 静默期：本项目最后一次活动之后，整整这段时间没有任何动静（继续说话、
   * 新开会话、别的会话干活都算动静）才启动收尾。默认 20 分钟，避免用户
   * 灵光一闪回来接着干时和已在跑的收尾子代理撞车。
   */
  idleMs: 20 * 60 * 1000,
  /** 本次会话至少发生过一次工具调用才算「干过活」，纯问答不触发。 */
  requireToolCall: true,
  maxChainAgeMs: 6 * 60 * 60 * 1000,
  gitTimeoutMs: 8000,
  /** 收尾两步。 */
  stages: [
    {
      id: 'refactor',
      titlePrefix: '收尾② 组件化整理',
      prompt: 'git diff 将公共函数整理到 utils 相关模块中，要求在组件化、模块化的指导思路下举一反三，以此类推；',
    },
    {
      id: 'commit',
      titlePrefix: '收尾③ 批判提交',
      prompt: '调用技能 cc-git-commit 同步并推送代码，分批，注意 diff 的过程中批判下、看看有没有隐患、bug、遗漏；',
    },
  ],
  subagent: {
    /** 进程内 spawn 后端名。 */
    provider: 'spawn',
    /**
     * 子代理模型路由。null = 不传 agentOptions，继承父会话的 provider/model/
     * reasoningEffort（父会话是满血模型时，子代理也是）。
     */
    agentOptions: null,
    /** 子代理汇报里出现这些信号，必然把人格请出来拍板（非开关，无退出条件）。 */
    decideKeywords: [
      '无法继续',
      '无法确定',
      '不确定',
      '需要确认',
      '需要决定',
      '需要拍板',
      '请你决定',
      'waiting for confirmation',
    ],
    /** 注入人格后，等它这一轮结束的上限。 */
    decideMaxWaitMs: 600000,
  },
  persona: {
    /**
     * 蒸馏人格文件，随本仓库分发（不存在 = 安装损坏，直接报错，不用内置
     * 假人格兜底）。
     */
    file: path.join(PLUGIN_DIR, 'persona', 'persona.md'),
    maxContextBytes: 24576,
    maxOutputTokens: 700,
    timeoutMs: 90000,
    retries: 1,
  },
  logFile: path.join(DSH_HOME, 'logs', 'finish-line.log'),
  /**
   * 决策台账：人格代答/拍板的完整记录（问题、全部选项、答案），JSONL 一行
   * 一条，供事后复盘。不写进仓库，属于本机运行时数据。
   */
  decisionsFile: path.join(DSH_HOME, 'finish-line.decisions.jsonl'),
  /**
   * 自动收尾的工作区激活状态。默认全部激活；这里只保存“未激活”的例外。
   * 由设置页 / 插件配置页逐项开关写入；只影响自动触发，手动 `/finish` 不受影响。
   */
  activationFile: path.join(DSH_HOME, 'finish-line.activation.json'),
}

/** 校验并合并默认配置（导出便于单测）。 */
export function resolveConfig(config = {}) {
  const merged = { ...DEFAULTS, ...(config && typeof config === 'object' ? config : {}) }
  const persona = { ...DEFAULTS.persona, ...(merged.persona && typeof merged.persona === 'object' ? merged.persona : {}) }
  const subagent = { ...DEFAULTS.subagent, ...(merged.subagent && typeof merged.subagent === 'object' ? merged.subagent : {}) }
  const stages = Array.isArray(merged.stages) && merged.stages.length > 0 ? merged.stages : DEFAULTS.stages
  return {
    enabled: merged.enabled !== false,
    executor: merged.executor === 'subagent' ? 'subagent' : 'session',
    dryRun: merged.dryRun === true,
    idleMs: Math.round(clampNumber(merged.idleMs, 30000, 2 * 60 * 60 * 1000, DEFAULTS.idleMs)),
    requireToolCall: merged.requireToolCall !== false,
    maxChainAgeMs: Math.round(clampNumber(merged.maxChainAgeMs, 60000, 7 * 24 * 3600 * 1000, DEFAULTS.maxChainAgeMs)),
    gitTimeoutMs: Math.round(clampNumber(merged.gitTimeoutMs, 1000, 60000, DEFAULTS.gitTimeoutMs)),
    stages: stages
      .filter((stage) => stage && typeof stage === 'object' && typeof stage.prompt === 'string' && stage.prompt.trim() !== '')
      .map((stage, index) => ({
        id: nonEmptyString(stage.id, `stage-${index + 1}`),
        titlePrefix: nonEmptyString(stage.titlePrefix, `收尾${index + 2}`),
        prompt: stage.prompt.trim(),
      })),
    subagent: {
      provider: nonEmptyString(subagent.provider, 'spawn'),
      agentOptions: subagent.agentOptions !== null && typeof subagent.agentOptions === 'object' ? subagent.agentOptions : null,
      decideKeywords: Array.isArray(subagent.decideKeywords) && subagent.decideKeywords.length > 0
        ? subagent.decideKeywords.map(String)
        : DEFAULTS.subagent.decideKeywords,
      decideMaxWaitMs: Math.round(clampNumber(subagent.decideMaxWaitMs, 60000, 3600000, DEFAULTS.subagent.decideMaxWaitMs)),
    },
    persona: {
      file: nonEmptyString(persona.file, DEFAULTS.persona.file),
      maxContextBytes: Math.round(clampNumber(persona.maxContextBytes, 4096, 262144, DEFAULTS.persona.maxContextBytes)),
      maxOutputTokens: Math.round(clampNumber(persona.maxOutputTokens, 128, 4096, DEFAULTS.persona.maxOutputTokens)),
      timeoutMs: Math.round(clampNumber(persona.timeoutMs, 10000, 600000, DEFAULTS.persona.timeoutMs)),
      retries: Math.round(clampNumber(persona.retries, 0, 3, DEFAULTS.persona.retries)),
    },
    logFile: nonEmptyString(merged.logFile, DEFAULTS.logFile),
    decisionsFile: nonEmptyString(merged.decisionsFile, DEFAULTS.decisionsFile),
    activationFile: nonEmptyString(merged.activationFile, DEFAULTS.activationFile),
  }
}
