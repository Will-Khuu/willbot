import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerHooks } from 'node:module'
import { after, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === new URL('./precheck.ts', import.meta.url).href && (specifier === './env' || specifier === './windows')) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
const { BACKGROUND_OUTPUT, runPrecheck } = await import('./precheck.ts')
hooks.deregister()

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-precheck-'))
after(() => fs.rmSync(cwd, { recursive: true, force: true }))
const check = (command, options) => runPrecheck({ command, timeoutSec: 5 }, cwd, options)
const hash = (output) => createHash('sha256').update(output).digest('hex')

test('exit 0 passes with stdout separately from stderr and no detail', async () => {
  assert.deepEqual(await check('printf ready; printf warning >&2'), {
    verdict: 'pass', detail: null, stdout: 'ready', stdoutHash: hash('ready'), stdoutTruncated: false,
  })
})

test('stdout hashes every chunk and retains complete lines from the last 16 KB without stderr noise', async () => {
  const output = 'x'.repeat(5_000_000) + '\ntail'
  const result = await check("head -c 5000000 /dev/zero | tr '\\000' x; printf '\\ntail'; printf warning >&2")
  assert.deepEqual(result, {
    verdict: 'pass', detail: null, stdout: 'tail', stdoutHash: hash(output), stdoutTruncated: true,
  })
})

