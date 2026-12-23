import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  aliasOf,
  classificationSchema,
  classifierPrompt,
  decideRoute,
  isNewTask,
  loadRoleTables,
  parseClassification,
  parseModelsJson,
  parseRoleTable,
  resolveModel,
  resolvePlaybook,
} from './router.ts'

const TABLE_MD = `# pstack model configuration

Per-role model overrides for pstack skills. Delete a line to fall back to the skill default.

feature, refactoring: claude-opus-5
bug-fix: claude-fable-5-1
how explorer: claude-sonnet-5
judgment and prose: inherit-parent
how critics: claude-opus-5, claude-fable-5-1, claude-sonnet-5
`

const MODELS_JSON = JSON.stringify({
  singleRoleDefault: 'claude-opus-5',
  roles: [
    { role: 'feature, refactoring', models: ['claude-opus-5'] },
    { role: 'perf-issue', models: ['claude-fable-5'] },
    { role: 'judgment and prose', models: ['claude-sonnet-5'] },
  ],
})

test('parses role lines and skips prose', () => {
  const table = parseRoleTable(TABLE_MD)
  assert.deepEqual(table.get('feature, refactoring'), ['claude-opus-5'])
  assert.deepEqual(table.get('how critics'), ['claude-opus-5', 'claude-fable-5-1', 'claude-sonnet-5'])
  assert.equal(table.size, 5)
})

test('maps the first slug to an alias, fable to opus', () => {
  assert.equal(aliasOf('claude-opus-5'), 'opus')
  assert.equal(aliasOf('claude-fable-5-1'), 'opus')
  assert.equal(aliasOf('claude-sonnet-5'), 'sonnet')
  assert.equal(aliasOf('claude-haiku-4-5'), 'haiku')
  assert.equal(aliasOf('inherit-parent'), null)
})

test('resolves each kind through its role line', () => {
  const user = parseRoleTable(TABLE_MD)
  assert.deepEqual(resolveModel('feature', user, null), { model: 'opus', slug: 'claude-opus-5' })
  assert.deepEqual(resolveModel('refactoring', user, null), { model: 'opus', slug: 'claude-opus-5' })
  assert.deepEqual(resolveModel('bug-fix', user, null), { model: 'opus', slug: 'claude-fable-5-1' })
  assert.deepEqual(resolveModel('investigation', user, null), { model: 'sonnet', slug: 'claude-sonnet-5' })
  assert.deepEqual(resolveModel('trivial', user, null), { model: 'haiku', slug: null })
})

test('a missing line or unusable value falls back to models.json, then opus', () => {
  const user = parseRoleTable(TABLE_MD)
  const defaults = parseModelsJson(MODELS_JSON)
  assert.deepEqual(resolveModel('perf-issue', user, defaults), { model: 'opus', slug: 'claude-fable-5' })
  assert.deepEqual(resolveModel('judgment', user, defaults), { model: 'sonnet', slug: 'claude-sonnet-5' })
  assert.deepEqual(resolveModel('investigation', null, defaults), { model: 'opus', slug: null })
  assert.deepEqual(resolveModel('bug-fix', null, null), { model: 'opus', slug: null })
  assert.equal(parseModelsJson('not json').size, 0)
})

test('reads the user table and the enabled pstack models.json', () => {
  const files = new Map([
    ['/c/plugins/installed_plugins.json', JSON.stringify({ plugins: { 'pstack@old': [{ installPath: '/old' }], 'pstack@x': [{ installPath: '/p/9.9.9' }] } })],
    ['/c/settings.json', JSON.stringify({ enabledPlugins: { 'pstack@x': true } })],
    ['/p/9.9.9/models.json', MODELS_JSON],
  ])
  const read = (f) => files.get(f) ?? null
  let tables = loadRoleTables(read, '/c')
  assert.equal(tables.user, null)
  assert.equal(resolveModel('judgment', tables.user, tables.defaults).model, 'sonnet')
  files.set('/c/pstack-models.md', TABLE_MD)
  tables = loadRoleTables(read, '/c')
  assert.equal(resolveModel('investigation', tables.user, tables.defaults).model, 'sonnet')
  assert.deepEqual(loadRoleTables(() => null, '/c'), { user: null, defaults: null })
})

const route = (kind, model, slug = null) => ({ by: 'router', classification: { playbook: null, newTask: false, kind, reason: 'why' }, resolved: { model, slug } })

test('upgrades any time', () => {
  const r = decideRoute('haiku', route('feature', 'opus'), false)
  assert.deepEqual(r, { taskKind: 'feature', playbook: null, model: 'opus', reason: 'why', changed: true })
})

test('does not downgrade mid-task', () => {
  const r = decideRoute('opus', route('trivial', 'haiku'), false)
  assert.deepEqual(r, { taskKind: 'trivial', playbook: null, model: 'opus', reason: 'mid-task, no downgrade', changed: false })
})

