import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { after, before, test } from 'node:test'

// Two made-up clients on one computer, each with its own will-bot process. Each
// has a random marker in every record it makes, so one that turns up at the other
// client can only have come from there.

const run = promisify(execFile)
const repo = process.cwd()
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-clients-')))
const env = { ...process.env }
for (const name of Object.keys(env)) if (/^(WILLBOT_|CLAUDE|ANTHROPIC_|NODE_TEST_CONTEXT)/.test(name)) delete env[name]

const make = (folder, ...args) => run(process.execPath, [path.join(repo, 'scripts', 'client-workspace.mjs'), ...args], { env: { ...env, WILLBOT_DATA: path.join(root, folder) } })
async function willbot(folder, mode, settings, over = {}) {
  const { stdout } = await run(process.execPath, [path.join(repo, 'src', 'lib', 'clientWorkspaceChild.mjs'), mode, JSON.stringify({ root, ...settings })],
    { env: { ...env, WILLBOT_DATA: path.join(root, folder), ...over }, maxBuffer: 64 * 1024 * 1024, timeout: 30_000 })
  return JSON.parse(stdout.trimEnd().split('\n').at(-1))
}
const newMarker = () => `MARK${randomBytes(8).toString('hex')}`
const recordOf = (folder) => JSON.parse(fs.readFileSync(path.join(root, folder, 'client-workspace.json'), 'utf8'))
const kinds = (seen, marker) => [...new Set(seen.filter(([, value]) => JSON.stringify(value).includes(marker)).map(([what]) => what))].sort()

const north = { marker: newMarker() }
const south = { marker: newMarker() }

before(async () => {
  for (const dir of ['marketplace', 'employee-kit', 'report-pages']) fs.symlinkSync(path.join(repo, dir), path.join(root, dir))
  await make('north', 'North Mill', 'north-live')
  await make('south', 'South Quarry', 'south-live')
  // One shell starts both, with one Claude Code folder set for everything.
  const shared = { CLAUDE_CONFIG_DIR: path.join(root, 'shared-claude') }
  Object.assign(north, await willbot('north', 'work', { marker: north.marker }, shared))
  Object.assign(south, await willbot('south', 'work', { marker: south.marker }, shared))
})
after(() => fs.rmSync(root, { recursive: true, force: true }))

test('two clients with the same employees never see each other, also when the sorter times out', () => {
  for (const [mine, theirs, folder] of [[north, south, 'north'], [south, north, 'south']]) {
    assert.equal(mine.found.status, 'succeeded')
    assert.deepEqual(mine.found.results, [['routing', true], ['task', true]])
    // Its own marker went everywhere, so looking there for the other one means something.
    assert.deepEqual(kinds(mine.seen, mine.marker), ['chat', 'chat options', 'dashboard', 'draft', 'evals', 'grade', 'history', 'plan', 'review', 'sort', 'tool list_items', 'tool search_history'])
    assert.deepEqual(kinds(mine.seen, theirs.marker), [])
    assert.deepEqual(kinds(mine.seen, theirs.found.bots.writer), [])
    // Claude Code keeps this client's sign-in and conversations apart too.
    assert.equal(mine.found.config, path.join(root, folder, 'claude'))
    for (const [what, value] of mine.seen) if (value?.options?.env) assert.equal(value.options.env.CLAUDE_CONFIG_DIR, mine.found.config, what)
  }
})

test('a sorter that timed out leaves out none of the client\'s own notes', () => {
  const draft = north.seen.find(([what]) => what === 'draft')[1].options.systemPrompt.append
  for (const text of ['Writer memory', 'About me', 'How we work']) assert.ok(draft.includes(`${text} ${north.marker}`), text)
  const review = north.seen.find(([what]) => what === 'review')[1].options.systemPrompt.append
  assert.ok(review.includes(`Reviewer memory ${north.marker}`))
})

