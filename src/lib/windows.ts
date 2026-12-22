import { execFile } from 'node:child_process'
import fs from 'node:fs'
import { promisify } from 'node:util'

const run = promisify(execFile)

// Windows has no command-line tools for banners, dialogs or idle time, so
// these go through the PowerShell that comes with every Windows. Values reach
// a script as environment variables, never as script text.
export function powershellArgs(script: string): string[] {
  const utf8 = `$ProgressPreference = 'SilentlyContinue'\n[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`
  return ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(utf8, 'utf16le').toString('base64')]
}

// Started from PowerShell 7, Windows PowerShell inherits the wrong module folders
// and loses basic commands. Without the variable it uses its own.
export function powershellEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([name]) => name.toLowerCase() !== 'psmodulepath')) as NodeJS.ProcessEnv
}

export async function powershell(script: string, values: Record<string, string> = {}): Promise<string> {
  const { stdout } = await run('powershell.exe', powershellArgs(script), { env: { ...powershellEnv(), ...values }, windowsHide: true })
  return stdout
}

// The folder of Git for Windows, whose shell runs the same commands a Mac's
// does. bash.exe in System32 is a different thing (WSL), so PATH isn't searched for bash.
export function gitFolder(env: NodeJS.ProcessEnv = process.env, exists: (file: string) => boolean = fs.existsSync): string | null {
  const fromClaude = env.CLAUDE_CODE_GIT_BASH_PATH?.replace(/\\(usr\\)?bin\\bash\.exe$/i, '')
  const path = Object.entries(env).find(([name]) => name.toLowerCase() === 'path')?.[1] ?? ''
  const fromPath = path.split(';').flatMap((dir) => /^(.+)\\(cmd|bin|mingw64\\bin|clangarm64\\bin)\\?$/i.exec(dir.trim())?.[1] ?? [])
  const usual = [env.ProgramFiles, env.LOCALAPPDATA && `${env.LOCALAPPDATA}\\Programs`].flatMap((dir) => (dir ? [`${dir}\\Git`] : []))
  return [fromClaude, ...fromPath, ...usual].find((dir) => dir && exists(`${dir}\\bin\\sh.exe`)) ?? null
}
