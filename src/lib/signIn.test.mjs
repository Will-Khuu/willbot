import assert from 'node:assert/strict'
import { test } from 'node:test'
import { savedLogin, signInHelp } from './signIn.ts'

const now = Date.parse('2027-01-01T12:00:00Z')
const login = (status) => savedLogin(JSON.stringify(status), now)

test('a login past its time limit does not count, though Claude Code says it is logged in', () => {
  assert.equal(login({ loggedIn: true, loginExpiresAt: '2026-12-31T22:07:18.810Z' }), null)
})

test('a login that still works counts, with or without an end date', () => {
  assert.deepEqual(login({ loggedIn: true, loginExpiresAt: '2027-01-20T00:00:00Z', email: 'a@example.com' }), { email: 'a@example.com' })
  assert.deepEqual(login({ loggedIn: true, loginExpiresAt: null }), { email: null })
})

test('no login, or no readable answer, does not count', () => {
  assert.equal(login({ loggedIn: false, loginExpiresAt: null }), null)
  assert.equal(savedLogin('', now), null)
})

test('the advice is a command that exists on that computer', () => {
  assert.match(signInHelp('win32', 'C:\\Users\\a', (file) => file === 'C:\\Users\\a\\.will-bot\\will-bot.cmd'), /PowerShell.*\n& "\$env:USERPROFILE\\\.will-bot\\will-bot\.cmd" sign-in$/)
  assert.match(signInHelp('darwin', '/Users/a', (file) => file === '/Users/a/.will-bot/will-bot'), /Terminal.*\n~\/\.will-bot\/will-bot sign-in$/)
  assert.match(signInHelp('darwin', '/Users/a', () => false), /run `claude`/)
})
