import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withFolderPlugins } from './plugins.ts'

const bots = [
  { id: 'steve', folder: '/w/steve' },
  { id: 'outreach', folder: '/w/outreach' },
  { id: 'chief', folder: '/w/chief' },
]
const installed = JSON.stringify({
  version: 2,
  plugins: {
    'pstack@pstack-claude': [{ scope: 'user', installPath: '/c/pstack' }],
    'cracked@cracked': [
      { scope: 'project', projectPath: '/w/steve' },
      { scope: 'project', projectPath: '/w/outreach' },
    ],
    'superpowers@dev': [{ scope: 'project', projectPath: '/Users/william' }],
  },
})

test('a plugin installed for some employee folders lists those employees', () => {
  assert.deepEqual(withFolderPlugins(['pstack'], installed, bots), [
    { name: 'pstack', onlyFor: [] },
    { name: 'cracked', onlyFor: ['steve', 'outreach'] },
  ])
})

test('a missing or unreadable install file leaves the probe list alone', () => {
  assert.deepEqual(withFolderPlugins(['pstack'], null, bots), [{ name: 'pstack', onlyFor: [] }])
  assert.deepEqual(withFolderPlugins(['pstack'], '{oops', bots), [{ name: 'pstack', onlyFor: [] }])
})
