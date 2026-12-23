import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { loadLib } from './testing.mjs'

const { connectorState } = await loadLib('catalog.ts')
const { cardOf, entryOf, listCatalog, readEntry } = await loadLib('marketplace.ts')
const { checkEntry } = await loadLib('catalogCheck.ts')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-catalog-'))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const ENTRY = {
  name: 'Note Taker',
  category: 'Research',
  summary: 'Keeps notes.',
  job: 'Keeps notes in its folder.',
  welcome: 'hi, what should I keep notes on?',
  settings: { browser: false },
  connectors: [],
  routines: [],
}
const SKILL = '---\nname: playbooks\ndescription: Load first.\n---\n\nFor notes, read `playbooks/notes.md`.\n'

function catalog(change = () => {}) {
  const root = fs.mkdtempSync(path.join(tmp, 'root-'))
  const files = {
    'employee.json': JSON.stringify(ENTRY),
    '.claude-plugin/plugin.json': JSON.stringify({ name: 'note-taker', description: 'Notes', version: '1.0.0' }),
    'skills/playbooks/SKILL.md': SKILL,
    'skills/playbooks/playbooks/notes.md': '# Notes\n\nWrite the note.\n',
  }
  change(files)
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, 'note-taker', name)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, text)
  }
  return root
}

test('an entry is read with its defaults, id and folder', () => {
  const root = catalog()
  const entry = readEntry(root, 'note-taker')
  assert.equal(entry.id, 'note-taker')
  assert.equal(entry.dir, path.join(root, 'note-taker'))
  assert.equal(entry.hasAvatar, false)
  assert.equal(entry.listed, true)
  assert.deepEqual(entry.settings, { browser: false, model: null, router: true })
})

test('a broken entry is skipped, and a missing catalog is empty', (t) => {
  t.mock.method(console, 'error', () => {})
  assert.deepEqual(listCatalog(catalog((f) => (f['employee.json'] = '{'))), [])
  assert.deepEqual(listCatalog(path.join(tmp, 'nowhere')), [])
})

test('an employee finds its entry by template, never by a path', () => {
  const root = catalog()
  assert.equal(entryOf({ template: 'note-taker' }, root).id, 'note-taker')
  assert.equal(entryOf({ template: null }, root), null)
  assert.equal(entryOf({ template: 'gone' }, root), null)
  assert.equal(entryOf({ template: '../note-taker' }, root), null)
})

test('a card says who was hired and leaves out the folder', () => {
  const entry = readEntry(catalog(), 'note-taker')
  const card = cardOf(entry, [{ id: 'notes-1a2b', template: 'note-taker' }])
  assert.equal(card.hiredId, 'notes-1a2b')
  assert.equal('dir' in card, false)
  assert.equal(cardOf(entry, []).hiredId, null)
})

test('an account is connected, needs sign-in or is missing', () => {
  const connectors = [{ name: 'Gmail', status: 'connected' }, { name: 'Notion', status: 'needs-auth' }]
  assert.equal(connectorState(connectors, 'gmail'), 'connected')
  assert.equal(connectorState(connectors, 'Notion'), 'sign-in')
  assert.equal(connectorState(connectors, 'Slack'), 'missing')
})

test('a good entry passes every check', () => {
  assert.deepEqual(checkEntry(catalog(), 'note-taker'), [])
})

const BAD = {
  'an invalid employee.json': [(f) => (f['employee.json'] = JSON.stringify({ ...ENTRY, name: '' })), /employee\.json/],
  'an unknown field': [(f) => (f['employee.json'] = JSON.stringify({ ...ENTRY, jbo: 'x' })), /employee\.json/],
  'a missing plugin.json': [(f) => delete f['.claude-plugin/plugin.json'], /plugin\.json/],
  'a plugin name that is not the id': [(f) => (f['.claude-plugin/plugin.json'] = '{"name":"other"}'), /must be "note-taker"/],
  'a missing SKILL.md': [(f) => delete f['skills/playbooks/SKILL.md'], /SKILL\.md/],
  'a link to no playbook': [(f) => (f['skills/playbooks/SKILL.md'] = SKILL + 'See `playbooks/gone.md`.'), /gone\.md/],
  'a playbook SKILL.md never names': [(f) => (f['skills/playbooks/playbooks/lost.md'] = 'x'), /lost\.md/],
  'an unknown readsFolderOf': [(f) => (f['employee.json'] = JSON.stringify({ ...ENTRY, readsFolderOf: 'gone' })), /readsFolderOf/],
  'a hooks folder': [(f) => (f['hooks/hooks.json'] = '{}'), /hooks/],
  'hooks in plugin.json': [(f) => (f['.claude-plugin/plugin.json'] = '{"name":"note-taker","hooks":{}}'), /hooks/],
  'hooks in a skill': [(f) => (f['skills/playbooks/SKILL.md'] = SKILL.replace('---\n\n', 'hooks:\n  Stop: []\n---\n\n')), /hooks/],
  'a command that runs on load': [(f) => (f['skills/playbooks/playbooks/notes.md'] = 'Now: !`whoami`'), /runs a command/],
  'an email address': [(f) => (f['skills/playbooks/playbooks/notes.md'] = 'Ask sam@acme.io'), /email/],
  'a home folder': [(f) => (f['skills/playbooks/playbooks/notes.md'] = 'See /Users/sam/notes'), /home folder/],
}
for (const [name, [change, message]] of Object.entries(BAD)) {
  test(`the check rejects ${name}`, () => {
    assert.match(checkEntry(catalog(change), 'note-taker').join('\n'), message)
  })
}
