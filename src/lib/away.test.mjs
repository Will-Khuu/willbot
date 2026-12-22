import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) => nextResolve(specifier === './windows' ? './windows.ts' : specifier, context),
})
const { idleSeconds, parseIdleSeconds, parseWindowsIdle } = await import('./away.ts')
hooks.deregister()

test('Windows idle time is a whole number of seconds or unknown', () => {
  assert.equal(parseWindowsIdle('47\r\n'), 47)
  assert.equal(parseWindowsIdle('0'), 0)
  assert.equal(parseWindowsIdle(''), null)
  assert.equal(parseWindowsIdle('Access denied'), null)
})

test('this computer reports its idle time', { skip: process.platform === 'linux' }, async () => {
  const idle = await idleSeconds()
  assert.ok(Number.isInteger(idle) && idle >= 0)
})

test('idle time parses the first HIDIdleTime value as whole seconds', () => {
  const output = `+-o IOHIDSystem  <class IOHIDSystem, id 0x100000351, registered, matched, active, busy 0 (0 ms)>
    {
      "HIDIdleTime" = 47335081708
      "HIDIdleTime" = 180000000000
    }`
  assert.equal(parseIdleSeconds(output), 47)
  assert.equal(parseIdleSeconds('"HIDIdleTime" = 0'), 0)
})

test('missing idle time parses to null', () => {
  assert.equal(parseIdleSeconds('+-o IOHIDSystem\n    { "OtherProperty" = 47335081708 }'), null)
  assert.equal(parseIdleSeconds(''), null)
})