test('downgrades when a new task starts', () => {
  const now = Date.parse('2026-11-18T12:00:00Z')
  assert.ok(isNewTask(null, now))
  assert.ok(isNewTask('2026-11-18T11:29:00Z', now))
  assert.ok(!isNewTask('2026-11-18T11:45:00Z', now))
  const r = decideRoute('opus', route('trivial', 'haiku'), isNewTask('2026-11-18T11:00:00Z', now))
  assert.equal(r.model, 'haiku')
  assert.ok(r.changed)
})

test('a manual pick always wins, even downward mid-task', () => {
  const r = decideRoute('opus', { by: 'pick', model: 'haiku' }, false)
  assert.deepEqual(r, { taskKind: null, playbook: null, model: 'haiku', reason: 'You picked this model', changed: true })
})

test('fable in the table runs on opus and says why', () => {
  const r = decideRoute(null, route('bug-fix', 'opus', 'claude-fable-5-1'), true)
  assert.equal(r.model, 'opus')
  assert.match(r.reason, /bug-fix → Fable in your table, using Opus \(Fable needs credits\)/)
})

test('an unavailable router keeps the current model', () => {
  assert.deepEqual(decideRoute('sonnet', { by: 'unavailable' }, true), {
    taskKind: null,
    playbook: null,
    model: 'sonnet',
    reason: 'Router unavailable, kept Sonnet',
    changed: false,
  })
  assert.equal(decideRoute(null, { by: 'unavailable' }, true).model, 'opus')
})

test('parses classifier output and rejects bad output', () => {
  assert.deepEqual(parseClassification({ newTask: true, kind: 'feature', reason: 'add a settings page' }), {
    playbook: null,
    newTask: true,
    kind: 'feature',
    reason: 'add a settings page',
  })
  assert.equal(parseClassification({ newTask: false, kind: 'feature', reason: 'x'.repeat(200) }).reason.length, 80)
  assert.equal(parseClassification({ newTask: false, kind: 'epic', reason: 'x' }), null)
  assert.equal(parseClassification({ newTask: false, reason: 'x' }), null)
  assert.equal(parseClassification(undefined), null)
  assert.equal(parseClassification('feature'), null)
})

test('the classifier schema accepts a reason of any length', () => {
  assert.equal(classificationSchema([]).properties.reason.maxLength, undefined)
})

test('the classifier reads only the start of a long message', () => {
  const long = 'Fix the login bug. ' + 'x'.repeat(100_000)
  const prompt = classifierPrompt('', long)
  assert.ok(prompt.includes('Fix the login bug.'))
  assert.ok(prompt.length < 6000)
  assert.ok(classifierPrompt('', 'short message').endsWith('short message'))
})

const playbook = (role) => ({ file: 'report.md', when: 'A report', role })

test('an everyday request runs on sonnet whatever the table says', () => {
  assert.deepEqual(resolveModel('everyday', parseRoleTable(TABLE_MD), null), { model: 'sonnet', slug: null })
})

test('a playbook runs on the row it names, and on sonnet without a usable one', () => {
  const user = parseRoleTable(TABLE_MD)
  assert.equal(resolvePlaybook(playbook('feature, refactoring'), user, null).model, 'opus')
  assert.equal(resolvePlaybook(playbook('perf-issue'), user, parseModelsJson(MODELS_JSON)).model, 'opus')
  assert.equal(resolvePlaybook(playbook(null), user, null).model, 'sonnet')
  assert.equal(resolvePlaybook(playbook('no such row'), user, null).model, 'sonnet')
})

test('the classifier picks among the playbooks it is given', () => {
  assert.deepEqual(classificationSchema([playbook(null)]).properties.playbook.enum, ['report.md', 'none'])
  assert.equal(classificationSchema([]).properties.playbook, undefined)
  assert.ok(classifierPrompt('', 'hi', [playbook(null)]).includes('- report.md: A report'))
  const answer = { newTask: false, kind: 'everyday', reason: 'x' }
  assert.equal(parseClassification({ ...answer, playbook: 'report.md' }).playbook, 'report.md')
  assert.equal(parseClassification({ ...answer, playbook: 'none' }).playbook, null)
})

test('reads values that name a reasoning effort', () => {
  assert.deepEqual(parseRoleTable('bug-fix: sonnet @xhigh\nhow critics: opus@max, `haiku`').get('bug-fix'), ['sonnet'])
  assert.deepEqual(parseRoleTable('how critics: opus@max, `haiku`').get('how critics'), ['opus', 'haiku'])
})

test('reads a models.json whose roles name tiers', () => {
  const defaults = parseModelsJson(JSON.stringify({
    tiers: { worker: 'sonnet', panel: ['opus', 'haiku'] },
    roles: [{ role: 'feature, refactoring', models: 'worker' }, { role: 'arena runners', models: 'panel' }, { role: 'bug-fix', models: 'opus @high' }],
  }))
  assert.equal(resolveModel('feature', null, defaults).model, 'sonnet')
  assert.deepEqual(defaults.get('arena runners'), ['opus', 'haiku'])
  assert.equal(resolveModel('bug-fix', null, defaults).model, 'opus')
})
