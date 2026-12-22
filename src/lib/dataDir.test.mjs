import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { resolveDataDir } from './dataDir.ts'

test('data lives in the current folder unless WILLBOT_DATA is set', () => {
  assert.equal(resolveDataDir(undefined, '/code'), `/code${path.sep}data`)
  assert.equal(resolveDataDir('', '/code'), `/code${path.sep}data`)
  assert.equal(resolveDataDir('/home/sam/will-bot-data', '/code'), '/home/sam/will-bot-data')
})

test('a relative WILLBOT_DATA is refused', () => {
  assert.throws(() => resolveDataDir('will-bot-data', '/code'), /absolute path/)
  assert.throws(() => resolveDataDir('~/will-bot-data', '/code'), /absolute path/)
})
