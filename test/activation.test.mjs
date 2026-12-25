import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  ACTIVATION_VERSION,
  createActivationStore,
  isWorkspaceActive,
  normalizeInactivePaths,
} from '../utils/activation.js'
import { resolveConfig } from '../utils/config.js'
import { canonicalPath } from '../utils/file.js'

function tempWorkspace() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-activation-'))
  const dir = path.join(base, 'workspace')
  fs.mkdirSync(dir, { recursive: true })
  return { base, dir, file: path.join(base, 'finish-line.activation.json') }
}

test('工作区激活：路径规整，未激活记录去重，默认激活', () => {
  const { base, dir } = tempWorkspace()
  try {
    const trailing = path.join(dir, '.')
    const normalized = normalizeInactivePaths([dir, trailing, '', '   ', 42])
    assert.equal(normalized.length, 1)
    assert.equal(normalized[0], canonicalPath(dir))

    assert.deepEqual(normalizeInactivePaths({ version: ACTIVATION_VERSION, inactive: [dir] }), [canonicalPath(dir)])
    assert.deepEqual(normalizeInactivePaths(null), [])
    assert.equal(canonicalPath(''), '')
    assert.equal(canonicalPath(undefined), '')

    assert.equal(isWorkspaceActive([], [dir]), true, '没有停用记录时默认激活')
    assert.equal(isWorkspaceActive(normalized, [dir]), false)
    assert.equal(isWorkspaceActive(normalized, [path.join(base, 'other')]), true)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('激活状态仓库：默认全部激活，关闭 / 恢复开关，原子落盘', () => {
  const { base, dir, file } = tempWorkspace()
  try {
    const logs = []
    const store = createActivationStore({ file, log: (line) => logs.push(line) })
    store.load()
    assert.deepEqual(store.listInactive(), [])
    assert.equal(store.isActive([dir]), true)

    const saved = store.setActive(dir, false)
    assert.deepEqual(saved, [canonicalPath(dir)])
    assert.equal(store.isActive([dir]), false)
    assert.equal(store.isActive([path.join(base, 'other')]), true)

    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(raw.version, ACTIVATION_VERSION)
    assert.deepEqual(raw.inactive, [canonicalPath(dir)])
    assert.match(logs.at(-1), /自动收尾已停用/)

    store.setActive(dir, true)
    assert.deepEqual(store.listInactive(), [])
    assert.equal(store.isActive([dir]), true)
    assert.match(logs.at(-1), /自动收尾已激活/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('激活状态仓库：外部改文件后不重启也立即生效，坏文件不崩', () => {
  const { base, dir, file } = tempWorkspace()
  try {
    const logs = []
    const store = createActivationStore({ file, log: (line) => logs.push(line) })
    store.load()
    assert.equal(store.isActive([dir]), true)

    fs.writeFileSync(file, `${JSON.stringify({ version: ACTIVATION_VERSION, inactive: [dir] }, null, 2)}\n`, 'utf8')
    assert.equal(store.isActive([dir]), false, '外部写入后应立刻生效')

    fs.writeFileSync(file, 'not json', 'utf8')
    assert.equal(store.isActive([dir]), false, '坏文件保留上一次有效结果，不假激活')
    assert.match(logs.at(-1), /解析激活状态失败/)

    fs.rmSync(file)
    assert.equal(store.isActive([dir]), true, '删掉文件等于默认全部激活')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('激活状态默认文件在 ~/.dsh，可被配置覆盖', () => {
  const cfg = resolveConfig({})
  assert.match(cfg.activationFile, /finish-line\.activation\.json$/)
  assert.equal(resolveConfig({ activationFile: '/tmp/activation.json' }).activationFile, '/tmp/activation.json')
  assert.ok(!('blacklistFile' in cfg))
})

test('配置页随包分发且不出现黑名单概念', () => {
  const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./client'], './client.js')
  assert.ok(pkg.files.includes('client.js'))
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.meta.title, '工作区会话自动收尾')
  const zhMeta = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale', 'zh.json'), 'utf8')).meta
  const enMeta = JSON.parse(fs.readFileSync(path.join(rootDir, 'locale', 'en.json'), 'utf8')).meta
  assert.equal(zhMeta.title, '工作区会话自动收尾')
  assert.equal(enMeta.title, 'Workspace session auto-finish')
  assert.doesNotMatch(JSON.stringify(pkg.meta), /收尾流水线|收尾黑名单|黑名单|blacklist/i)
  assert.doesNotMatch(JSON.stringify(zhMeta), /收尾流水线|收尾黑名单|黑名单|blacklist/i)
  assert.doesNotMatch(JSON.stringify(enMeta), /Finish Line|Auto-finish blacklist|blacklist/i)
  const source = fs.readFileSync(path.join(rootDir, 'client.js'), 'utf8')
  assert.match(source, /id:\s*'dsh-finish-line'/)
  assert.match(source, /key:\s*ROW_KEY/)
  assert.match(source, /ROW_KEY\s*=\s*'dsh-finish-line#finish-line'/)
  assert.match(source, /SECTION_ID\s*=\s*'finish-line'/)
  assert.match(source, /name:\s*'settings\.section'/)
  assert.match(source, /workspaces\.list/)
  assert.match(source, /\.subscribe\(/)
  assert.match(source, /pageTitle/)
  assert.match(source, /label:\s*\(\)\s*=>\s*ctx\.locale\.bind\(NS\)\('pageTitle'\)/)
  assert.match(source, /data\.inactive/)
  assert.match(source, /name:\s*'shell\.overlay'/)
  assert.match(source, /toastActivated/)
  assert.match(source, /toastDeactivated/)
  assert.match(source, /toast\.show\(/)
  assert.doesNotMatch(source, /黑名单|blacklist/i)
})
