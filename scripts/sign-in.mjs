// Signs in to Claude with the Claude Code that comes with will-bot. Both
// installers use it: node sign-in.mjs <path to claude> [again]
// `again` signs in even when a saved login looks fine, because one that was
// cancelled on Claude's side looks fine too.
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { savedLogin } from '../src/lib/signIn.ts'

// Returns whether Claude is signed in afterwards.
export function signIn(claude, { again = false, env = process.env } = {}) {
  // Employees run without these, so a login must work without them too.
  const { ANTHROPIC_API_KEY, ANTHROPIC_AUTH_TOKEN, ...rest } = env
  const current = () => savedLogin(spawnSync(claude, ['auth', 'status'], { env: rest, encoding: 'utf8', windowsHide: true }).stdout ?? '')
  const saved = again ? null : current()
  if (saved) {
    console.log(`\nAlready signed in to Claude${saved.email ? ` as ${saved.email}` : ''}.`)
    return true
  }
  console.log('\nSign in to Claude with your company account. Your browser will open.')
  const { status } = spawnSync(claude, ['auth', 'login'], { env: rest, stdio: 'inherit' })
  return status === 0 && current() !== null
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  process.exitCode = signIn(process.argv[2], { again: process.argv[3] === 'again' }) ? 0 : 1
}
