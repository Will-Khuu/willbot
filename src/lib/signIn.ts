import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

type AuthStatus = { loggedIn?: boolean; loginExpiresAt?: string | null; email?: string | null }

// Reads what `claude auth status` prints. It says "logged in" for any saved
// login, including one past its time limit, which no longer works.
export function savedLogin(output: string, now = Date.now()): { email: string | null } | null {
  let status: AuthStatus
  try {
    status = JSON.parse(output)
  } catch {
    return null
  }
  if (!status.loggedIn) return null
  if (status.loginExpiresAt && Date.parse(status.loginExpiresAt) <= now) return null
  return { email: status.email ?? null }
}

// An installed will-bot brings its own Claude Code, which isn't on the PATH, so
// `claude` in a terminal may not exist there.
export function signInHelp(platform = process.platform, home = os.homedir(), exists: (file: string) => boolean = fs.existsSync): string {
  const [command, file, app] = platform === 'win32'
    ? ['& "$env:USERPROFILE\\.will-bot\\will-bot.cmd" sign-in', path.win32.join(home, '.will-bot', 'will-bot.cmd'), 'PowerShell']
    : ['~/.will-bot/will-bot sign-in', path.posix.join(home, '.will-bot', 'will-bot'), 'Terminal']
  return exists(file)
    ? `Sign in to Claude again: open ${app}, paste this line and press Enter. Then try again.\n${command}`
    : 'Log in with your Claude plan: run `claude` in a terminal, then /login, and try again.'
}
