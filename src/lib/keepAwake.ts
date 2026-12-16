import { spawn } from 'node:child_process'
import { rt } from './runtime'

export const keepAwakeDeps = { spawn }

export function keepingAwake(): boolean {
  const child = rt.keepAwake?.child
  if (!child) return false
  return Boolean(child.pid) && !child.killed && child.exitCode === null && child.signalCode === null
}

export function syncKeepAwake(wanted: boolean): void {
  if (process.platform !== 'darwin') return
  const state = (rt.keepAwake ??= { child: null, lastSpawnAt: null, errorLogged: false })
  const logError = (error: unknown) => {
    if (state.errorLogged) return
    state.errorLogged = true
    console.error('will-bot: could not keep the Mac awake', error)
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
    const child = keepAwakeDeps.spawn('/usr/bin/caffeinate', ['-s', '-w', String(process.pid)], {
      stdio: 'ignore',
      detached: false,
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
