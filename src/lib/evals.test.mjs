import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-evals-'))
const sourceDir = new URL('.', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
const store = await import('./store.ts')
const evals = await import('./evals.ts')
process.chdir(originalCwd)
hooks.deregister()
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const at = new Date('2026-12-21T15:10:00Z')
const evalsFile = (botId) => path.join(tmp, 'data', 'evals', `${botId}.json`)
const skill = '/Users/me/bots/steve/.claude/skills/playbooks'

test('opened playbooks are the playbook files it Read, deduped, in order', () => {
  const uses = [
    { name: 'Skill', input: { skill: 'playbooks' } },
    { name: 'Read', input: { file_path: `${skill}/SKILL.md` } },
    { name: 'Read', input: { file_path: `${skill}/playbooks/tracker-lookup.md` } },
    { name: 'Grep', input: { pattern: 'x', path: `${skill}/playbooks/hand-off.md` } },
    { name: 'Read', input: { file_path: `${skill}/playbooks/hand-off.md` } },
    { name: 'Read', input: { file_path: `${skill}/playbooks/tracker-lookup.md` } },
    { name: 'Read', input: null },
  ]
  assert.deepEqual(evals.openedPlaybooks(uses), ['tracker-lookup.md', 'hand-off.md'])
})

test('a test with an expected playbook is routed when it opened that playbook', () => {
  assert.equal(evals.isRouted('hand-off.md', ['tracker-lookup.md', 'hand-off.md']), true)
  assert.equal(evals.isRouted('hand-off.md', ['tracker-lookup.md']), false)
  assert.equal(evals.isRouted('hand-off.md', []), false)
})

test('a test that should answer directly is routed only when no playbook was opened', () => {
  assert.equal(evals.isRouted(null, []), true)
  assert.equal(evals.isRouted(null, ['hand-off.md']), false)
})

test('the grade schema sets no length cap, and a long reason is cut after parsing', () => {
  assert.equal(evals.GRADE_SCHEMA.properties.reason.maxLength, undefined)
  const grade = evals.parseGrade({ pass: true, reason: 'x'.repeat(300) })
  assert.equal(grade.pass, true)
  assert.equal(grade.reason.length, 200)
  assert.equal(evals.parseGrade({ pass: 'yes', reason: 'ok' }), null)
})

test('a run counts its passes and history keeps the newest 50 runs', () => {
  let file = evals.addTest(evals.EMPTY_EVAL_FILE, { input: 'a', expectPlaybook: null, lookFor: 'b' }, 't1', at)
  for (let i = 0; i < 55; i++) file = evals.startRun(file, { id: `r${i}`, startedAt: at.toISOString(), model: null, playbooksVersion: null })
  assert.equal(file.runs.length, evals.MAX_EVAL_RUNS)
  assert.equal(file.runs[0].id, 'r54')
  assert.equal(file.runs.at(-1).id, 'r5')
  const result = { testId: 't1', input: 'a', expectPlaybook: null, opened: [], routed: true, grade: { pass: true, reason: 'ok' }, pass: true, reply: 'r', costUsd: 0.02, error: null }
  file = evals.finishRun(evals.addResult(file, 'r54', result), 'r54', at)
  assert.deepEqual(evals.summary(file.runs[0]), { passed: 1, total: 1 })
  assert.equal(file.runs[0].finishedAt, at.toISOString())
  assert.equal(file.runs[1].results.length, 0)
})

test('tests are saved per employee and can be removed', () => {
  const input = { input: 'Where is the Acme application?', expectPlaybook: 'tracker-lookup.md', lookFor: 'looks it up' }
  store.updateEvals('research', (f) => evals.addTest(f, input, 't1', at))
  store.updateEvals('research', (f) => evals.addTest(f, { ...input, expectPlaybook: null }, 't2', at))
  assert.deepEqual(store.readEvals('research').tests.map((t) => [t.id, t.expectPlaybook]), [['t1', 'tracker-lookup.md'], ['t2', null]])
  store.updateEvals('research', (f) => evals.removeTest(f, 't1'))
  assert.deepEqual(store.readEvals('research').tests.map((t) => t.id), ['t2'])
  assert.deepEqual(store.readEvals('builder'), { tests: [], runs: [] })
})

test('deleting an employee removes its tests', () => {
  const bot = store.createBot('Steve', 'Tracks applications.')
  store.updateEvals(bot.id, (f) => evals.addTest(f, { input: 'a', expectPlaybook: null, lookFor: 'b' }, 't1', at))
  assert.ok(fs.existsSync(evalsFile(bot.id)))
  store.deleteBot(bot.id)
  assert.equal(fs.existsSync(evalsFile(bot.id)), false)
})

test('an unreadable tests file shows no tests but is never overwritten', () => {
  const file = evalsFile('builder')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '{ not json')
  assert.deepEqual(store.readEvals('builder'), { tests: [], runs: [] })
  assert.throws(() => store.updateEvals('builder', (f) => evals.addTest(f, { input: 'a', expectPlaybook: null, lookFor: 'b' }, 't1', at)))
  assert.equal(fs.readFileSync(file, 'utf8'), '{ not json')
})

test('a playbook opened on Windows counts', () => {
  const file_path = 'C:\\Users\\sam\\will-bot-data\\bots\\steve\\.claude\\skills\\playbooks\\playbooks\\hand-off.md'
  assert.deepEqual(evals.openedPlaybooks([{ name: 'Read', input: { file_path } }]), ['hand-off.md'])
})

test('a playbook opened from a marketplace plugin counts', () => {
  const file_path = '/opt/will-bot/marketplace/job-scout/skills/playbooks/playbooks/find-postings.md'
  assert.deepEqual(evals.openedPlaybooks([{ name: 'Read', input: { file_path } }]), ['find-postings.md'])
})
