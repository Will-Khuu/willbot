import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'

const originalCwd = process.cwd()
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-learning-'))
const sourceDir = new URL('.', import.meta.url).href
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const local = context.parentURL?.startsWith(sourceDir) && specifier.startsWith('./') && !path.extname(specifier)
    return nextResolve(local ? `${specifier}.ts` : specifier, context)
  },
})
process.chdir(tmp)
const store = await import('./store.ts')
const learning = await import('./learning.ts')
const { closeRunStore } = await import('./runStore.ts')
process.chdir(originalCwd)
after(() => hooks.deregister())
after(() => {
  // Windows can't delete a folder while the database in it is open.
  closeRunStore()
  fs.rmSync(tmp, { recursive: true, force: true })
})

function steveWithPlaybooks() {
  const bot = store.createBot('Steve', 'Tracks applications.')
  const folder = fs.mkdtempSync(path.join(tmp, 'steve-'))
  store.updateBot(bot.id, { folder })
  fs.mkdirSync(path.join(folder, '.claude/skills/playbooks/playbooks'), { recursive: true })
  fs.writeFileSync(path.join(folder, '.claude/skills/playbooks/playbooks/recruiter-message.md'), '# Recruiter message\n')
  return store.getBot(bot.id)
}

const logCorrection = (bot) => learning.learningTools(bot).find((t) => t.name === 'log_correction').handler
const input = {
  request: 'Email the PayPal recruiter about the DS role',
  did: 'Asked for "any openings"',
  wanted: 'Ask where the specific role stands',
  suggested_fix: null,
}

test('a correction with a real playbook is logged and becomes a saved test', async () => {
  const bot = steveWithPlaybooks()
  const result = await logCorrection(bot)({ ...input, playbook: 'recruiter-message.md' })
  assert.match(result.content[0].text, /saved as a test for recruiter-message\.md/)
  const [saved] = store.readEvals(bot.id).tests
  assert.deepEqual(
    { input: saved.input, expectPlaybook: saved.expectPlaybook, lookFor: saved.lookFor },
    { input: input.request, expectPlaybook: 'recruiter-message.md', lookFor: input.wanted },
  )
  const log = fs.readFileSync(path.join(bot.folder, 'corrections.md'), 'utf8')
  assert.match(log, /^# Corrections/)
  assert.match(log, /\*\*What the user wanted:\*\* Ask where the specific role stands/)
  assert.match(log, /\*\*Saved as a test:\*\* yes/)
})

test('a correction naming an unknown playbook is logged but saves no test', async () => {
  const bot = steveWithPlaybooks()
  const result = await logCorrection(bot)({ ...input, playbook: 'made-up.md' })
  assert.match(result.content[0].text, /made-up\.md is not one of your playbooks/)
  assert.equal(store.readEvals(bot.id).tests.length, 0)
  assert.match(fs.readFileSync(path.join(bot.folder, 'corrections.md'), 'utf8'), /none fits/)
})

test('a second correction appends without repeating the header', async () => {
  const bot = steveWithPlaybooks()
  await logCorrection(bot)({ ...input, playbook: null })
  await logCorrection(bot)({ ...input, playbook: null, suggested_fix: 'before: x\nafter: y' })
  const log = fs.readFileSync(path.join(bot.folder, 'corrections.md'), 'utf8')
  assert.equal(log.match(/^# Corrections/gm).length, 1)
  assert.equal(log.match(/^## /gm).length, 2)
  assert.match(log, / {2}before: x\n {2}after: y/)
})

test('the run report gives the pass count, the trend and each failure', () => {
  const result = (pass, input) => ({
    testId: input, kind: 'routing', input, expectPlaybook: 'a.md', opened: pass ? ['a.md'] : ['b.md'], routed: pass,
    grade: { pass, reason: 'ok' }, pass, reply: '', costUsd: 0.1, error: null,
  })
  const run = { id: '2', startedAt: '', finishedAt: '', model: null, playbooksVersion: 'abc1234', total: 2, results: [result(true, 'one'), result(false, 'two')] }
  const previous = { ...run, id: '1', results: [result(false, 'one'), result(false, 'two')] }
  const report = learning.runReport(run, previous)
  assert.match(report, /^Passed 1\/2 routing \(previous run: 0\/2 routing\) · playbooks abc1234 · \$0\.20/)
  assert.match(report, /- FAIL "two" → expected a\.md, opened b\.md\. Opened b\.md; expected a\.md\./)
})
