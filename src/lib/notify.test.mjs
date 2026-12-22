import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

const hooks = registerHooks({
  resolve: (specifier, context, nextResolve) => nextResolve(specifier === './windows' ? './windows.ts' : specifier, context),
})
const { WINDOWS_BANNER, bannerValues } = await import('./notify.ts')
const { pickedOnWindows } = await import('./picker.ts')
const { powershell } = await import('./windows.ts')
hooks.deregister()

test('a banner keeps its text and drops characters a banner cannot hold', () => {
  const values = bannerValues('Zoë & <Sam>', 'line one\nline two\u0007')
  assert.equal(values.WB_TITLE, 'Zoë & <Sam>')
  assert.equal(values.WB_BODY, 'line one line two ')
})

test('Windows accepts the banner', { skip: process.platform !== 'win32' }, async () => {
  assert.equal((await powershell(WINDOWS_BANNER, bannerValues('Zoë & <Sam>', 'Needs "your" approval'))).trim(), 'shown')
})

test('the Windows folder dialog answers with a path or a cancel', () => {
  assert.deepEqual(pickedOnWindows('C:\\Users\\Zoë\\Work\r\n'), { path: 'C:\\Users\\Zoë\\Work' })
  assert.deepEqual(pickedOnWindows(''), { cancelled: true })
})
