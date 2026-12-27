import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { fileURLToPath } from 'node:url'

// The live test scripts, run whole with a stand-in for Claude. No session, no cost.

const repo = fileURLToPath(new URL('../..', import.meta.url))
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-scripts-')))
after(() => fs.rmSync(tmp, { recursive: true, force: true }))
const fixtures = path.join(repo, 'scripts/fixtures/review')

function run(script, args, offline, env = {}) {
  // A key set on this computer would hold every task back, so usage never goes to the API.
  const rest = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ANTHROPIC|CLAUDE|WILLBOT)/i.test(name)))
  return new Promise((resolve) => {
    execFile(process.execPath, ['--import', './scripts/offline-claude.mjs', `scripts/${script}`, ...args], {
      cwd: repo, timeout: 50_000, env: { ...rest, TMPDIR: tmp, TEMP: tmp, TMP: tmp, CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'), OFFLINE: JSON.stringify(offline), ...env },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, out: stdout, err: stderr }))
  })
}

test('the reviewer evaluation reaches the reviewer and reads its answer', async () => {
  const good = await run('eval-review.mjs', ['good'], {}, { TIMES: '1' })
  assert.match(good.out, /ok {3}good 1: passed every criterion/, good.err)
  assert.equal(good.code, 0)
  // A reviewer that lets a planted mistake through fails the evaluation.
  const missed = await run('eval-review.mjs', ['no-action'], {}, { TIMES: '1' })
  assert.match(missed.out, /FAIL {3}no-action 1/)
  assert.equal(missed.code, 1)
})

test('a broken fixture ends the reviewer evaluation with what is wrong', async () => {
  const unknown = await run('eval-review.mjs', ['nope'], {}, { TIMES: '1' })
  assert.equal(unknown.code, 1)
  assert.match(unknown.err, /There is no case "nope"\. There are: good, /)
  const dir = path.join(tmp, 'fixtures')
  fs.cpSync(fixtures, dir, { recursive: true })
  fs.rmSync(path.join(dir, 'good.md'))
  const gone = await run('eval-review.mjs', ['good'], {}, { TIMES: '1', FIXTURES: dir })
  assert.equal(gone.code, 1)
  assert.match(gone.err, /The fixture good\.md can't be used/)
  assert.doesNotMatch(gone.err, /at file:|TypeError/)
})

test('a first draft whose review could not be trusted has not passed', async () => {
  const post = (body) => `## Account\n\nThe AMS company page\n\n## Post\n\n${body} ${'word '.repeat(80)}\n\n## Image\n\nThe product photo.\n`
  const bad = await run('eval-context.mjs', ['1', '0', 'linkedin-post.md'], { draft: post('PartFinder cuts downtime by 40%.') })
  assert.match(bad.out, /linkedin-post\.md: not fully checked, the review was invalid: The draft says "40%"/, bad.err)
  assert.match(bad.out, /0 passed by itself, 0 accepted by a person, 1 did not pass\. First drafts passed 0\/1, 1 not fully checked/)
  assert.doesNotMatch(bad.out, /15\/15/)
  const good = await run('eval-context.mjs', ['1', '0', 'linkedin-post.md'], { draft: post('PartFinder finds parts.') })
  assert.match(good.out, /1 passed by itself, 0 accepted by a person, 0 did not pass\. First drafts passed 1\/1/, good.err)
})
