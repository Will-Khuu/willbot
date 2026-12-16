import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contextTokens, FRESH_START_TOKENS, outgrown } from './contextSize.ts'

test('counts fresh, cache-written and cache-read input', () => {
  assert.equal(contextTokens({ input_tokens: 3, cache_creation_input_tokens: 2_000, cache_read_input_tokens: 300_000 }), 302_003)
})

test('treats missing cache fields as zero', () => {
  assert.equal(contextTokens({ input_tokens: 40_000, cache_creation_input_tokens: null }), 40_000)
})

test('a call without usage counts as zero', () => {
  assert.equal(contextTokens(undefined), 0)
})

test('a conversation outgrows the limit only past it', () => {
  assert.equal(outgrown(FRESH_START_TOKENS), false)
  assert.equal(outgrown(FRESH_START_TOKENS + 1), true)
  assert.equal(outgrown(35_000), false)
})
