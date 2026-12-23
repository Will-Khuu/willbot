import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { listPlaybooks, skillDir } = await loadLib('skill.ts')

test('a marketplace employee uses its plugin playbooks', () => {
  assert.deepEqual(listPlaybooks({ template: 'job-scout', folder: '/nowhere' }), ['find-postings.md', 'set-preferences.md'])
})

test('a custom employee uses the playbooks in its folder', () => {
  assert.equal(skillDir({ template: null, folder: '/work' }), '/work/.claude/skills/playbooks')
})
