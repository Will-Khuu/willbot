import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'
import { loadLib } from './testing.mjs'

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'wb-block-')))
const home = process.cwd()
process.chdir(tmp)
const store = await loadLib('store.ts')
const { employeeBlock } = await loadLib('employeeBlock.ts')
after(() => {
  process.chdir(home)
  fs.rmSync(tmp, { recursive: true, force: true })
})

const FIRST = /check every request against your teammates' jobs/

test('only the Chief hands a request over before it looks into it', () => {
  const bots = store.listBots()
  const chief = bots.find((b) => b.builtin === 'chief')
  const others = bots.filter((b) => b !== chief)
  assert.match(employeeBlock(chief, { canRemember: true, team: others }), FIRST)
  assert.match(employeeBlock(chief, { canRemember: true, messaged: others }), FIRST)
  assert.doesNotMatch(employeeBlock(chief, { canRemember: true }), FIRST)
  assert.doesNotMatch(employeeBlock(others[0], { canRemember: true }), FIRST)
})

test('only the Chief is told that how the work is done is not its to decide', () => {
  const bots = store.listBots()
  const chief = bots.find((b) => b.builtin === 'chief')
  const others = bots.filter((b) => b !== chief)
  const text = employeeBlock(chief, { canRemember: true, messaged: others })
  assert.match(text, /You decide who does the work, never how/)
  assert.match(text, /Never name a playbook, steps, a file format/)
  assert.match(text, /Never ask the user a question of your own about the work/)
  assert.doesNotMatch(employeeBlock(others[0], { canRemember: true }), /You decide who does the work, never how/)
})

test('the Chief knows whose job it is while that employee is paused', () => {
  const chief = store.listBots().find((b) => b.builtin === 'chief')
  const paused = store.createBot('Reports', 'Builds the weekly numbers.', { router: false })
  const text = () => employeeBlock(chief, { canRemember: true }).split('Paused by the user')[1]
  assert.equal(text(), undefined)
  store.updateBot(paused.id, { paused: true })
  assert.match(text(), /Builds the weekly numbers/)
})
