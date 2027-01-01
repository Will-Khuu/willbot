import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { decide, DRIVE_INFO, DRIVE_READ, DRIVE_SEARCH, LOCKED_TOOLS, lockQuery, newLock, noteSearch, parseFolderLink } = await loadLib('driveLock.ts')

const FOLDER = '1FakeFolderIdForTests_abcdefghijk'
const IN = `'${FOLDER}' in ancestors`
const pluginDir = path.resolve('/app/marketplace/ask-ams')
const resultsDir = path.resolve('/claude/projects/p/session/tool-results')
const ask = (lock, tool, input = {}) => decide(lock, { tool, input, pluginDir, resultsDir })
const allowed = (v) => typeof v === 'object' && 'allow' in v
const denied = (v) => typeof v === 'object' && 'deny' in v
const result = (files, nextPageToken) => JSON.stringify({ files: files.map(([id, mimeType = 'application/pdf']) => ({ id, mimeType })), nextPageToken })

test('a folder link gives its id', () => {
  for (const link of [
    `https://drive.google.com/drive/folders/${FOLDER}`,
    `  https://drive.google.com/drive/folders/${FOLDER}?usp=sharing  `,
    `https://drive.google.com/drive/u/2/folders/${FOLDER}`,
  ]) assert.deepEqual(parseFolderLink(link), { id: FOLDER })
})

test('anything but one folder is refused', () => {
  for (const link of [
    '', FOLDER, 'https://drive.google.com/drive/my-drive', 'https://drive.google.com/drive/folders/',
    `http://drive.google.com/drive/folders/${FOLDER}`, `https://drive.google.com.evil.test/drive/folders/${FOLDER}`,
    `https://docs.google.com/document/d/${FOLDER}/edit`, `https://drive.google.com/drive/folders/${FOLDER}'%20or%20'`,
    'https://drive.google.com/drive/folders/0AFakeDriveRootPVA',
  ]) assert.ok(parseFolderLink(link).problem, link)
})

test('every search is limited to the folder', () => {
  assert.equal(lockQuery(FOLDER, undefined), IN)
  assert.equal(lockQuery(FOLDER, '  '), IN)
  for (const q of [
    "title contains 'pump'", "(title contains 'a' or fullText contains 'b') and not mimeType = 'x/y'",
    "fullText contains 'it\\'s (really) fine)'", "modifiedTime >= '2026-01-01T00:00:00Z'", "title contains 'back\\\\'",
  ]) assert.equal(lockQuery(FOLDER, q), `${IN} and (${q})`)
})

test('a search that could leave the brackets is refused', () => {
  for (const q of [
    "title contains 'a') or (title contains 'b'", "title contains 'a') or title contains 'b' or (title contains 'c'",
    "title contains 'a", "title contains 'a\\') or (title contains 'b'", '(', ')', ')(', 'title contains "a\') or (b"',
    "title contains ‘a’", "title contains 'a\\n'", "title contains 'a' # x", 42, 'a'.repeat(2001),
  ]) assert.equal(lockQuery(FOLDER, q), null, String(q))
})

test('only files that a search returned can be opened', () => {
  const lock = newLock(FOLDER)
  assert.ok(denied(ask(lock, DRIVE_READ, { fileId: 'inside' })))
  noteSearch(lock, result([['inside'], ['link', 'application/vnd.google-apps.shortcut']]))
  assert.ok(allowed(ask(lock, DRIVE_READ, { fileId: 'inside' })))
  assert.ok(allowed(ask(lock, DRIVE_INFO, { fileId: 'inside' })))
  for (const fileId of ['outside', 'link', undefined, ['inside']]) assert.ok(denied(ask(lock, DRIVE_READ, { fileId })))
  assert.ok(allowed(ask(lock, DRIVE_INFO, { fileId: FOLDER })))
})

test('results are read in each shape a connector may use, and a bad one adds nothing', () => {
  for (const wrap of [(t) => t, (t) => [{ type: 'text', text: t }], (t) => ({ content: [{ type: 'text', text: t }] }), (t) => JSON.parse(t)]) {
    const lock = newLock(FOLDER)
    noteSearch(lock, wrap(result([['a']])))
    assert.deepEqual([...lock.files], ['a'])
  }
  for (const bad of ['', 'not json', 'null', null, undefined, {}, '{"files":[null,{"id":1}]}']) {
    const lock = newLock(FOLDER)
    noteSearch(lock, bad)
    assert.equal(lock.files.size, 0)
  }
})

test('a page token must come from a locked search', () => {
  const lock = newLock(FOLDER)
  assert.ok(denied(ask(lock, DRIVE_SEARCH, { pageToken: 'next' })))
  noteSearch(lock, result([], 'next'))
  assert.equal(ask(lock, DRIVE_SEARCH, { pageToken: 'next' }).allow.query, IN)
})

test('without a folder nothing in Drive can be reached', () => {
  const lock = newLock(null)
  for (const tool of [DRIVE_SEARCH, DRIVE_READ, DRIVE_INFO]) assert.match(ask(lock, tool, { fileId: 'a' }).deny, /Drive folder/)
})

test('everything else is refused, and so is any tool added later', () => {
  const lock = newLock(FOLDER)
  lock.files.add('inside')
  for (const tool of [
    'Bash', 'Write', 'Edit', 'Glob', 'WebSearch', 'WebFetch', 'Agent', 'Task', 'ReadMcpResourceTool', 'BrandNewTool',
    'mcp__claude_ai_Gmail__search_threads', 'mcp__claude_ai_Google_Sheets__get_values', 'mcp__playwright__browser_navigate',
    'mcp__claude_ai_Google_Drive__download_file_content', 'mcp__claude_ai_Google_Drive__share_file',
    'mcp__claude_ai_Google_Drive__list_recent_files', 'mcp__willbot__create_routine', 'mcp__willbot__remember',
  ]) assert.ok(denied(ask(lock, tool, { fileId: 'inside', file_path: path.join(pluginDir, 'x.md') })), tool)
})

test('local reads stay in its playbooks and saved results', () => {
  const lock = newLock(FOLDER)
  assert.ok(allowed(ask(lock, 'Read', { file_path: path.join(pluginDir, 'skills', 'playbooks', 'SKILL.md') })))
  assert.ok(allowed(ask(lock, 'Read', { file_path: path.join(resultsDir, 'r.txt') })))
  assert.ok(allowed(ask(lock, 'Grep', { path: resultsDir })))
  for (const file_path of [`${pluginDir}-other/x`, `${pluginDir}/../other/x`, '/etc/passwd', 'x.md', undefined]) {
    assert.ok(denied(ask(lock, 'Read', { file_path })), String(file_path))
  }
  assert.ok(denied(ask(lock, 'Grep', {})))
  assert.ok(allowed(ask(lock, 'Skill', { skill: 'ask-ams:playbooks' })))
  assert.ok(denied(ask(lock, 'Skill', { skill: 'update-config' })))
})

test('it replies only to a teammate who asked', () => {
  const lock = newLock(FOLDER)
  const send = () => ask(lock, 'mcp__willbot__message_teammate', { to: 'chief', text: 'hi' })
  assert.ok(denied(send()))
  lock.askers.add('chief')
  assert.ok(allowed(send()))
})

test('no starting tool can run, write or go online', () => {
  for (const t of ['Bash', 'Write', 'Edit', 'WebFetch', 'WebSearch', 'Agent', 'Glob']) assert.ok(!LOCKED_TOOLS.includes(t))
})
