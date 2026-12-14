import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)

export const AWAY_AFTER_SECONDS = 180

export function parseIdleSeconds(ioregOutput: string): number | null {
  const nanoseconds = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregOutput)?.[1]
  return nanoseconds === undefined ? null : Math.floor(Number(nanoseconds) / 1e9)
}

export async function idleSeconds(): Promise<number | null> {
  if (process.platform !== 'darwin') return null
  try {
    const { stdout } = await run('ioreg', ['-c', 'IOHIDSystem', '-d', '4'])
    return parseIdleSeconds(stdout)
  } catch {
    return null
  }
}

export async function userIsAway(): Promise<boolean> {
  const idle = await idleSeconds()
  if (idle === null) return true
  return idle >= AWAY_AFTER_SECONDS
}
