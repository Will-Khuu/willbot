import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gitFolder, powershellArgs } from './windows.ts'

const has = (...dirs) => (file) => dirs.some((dir) => file === `${dir}\\bin\\sh.exe`)

test('finds Git from the path Claude Code uses, then PATH, then the usual folders', () => {
  const all = () => true
  assert.equal(gitFolder({ CLAUDE_CODE_GIT_BASH_PATH: 'D:\\Git\\bin\\bash.exe', Path: 'C:\\Other\\cmd' }, all), 'D:\\Git')
  assert.equal(gitFolder({ Path: 'C:\\Windows\\System32;C:\\Tools\\Git\\cmd' }, has('C:\\Tools\\Git')), 'C:\\Tools\\Git')
  assert.equal(gitFolder({ ProgramFiles: 'C:\\Program Files' }, has('C:\\Program Files\\Git')), 'C:\\Program Files\\Git')
  assert.equal(gitFolder({ LOCALAPPDATA: 'C:\\L' }, has('C:\\L\\Programs\\Git')), 'C:\\L\\Programs\\Git')
})

test('no Git means null, even when Windows has its own bash', () => {
  assert.equal(gitFolder({ Path: 'C:\\Windows\\System32', ProgramFiles: 'C:\\Program Files' }, () => false), null)
})

test('the script travels encoded, so quotes and accents survive', () => {
  const encoded = powershellArgs('Write-Output "é \'x\'"').at(-1)
  assert.ok(Buffer.from(encoded, 'base64').toString('utf16le').endsWith('Write-Output "é \'x\'"'))
})

const onWindows = { skip: process.platform !== 'win32' }

test('PowerShell gets values intact and answers in UTF-8', onWindows, async () => {
  const { powershell } = await import('./windows.ts')
  const value = 'Zoë "$(exit 1)" `x`; \'y\''
  assert.equal((await powershell('Write-Output $env:WB_VALUE', { WB_VALUE: value })).trim(), value)
})

test('this computer has a Git shell', onWindows, () => assert.ok(gitFolder()))
