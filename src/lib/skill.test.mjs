import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { listPlaybooks, playbooksForRouter, skillDir } = await loadLib('skill.ts')

test('a marketplace employee uses its plugin playbooks', () => {
  assert.deepEqual(listPlaybooks({ template: 'job-scout', folder: '/nowhere' }), ['find-postings.md', 'set-preferences.md'])
})

test('a custom employee uses the playbooks in its folder', () => {
  assert.equal(skillDir({ template: null, folder: '/work' }), '/work/.claude/skills/playbooks')
})

test('the router reads when each playbook applies and the row it names', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'will-bot-skill-'))
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }))
  const bot = { template: null, folder }
  assert.deepEqual(playbooksForRouter(bot), [])
  const dir = `${skillDir(bot)}/playbooks`
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(`${skillDir(bot)}/SKILL.md`, '| Looks like | File |\n|---|---|\n| A bug report | `playbooks/a.md` |\n')
  fs.writeFileSync(`${dir}/a.md`, '---\r\nrole: Bug-fix\r\n---\r\n\r\n# Fix it\r\n')
  fs.writeFileSync(`${dir}/b.md`, '# Plan a trip\n\nrole: not here\n')
  assert.deepEqual(playbooksForRouter(bot), [
    { file: 'a.md', when: 'A bug report', role: 'bug-fix' },
    { file: 'b.md', when: 'Plan a trip', role: null },
  ])
})