test('records of another client are refused before any model call, wherever they are put', async () => {
  await make('mixed', 'East Harbor', 'east-live')
  const marker = newMarker()
  const seeded = { ...north.found, marker: north.marker, workspace: recordOf('north').id }
  const { seen, found } = await willbot('mixed', 'mixed', { marker, other: path.join(root, 'north'), seeded })
  assert.deepEqual(kinds(seen, north.marker), [])

  const refused = {
    memory: /\.md belongs to another client/, 'reviewer memory': /\.md belongs to another client/, handbook: /handbook\.json belongs to another client/,
    'past chat': /\.json belongs to another client/, evals: /\.json belongs to another client/, items: /items\.json belongs to another client/,
    source: /facts\.md is inside another client's workspace/, 'linked source': /inside another client's workspace/, 'assigned source': /Not started: facts\.md is inside/,
    'extraFolders task': /inside another client's workspace/, 'extraFolders chat': /inside another client's workspace/,
    'folder task': /inside another client's workspace/, 'folder chat': /inside another client's workspace/,
    export: /comes from the environment "somewhere-else"/,
  }
  for (const [name, words] of Object.entries(refused)) {
    assert.match(found[name].error ?? 'nothing was refused', words, name)
    assert.equal(found[name].calls, 0, name)
  }

  for (const name of ['other stamp', 'no stamp']) {
    assert.deepEqual(found[name], { error: null, calls: 0 }, name)
    assert.deepEqual(found[`${name} status`], ['waiting_human', 'missing_information', 0], name)
    for (const answer of found[`${name} answered`]) assert.match(answer, /^This task belongs to another client workspace/, name)
    assert.equal(found[`${name} cancelled`], 'cancelled', name)
  }
  assert.deepEqual(found.resumed, ['waiting_human', 'succeeded', ['draft', 'check', 'review']])
  assert.deepEqual([found['copied child'], found['copied child status']], [{ error: null, calls: 0 }, 'waiting_human'])
  assert.deepEqual(found.suggestions, [0, 0])
  assert.equal(found['saved test'].calls, 0)
  assert.match(found['saved test result'][0][1], /belongs to another client workspace/)
  assert.ok(found.said.some((label) => /^Paused a task: This task belongs to another client workspace/.test(label)))
})

test('a will-bot without a workspace works as before, and does not open a client\'s files', async () => {
  const marker = newMarker()
  const { seen, found } = await willbot('plain', 'ordinary', { marker, other: path.join(root, 'north'), seeded: north.found })
  assert.equal(found.status, 'succeeded')
  assert.equal(found.workspace, null)
  assert.ok(found.notes.length === 1 && found.notes[0].keep)
  assert.ok(seen.some(([what]) => what === 'sort'))
  assert.match(found.files.memory, /^- /)
  assert.doesNotThrow(() => JSON.parse(found.files.bots))
  assert.equal(found.config, null)
  assert.match(found.outside.error, /inside another client's workspace/)
  assert.deepEqual(kinds(seen, north.marker), [])
})

test('only a new folder can become a client\'s, and connectors start turned off', async () => {
  const { client, environments } = recordOf('north')
  assert.deepEqual([client, environments], ['North Mill', ['north-live']])
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'north', 'claude', 'settings.json'), 'utf8')).disableClaudeAiConnectors, true)
  assert.equal(fs.statSync(path.join(root, 'north', 'client-workspace.json')).mode & 0o777, process.platform === 'win32' ? 0o666 : 0o600)
  await assert.rejects(make('north', 'South Quarry'), /is not empty/)
  await assert.rejects(make('plain', 'South Quarry'), /is not empty/)
  await assert.rejects(make(path.join('north', 'workspaces', 'inner'), 'South Quarry'), /inside another client's workspace/)
  await assert.rejects(make('nobody'), /Usage/)
})

test('a workspace file that can\'t be read stops will-bot instead of opening the folder to anyone', async () => {
  await make('broken', 'West Farm')
  fs.writeFileSync(path.join(root, 'broken', 'client-workspace.json'), '{')
  await assert.rejects(willbot('broken', 'ordinary', { marker: newMarker(), other: root, seeded: north.found }), /can't be read/)
})
