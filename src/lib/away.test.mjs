import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseIdleSeconds } from './away.ts'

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
