import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadLib } from './testing.mjs'

const { entryIds, listCatalog, MARKETPLACE_DIR } = await loadLib('marketplace.ts')
const { checkEntry } = await loadLib('catalogCheck.ts')

// People already have employees with these ids. Retire one with "listed": false;
// never delete or rename its folder.
const PERMANENT = ['ams-marketing', 'ams-reporting', 'ams-work-requests', 'application-tracker', 'ask-ams', 'followup-drafter', 'interview-coach', 'job-scout', 'research', 'reviewer']

test('every employee ever published is still in the catalog', () => {
  const ids = entryIds()
  for (const id of PERMANENT) assert.ok(ids.includes(id), id)
})

for (const id of entryIds()) {
  test(`${id} is ready to publish`, () => assert.deepEqual(checkEntry(MARKETPLACE_DIR, id), []))
}

test('the follow-up drafter reads the tracker and never sends', () => {
  const drafter = listCatalog().find((e) => e.id === 'followup-drafter')
  assert.equal(drafter.readsFolderOf, 'application-tracker')
  assert.match(drafter.job, /never sends email or messages itself/i)
  assert.match(drafter.routines[0].prompt, /Never send email or messages yourself/)
})