// The last 16 KB, minus a partial first line, or minus a partial character when there is no line break.
function keptTail(output) {
  const bytes = Buffer.from(output).subarray(-16 * 1024)
  const newline = bytes.indexOf(10)
  const dropLine = newline !== -1 && newline < bytes.length - 1
  let start = dropLine ? newline + 1 : 0
  while (!dropLine && start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++
  return bytes.subarray(start).toString('utf8')
}

test('truncation drops a partial first line or character before decoding and leaves untruncated output intact', async () => {
  for (const output of ['é'.repeat(10_000) + '\n終🙂\n', '🙂'.repeat(5000), 'é'.repeat(8192)]) {
    fs.writeFileSync(path.join(cwd, 'unicode-output'), output)
    const result = await check('cat unicode-output')
    const truncated = Buffer.byteLength(output) > 16 * 1024
    const expected = truncated ? keptTail(output) : output
    assert.equal(result.stdout, expected)
    assert.equal(result.stdout.includes('\uFFFD'), false)
    assert.ok(Buffer.byteLength(result.stdout) <= 16 * 1024)
    assert.equal(result.stdoutHash, hash(output))
  }
})

test('exit 1 reports the exit code and the trimmed output tail', async () => {
  const result = await check("printf '  stdout\n'; printf 'stderr  \n' >&2; exit 1")
  assert.equal(result.verdict, 'skip')
  assert.match(result.detail, /^Exit code 1\.\n/)
  assert.match(result.detail, /stdout/)
  assert.match(result.detail, /stderr/)
  assert.equal(result.detail, result.detail.trim())
  assert.equal(result.stdout, '  stdout\n')
  assert.equal(result.stdoutHash, hash('  stdout\n'))
  assert.deepEqual(await check('exit 1'), {
    verdict: 'skip', detail: 'Exit code 1.', stdout: '', stdoutHash: hash(''), stdoutTruncated: false,
  })
})

// Git's shell on Windows turns a signal into an exit code.
test('a signal fails the precheck', { skip: process.platform === 'win32' }, async () => {
  for (const signal of ['TERM', 'KILL']) {
    assert.deepEqual(await check(`kill -${signal} $$`), { verdict: 'error', detail: `Killed by SIG${signal}.` })
  }
})

// The grandchild proves it is alive by writing, since a process number from
// Git's shell on Windows isn't the one Windows uses, and Windows reuses its own.
test('timeout kills the shell and its grandchild', { timeout: 20_000 }, async () => {
  const beats = path.join(cwd, 'beats')
  const size = () => fs.statSync(beats).size
  const timeoutMs = process.platform === 'win32' ? 3000 : 500
  const started = Date.now()
  const result = await check("sh -c 'i=0; while [ $((i += 1)) -lt 300 ]; do printf . >> beats; sleep 0.1; done' & printf waiting; wait", { timeoutMs })
  assert.deepEqual(result, { verdict: 'error', detail: 'Timed out after 5s.\nwaiting' })
  assert.ok(Date.now() - started < timeoutMs + 1500)
  assert.ok(size() > 0, 'the grandchild never started')
  // The result returns before the kill finishes.
  const deadline = Date.now() + 8000
  for (let before = -1; before !== size();) {
    assert.ok(Date.now() < deadline, 'the grandchild is still running')
    before = size()
    await delay(1000)
  }
})

test('several MB of output resolves with only the last 500 characters', async () => {
  const result = await check("head -c 5000000 /dev/zero | tr '\\000' x; printf tail; exit 1")
  assert.deepEqual(result, {
    verdict: 'skip', detail: `Exit code 1.\n${'x'.repeat(496)}tail`,
    stdout: 'x'.repeat(16 * 1024 - 4) + 'tail', stdoutHash: hash('x'.repeat(5_000_000) + 'tail'),
    stdoutTruncated: true,
  })
})

test('a missing cwd fails without throwing', async () => {
  const result = await runPrecheck({ command: 'exit 0', timeoutSec: 5 }, path.join(cwd, 'missing'))
  assert.equal(result.verdict, 'error')
  assert.match(result.detail, /^Couldn't run the precheck: .*ENOENT/)
})

test('missing and non-executable commands are errors, not empty-work skips', async () => {
  fs.writeFileSync(path.join(cwd, 'not-executable'), 'exit 0\n', { mode: 0o600 })
  // Windows has no executable permission, so its shell would just run the file.
  const notExecutable = process.platform === 'win32' ? [] : [['./not-executable', 126]]
  for (const [command, code] of [...notExecutable, ['./missing-command', 127]]) {
    const result = await check(command)
    assert.equal(result.verdict, 'error')
    assert.ok(result.detail.startsWith(`Exit code ${code}.\n`))
  }
})

test('shell exit passes without waiting for a background process holding the pipes', { timeout: 1000 }, async () => {
  const started = Date.now()
  assert.deepEqual(await check('sleep 3 & exit 0'), {
    verdict: 'pass', detail: null, stdout: '', stdoutHash: hash(''), stdoutTruncated: false,
  })
  assert.ok(Date.now() - started < 750)
})

test('shell exit retains failure output without waiting for inherited pipes', { timeout: 1000 }, async () => {
  const result = await check('sleep 3 & printf reason >&2; exit 1')
  assert.deepEqual(result, {
    verdict: 'skip', detail: 'Exit code 1.\nreason', stdout: '', stdoutHash: hash(''), stdoutTruncated: false,
  })
})

// Windows has no process groups to escape from.
test('timeout resolves even when a child escapes the group with an open pipe', { timeout: 1500, skip: process.platform === 'win32' }, async () => {
  const command = "perl -MPOSIX -e 'POSIX::setsid(); $| = 1; print qq(escaped\\n); sleep 6' & wait"
  const started = Date.now()
  const result = await check(command, { timeoutMs: 500 })
  assert.deepEqual(result, { verdict: 'error', detail: 'Timed out after 5s.\nescaped' })
  assert.ok(Date.now() - started < 750)
})

test('a final line longer than 16 KB keeps its tail instead of becoming empty', async () => {
  const output = 'head\n' + 'x'.repeat(20_000) + '\n'
  fs.writeFileSync(path.join(cwd, 'long-final-line'), output)
  const result = await check('cat long-final-line')
  assert.equal(result.stdout, 'x'.repeat(16 * 1024 - 1) + '\n')
})

test('a watch whose output stays open in a background process cannot be compared', async () => {
  const command = 'printf now; (sleep 2; printf late) &'
  const watch = await runPrecheck({ command, timeoutSec: 5, mode: 'watch' }, cwd)
  assert.deepEqual(watch, { verdict: 'error', detail: BACKGROUND_OUTPUT })
  const gate = await runPrecheck({ command, timeoutSec: 5, mode: 'gate' }, cwd)
  assert.equal(gate.verdict, 'pass')
})
