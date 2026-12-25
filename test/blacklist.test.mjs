import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  BLACKLIST_VERSION,
  createBlacklistStore,
  isBlacklisted,
  normalizeBlacklist,
  normalizeBlacklistPath,
} from '../utils/blacklist.js'
import { resolveConfig } from '../utils/config.js'

function tempFile() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'finish-line-blacklist-'))
  const dir = path.join(base, 'workspace')
  fs.mkdirSync(dir, { recursive: true })
  return { base, dir, file: path.join(base, 'finish-line.blacklist.json') }
}

test('黑名单路径规整：去重、去空、兼容数组与 { paths }', () => {
  const { base, dir, file } = tempFile()
  try {
    const trailing = path.join(dir, '.')
    const normalized = normalizeBlacklist([dir, trailing, '', '   ', 42])
    assert.equal(normalized.length, 1)
    assert.equal(normalized[0], normalizeBlacklistPath(dir))

    assert.deepEqual(normalizeBlacklist({ version: BLACKLIST_VERSION, paths: [dir] }), [normalizeBlacklistPath(dir)])
    assert.deepEqual(normalizeBlacklist(null), [])
    assert.equal(normalizeBlacklistPath(''), '')
    assert.equal(normalizeBlacklistPath(undefined), '')

    assert.equal(isBlacklisted(normalized, [dir]), true)
    assert.equal(isBlacklisted(normalized, [path.join(base, 'other')]), false)
    assert.equal(isBlacklisted([], [dir]), false)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('黑名单仓库：加入 / 移除 / 命中 / 原子落盘', () => {
  const { base, dir, file } = tempFile()
  try {
    const logs = []
    const store = createBlacklistStore({ file, log: (line) => logs.push(line) })
    store.load()
    assert.deepEqual(store.list(), [])
    assert.equal(store.blocked([dir]), false)

    const saved = store.set(dir, true)
    assert.deepEqual(saved, [normalizeBlacklistPath(dir)])
    assert.equal(store.blocked([dir]), true)
    assert.equal(store.blocked([path.join(base, 'other')]), false)

    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(raw.version, BLACKLIST_VERSION)
    assert.deepEqual(raw.paths, [normalizeBlacklistPath(dir)])
    assert.match(logs.at(-1), /黑名单已加入/)

    store.set(dir, false)
    assert.deepEqual(store.list(), [])
    assert.equal(store.blocked([dir]), false)
    assert.match(logs.at(-1), /黑名单已移除/)
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('黑名单仓库：外部改文件后不重启也立即生效，坏文件不崩', () => {
  const { base, dir, file } = tempFile()
  try {
    const logs = []
    const store = createBlacklistStore({ file, log: (line) => logs.push(line) })
    store.load()
    assert.equal(store.blocked([dir]), false)

    fs.writeFileSync(file, `${JSON.stringify({ version: BLACKLIST_VERSION, paths: [dir] }, null, 2)}\n`, 'utf8')
    assert.equal(store.blocked([dir]), true, '外部写入后应立刻命中')

    fs.writeFileSync(file, 'not json', 'utf8')
    assert.equal(store.blocked([dir]), true, '坏文件保留上一次有效结果，不假清空')
    assert.match(logs.at(-1), /解析黑名单失败/)

    fs.rmSync(file)
    assert.equal(store.blocked([dir]), false, '删掉文件等于空黑名单')
  } finally {
    fs.rmSync(base, { recursive: true, force: true })
  }
})

test('黑名单默认文件在 ~/.dsh，可被配置覆盖', () => {
  const cfg = resolveConfig({})
  assert.match(cfg.blacklistFile, /finish-line\.blacklist\.json$/)
  assert.equal(resolveConfig({ blacklistFile: '/tmp/blacklist.json' }).blacklistFile, '/tmp/blacklist.json')
})

test('配置页随包分发：client 入口、导出、files 与 dsh.client 均已声明', () => {
  const rootDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'))
  assert.equal(pkg.exports['./client'], './client.js')
  assert.ok(pkg.files.includes('client.js'))
  assert.equal(pkg.dsh.client.platform, 'web')
  const source = fs.readFileSync(path.join(rootDir, 'client.js'), 'utf8')
  assert.match(source, /id:\s*'dsh-finish-line'/)
  assert.match(source, /key:\s*ROW_KEY/)
  assert.match(source, /ROW_KEY\s*=\s*'dsh-finish-line#finish-line'/)
  assert.match(source, /SECTION_ID\s*=\s*'finish-line'/)
  assert.match(source, /name:\s*'settings\.section'/)
  assert.match(source, /workspaces\.list/)
  assert.match(source, /\.subscribe\(/)
  assert.match(source, /name:\s*'settings\.section'/)
  assert.match(source, /navLabel/)
})
