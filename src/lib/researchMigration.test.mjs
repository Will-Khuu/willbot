import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { loadLib } from './testing.mjs'

const { SHIPPED_RESEARCH_JOBS } = await loadLib('researchMigration.ts')
const repo = path.resolve(import.meta.dirname, '../..')
const entry = JSON.parse(fs.readFileSync(path.join(repo, 'marketplace/research/employee.json'), 'utf8'))
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-research-')))
const data = (...parts) => path.join(tmp, 'data', ...parts)
after(() => fs.rmSync(tmp, { recursive: true, force: true }))
beforeEach(() => fs.rmSync(data(), { recursive: true, force: true }))
fs.cpSync(path.join(repo, 'marketplace/research'), path.join(tmp, 'marketplace/research'), { recursive: true })

const testing = new URL('./testing.mjs', import.meta.url).href
// Each call is a server start: a new process, so nothing is remembered.
const start = () => execFileSync(process.execPath, ['--input-type=module', '-e', `
  const { loadLib } = await import(${JSON.stringify(testing)})
  const { startResearch } = await loadLib('researchMigration.ts')
  startResearch()
`], { cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

const read = (file) => JSON.parse(fs.readFileSync(data(file), 'utf8'))
const bot = () => read('bots.json').find((b) => b.id === 'research')
const chat = () => (fs.existsSync(data('chats/research.json')) ? read('chats/research.json').items : [])

function oldInstall(over = {}) {
  fs.mkdirSync(data(), { recursive: true })
  fs.writeFileSync(data('bots.json'), JSON.stringify([
    { id: 'research', name: 'Research Bot', job: SHIPPED_RESEARCH_JOBS[1], paused: false, builtin: null, createdAt: '2026-12-01T00:00:00.000Z', ...over },
  ]))
}

test('a new install starts with the playbooks and a welcome', () => {
  start()
  assert.deepEqual([bot().template, bot().job], ['research', entry.job])
  assert.deepEqual(chat().map((i) => i.text), [entry.welcome])
})

test('an install from before gets them once, with the new job', () => {
  for (const job of SHIPPED_RESEARCH_JOBS) {
    fs.rmSync(data(), { recursive: true, force: true })
    oldInstall({ job })
    start()
    assert.deepEqual([bot().template, bot().job], ['research', entry.job])
  }
  start()
  assert.equal(chat().length, 1)
})

test('an edited job is kept word for word', () => {
  oldInstall({ job: 'Only looks into pumps.' })
  start()
  assert.deepEqual([bot().template, bot().job], ['research', 'Only looks into pumps.'])
})

test('a Research Bot with playbooks of its own is left alone', () => {
  const folder = path.join(data(), 'workspaces/research')
  fs.mkdirSync(path.join(folder, '.claude/skills/playbooks'), { recursive: true })
  fs.writeFileSync(path.join(folder, '.claude/skills/playbooks/SKILL.md'), '---\nname: playbooks\n---\n')
  oldInstall({ folder })
  const before = bot()
  start()
  assert.deepEqual([bot().template ?? null, bot().job], [null, before.job])
  assert.deepEqual(chat(), [])
})
