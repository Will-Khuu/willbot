import { spawn } from 'node:child_process'
import { rt } from './runtime'
import { powershellArgs, powershellEnv } from './windows'

export const keepAwakeDeps = { spawn }

// Like caffeinate -s: awake only while plugged in, and only while will-bot runs.
const WINDOWS_AWAKE = (pid: number) => `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -Namespace WillBot -Name Power -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
while (Get-Process -Id ${pid} -ErrorAction SilentlyContinue) {
  $pluggedIn = [System.Windows.Forms.SystemInformation]::PowerStatus.PowerLineStatus -ne 'Offline'
  $flags = if ($pluggedIn) { 2147483649 } else { 2147483648 }
  [void][WillBot.Power]::SetThreadExecutionState([uint32]$flags)
  Start-Sleep -Seconds 30
}`

function awakeCommand(): [string, string[]] | null {
  if (process.platform === 'darwin') return ['/usr/bin/caffeinate', ['-s', '-w', String(process.pid)]]
  if (process.platform === 'win32') return ['powershell.exe', powershellArgs(WINDOWS_AWAKE(process.pid))]
  return null
}

export function keepingAwake(): boolean {
  const child = rt.keepAwake?.child
  if (!child) return false
  return Boolean(child.pid) && !child.killed && child.exitCode === null && child.signalCode === null
}

export function syncKeepAwake(wanted: boolean): void {
  const command = awakeCommand()
  if (!command) return
  const state = (rt.keepAwake ??= { child: null, lastSpawnAt: null, errorLogged: false })
  const logError = (error: unknown) => {
    if (state.errorLogged) return
    state.errorLogged = true
    console.error('will-bot: could not keep the computer awake', error)
  }
  if (!wanted) {
    if (state.child) {
      try {
        state.child.kill()
      } catch (error) {
        logError(error)
        return
      }
      state.child = null
    }
    state.lastSpawnAt = null
    return
  }
  if (keepingAwake()) return
  const now = Date.now()
  const retryTooSoon = state.lastSpawnAt !== null && now - state.lastSpawnAt < 60_000
  if (retryTooSoon) return
  state.lastSpawnAt = now
  try {
    const child = keepAwakeDeps.spawn(...command, {
      stdio: 'ignore',
      detached: false,
      windowsHide: true,
      env: powershellEnv(),
    })
    state.child = child
    const clear = () => {
      if (state.child === child) state.child = null
    }
    child.once('exit', clear)
    child.once('error', (error) => {
      clear()
      logError(error)
    })
  } catch (error) {
    state.child = null
    logError(error)
  }
}
