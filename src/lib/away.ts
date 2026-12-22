import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { powershell } from './windows'

const run = promisify(execFile)

export const AWAY_AFTER_SECONDS = 180

export function parseIdleSeconds(ioregOutput: string): number | null {
  const nanoseconds = /"HIDIdleTime"\s*=\s*(\d+)/.exec(ioregOutput)?.[1]
  return nanoseconds === undefined ? null : Math.floor(Number(nanoseconds) / 1e9)
}

// Both tick counts are 32-bit and wrap about every 50 days; the mask keeps their difference right.
const WINDOWS_IDLE = `
Add-Type -Namespace WillBot -Name Input -MemberDefinition @'
[StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
[DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
'@
$info = New-Object WillBot.Input+LASTINPUTINFO
$info.cbSize = 8
if (-not [WillBot.Input]::GetLastInputInfo([ref]$info)) { exit 1 }
$idle = ([long][Environment]::TickCount - [long]$info.dwTime) -band 0xFFFFFFFFL
[Math]::Floor($idle / 1000)`

export function parseWindowsIdle(output: string): number | null {
  return /^\d+$/.test(output.trim()) ? Number(output) : null
}

export async function idleSeconds(): Promise<number | null> {
  try {
    if (process.platform === 'win32') return parseWindowsIdle(await powershell(WINDOWS_IDLE))
    if (process.platform !== 'darwin') return null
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
