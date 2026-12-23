import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { KIT_DIR, MARKETPLACE_DIR } = await loadLib('marketplace.ts')
const { checkPlugin } = await loadLib('catalogCheck.ts')
const { playbookReminder, readRule, sessionPlugins } = await loadLib('pluginOptions.ts')

test('the read rule is an absolute path in the form Claude Code uses', () => {
  assert.equal(readRule('/opt/app/kit', 'darwin'), 'Read(//opt/app/kit/**)')
  assert.equal(readRule('C:\\app\\kit', 'win32'), 'Read(//c/app/kit/**)')
})

test('a custom employee gets only the kit', () => {
  const { plugins, allowedTools } = sessionPlugins({ template: null })
  assert.deepEqual(plugins.map((p) => p.path), [KIT_DIR])
  assert.deepEqual(allowedTools, [readRule(KIT_DIR)])
})

test('a marketplace employee also gets its own plugin and nobody else\'s', () => {
  const { plugins, allowedTools } = sessionPlugins({ template: 'job-scout' })
  assert.equal(plugins.length, 2)
  assert.ok(plugins[1].path.startsWith(MARKETPLACE_DIR) && plugins[1].path.endsWith('job-scout'))
  assert.equal(allowedTools.length, 2)
})

test('an employee whose entry is gone still gets the kit', () => {
  assert.equal(sessionPlugins({ template: 'long-gone' }).plugins.length, 1)
})

test('a marketplace employee is reminded of its own playbooks with every message', async () => {
  const [{ hooks }] = playbookReminder({ template: 'job-scout' }).UserPromptSubmit
  const { hookSpecificOutput } = await hooks[0]({}, undefined, { signal: new AbortController().signal })
  assert.equal(hookSpecificOutput.hookEventName, 'UserPromptSubmit')
  assert.match(hookSpecificOutput.additionalContext, /job-scout:playbooks/)
})

test('employees without a marketplace plugin get no reminder', () => {
  assert.deepEqual(playbookReminder({ template: null }), {})
  assert.deepEqual(playbookReminder({ template: 'long-gone' }), {})
})

test('the kit passes the plugin checks', () => {
  assert.deepEqual(checkPlugin(KIT_DIR, 'employee-kit'), [])
})
