import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import * as plugin from '../index.js'
import { resolveConfig as resolveConfigInUtils } from '../utils/config.js'
import { countStatusEntries } from '../utils/git.js'
import { formatDecisionMessage, answerDisplay, questionsForModel } from '../utils/questions.js'
import { allIdle, isAgentIdle, isInboxEmpty, sameRepo as sameRepoInUtils } from '../utils/session.js'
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
