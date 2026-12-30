import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contextTokens, FRESH_START_TOKENS, outgrown, windowOf } from './contextSize.ts'

test('counts fresh, cache-written and cache-read input', () => {
  assert.equal(contextTokens({ input_tokens: 3, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 300_000 }), 302_003)
})

test('treats missing cache fields as zero', () => {
  assert.equal(contextTokens({ input_tokens: 40_000, cache_creation_input_tokens: null }), 40_000)
})

test('a call without usage counts as zero', () => {
  assert.equal(contextTokens(undefined), 0)
})

test('a conversation outgrows 250k only past it', () => {
  assert.equal(FRESH_START_TOKENS, 250_000)
  assert.equal(outgrown(250_000, 1_000_000), false)
  assert.equal(outgrown(250_001, 1_000_000), true)
  assert.equal(outgrown(250_001, null), true)
})

test('a smaller model starts fresh before Claude Code would compact it', () => {
  assert.equal(outgrown(150_000, 200_000), false)
  assert.equal(outgrown(150_001, 200_000), true)
})

test("finds the window of the conversation's own model, not a helper's", () => {
  const usage = { 'claude-haiku-4-5': { contextWindow: 200_000 }, 'claude-opus-5-6[1m]': { contextWindow: 1_000_000 } }
  assert.equal(windowOf(usage, 'claude-opus-5-6'), 1_000_000)
  assert.equal(windowOf(usage, 'claude-haiku-4-5'), 200_000)
  assert.equal(windowOf(usage, 'something-else'), null)
  assert.equal(windowOf(undefined, 'claude-opus-5-6'), null)
})
