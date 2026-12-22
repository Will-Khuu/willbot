import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { registerHooks } from 'node:module'
import { after, beforeEach, afterEach, test } from 'node:test'

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(new URL('./', import.meta.url).href) && /^\.\.?\/[^.]+$/.test(specifier)) {
      return nextResolve(`${specifier}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})
const { syncKeepAwake, keepingAwake, keepAwakeDeps } = await import('./keepAwake.ts')
const { rt } = await import('./runtime.ts')
after(() => hooks.deregister())

const platform = Object.getOwnPropertyDescriptor(process, 'platform')
const originalSpawn = keepAwakeDeps.spawn
let children, calls, now
beforeEach((t) => {
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  rt.keepAwake = { child: null, lastSpawnAt: null, errorLogged: false }
  children = []
  calls = []
  now = 100_000
  t.mock.method(Date, 'now', () => now)
  keepAwakeDeps.spawn = (...args) => {
    calls.push(args)
    const child = Object.assign(new EventEmitter(), {
      pid: 12345, killed: false, exitCode: null, signalCode: null, kills: 0,
      kill() {
        this.kills++
        this.killed = true
        return true
      },
    })
    children.push(child)
    return child
  }
})
afterEach(() => {
  keepAwakeDeps.spawn = originalSpawn
  Object.defineProperty(process, 'platform', platform)
})

test('wanted twice spawns once, false kills, and true starts again immediately', () => {
  syncKeepAwake(true)
  syncKeepAwake(true)
  assert.equal(children.length, 1)
  assert.equal(keepingAwake(), true)
  assert.deepEqual(calls[0], ['/usr/bin/caffeinate', ['-s', '-w', String(process.pid)], {
    stdio: 'ignore', detached: false, windowsHide: true,
  }])
  syncKeepAwake(false)
  syncKeepAwake(false)
  assert.equal(children[0].kills, 1)
  assert.equal(keepingAwake(), false)
  syncKeepAwake(true)
  assert.equal(children.length, 2)
  children[0].emit('exit', 0)
  assert.equal(keepingAwake(), true)
})

test('an unexpected exit retries on sync only after sixty seconds', () => {
  syncKeepAwake(true)
  children[0].emit('exit', 1)
  assert.equal(keepingAwake(), false)
  now += 59_999
  syncKeepAwake(true)
  assert.equal(children.length, 1)
  now++
  syncKeepAwake(true)
  assert.equal(children.length, 2)
})

test('a thrown spawn error is logged once, never thrown, and retried at most once a minute', (t) => {
  let attempts = 0
  const errors = []
  t.mock.method(console, 'error', (...args) => errors.push(args))
  keepAwakeDeps.spawn = () => {
    attempts++
    throw new Error('missing caffeinate')
  }
  assert.doesNotThrow(() => syncKeepAwake(true))
  syncKeepAwake(true)
  now += 59_999
  syncKeepAwake(true)
  assert.equal(attempts, 1)
  now++
  assert.doesNotThrow(() => syncKeepAwake(true))
  assert.equal(attempts, 2)
  assert.equal(errors.length, 1)
  assert.equal(keepingAwake(), false)
})

test('an asynchronous spawn error clears the child and throttles retries', (t) => {
  const errors = []
  t.mock.method(console, 'error', (...args) => errors.push(args))
  syncKeepAwake(true)
  children[0].emit('error', new Error('ENOENT'))
  assert.equal(keepingAwake(), false)
  syncKeepAwake(true)
  assert.equal(children.length, 1)
  now += 60_000
  syncKeepAwake(true)
  children[1].emit('error', new Error('ENOENT'))
  assert.equal(errors.length, 1)
})

test('a module reload shares the live child and retry state', async () => {
  syncKeepAwake(true)
  const reloaded = await import('./keepAwake.ts?hmr')
  reloaded.keepAwakeDeps.spawn = keepAwakeDeps.spawn
  reloaded.syncKeepAwake(true)
  assert.equal(children.length, 1)
  children[0].emit('exit', 1)
  reloaded.syncKeepAwake(true)
  assert.equal(children.length, 1)
  now += 60_000
  reloaded.syncKeepAwake(true)
  assert.equal(children.length, 2)
})

test('non-Darwin platforms never spawn', () => {
  Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
  syncKeepAwake(true)
  syncKeepAwake(false)
  assert.equal(children.length, 0)
  assert.equal(keepingAwake(), false)
})

test('on Windows PowerShell keeps it awake, tied to this process', () => {
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  syncKeepAwake(true)
  assert.equal(calls[0][0], 'powershell.exe')
  const script = Buffer.from(calls[0][1].at(-1), 'base64').toString('utf16le')
  assert.ok(script.includes(`Get-Process -Id ${process.pid} `))
  syncKeepAwake(false)
  assert.equal(children[0].kills, 1)
})
