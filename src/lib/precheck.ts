import { execFile, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { sdkEnv } from './env'
import type { Precheck } from './routines'
import { gitFolder } from './windows'

export type PrecheckResult =
  | { verdict: 'pass'; detail: null; stdout: string; stdoutHash: string; stdoutTruncated: boolean }
  | { verdict: 'skip'; detail: string | null; stdout: string; stdoutHash: string; stdoutTruncated: boolean }
  | { verdict: 'error'; detail: string | null }

const OUTPUT_BYTES = 16 * 1024

export const BACKGROUND_OUTPUT =
  "A background process kept the command's output open, so its output can't be compared. Send background work's output elsewhere, for example `job >/dev/null 2>&1 &`."

// Checks are written for sh, which on Windows comes with Git.
function shell(): string {
  if (process.platform !== 'win32') return '/bin/sh'
  const git = gitFolder()
  if (!git) throw new Error('Git for Windows is not installed.')
  return `${git}\\bin\\sh.exe`
}

// Git's shell starts its own tools (sleep, cat, another sh) through a process
// that exits at once, so taskkill /T can't find them from the shell. They keep
// the shell's environment, so this finds the groups holding the mark in $0 and
// stops every process in them. It looks again for any started meanwhile.
const KILL_MARKED = `
for round in 1 2 3 4 5; do
  groups=' '
  for file in $(grep -slzxF -e "$0" /proc/[0-9]*/environ); do
    read -r group < "\${file%environ}pgid" && groups="$groups$group "
  done 2>/dev/null
  set --
  for dir in /proc/[0-9]*; do
    read -r group < "$dir/pgid" && read -r winpid < "$dir/winpid" || continue
    case $groups in *" $group "*) set -- "$@" /pid "$winpid" ;; esac
  done 2>/dev/null
  [ $# = 0 ] && exit 0
  MSYS_NO_PATHCONV=1 taskkill /T /F "$@" >/dev/null 2>&1
done
echo 'some processes are still running' >&2
exit 1`

function killTree(pid: number, mark: string): void {
  const failed = (e: unknown) => console.error('will-bot: failed to kill precheck process group', e)
  if (process.platform === 'win32') {
    execFile(shell(), ['-c', KILL_MARKED, mark], { windowsHide: true }, (e) => {
      if (e) failed(e)
      // 128: it had already exited.
      execFile('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true }, (e) => e && e.code !== 128 && failed(e))
    })
    return
  }
  try {
    process.kill(-pid, 'SIGKILL')
  } catch (e) {
    const exited = e instanceof Error && 'code' in e && e.code === 'ESRCH'
    if (!exited) failed(e)
  }
}

export async function runPrecheck(
  p: Precheck,
  cwd: string,
  options: { timeoutMs?: number } = {},
): Promise<PrecheckResult> {
  try {
    return await new Promise<PrecheckResult>((resolve) => {
      const id = randomUUID()
      const child = spawn(shell(), ['-c', p.command], {
        cwd,
        // Next requires NODE_ENV in ProcessEnv, but shell commands must not inherit it.
        env: { ...(sdkEnv() as NodeJS.ProcessEnv), WILLBOT_PRECHECK: id },
        // Its own group, so a timeout can stop everything it started. Windows
        // stops the tree instead, and a detached process there opens windows.
        detached: process.platform !== 'win32',
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let tail: Buffer = Buffer.alloc(0)
      let stdout: Buffer = Buffer.alloc(0)
      const stdoutHash = createHash('sha256')
      let stdoutTruncated = false
      let settled = false
      let drainTimer: ReturnType<typeof setTimeout> | undefined
      const finish = (result: PrecheckResult) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        clearTimeout(drainTimer)
        child.stdout.destroy()
        child.stderr.destroy()
        resolve(result)
      }
      const detail = (reason: string) => {
        const output = tail.toString('utf8').trim().slice(-500)
        return output ? `${reason}\n${output}` : reason
      }
      const append = (buffer: Buffer, chunk: Buffer): Buffer => {
        if (chunk.length >= OUTPUT_BYTES) {
          return Buffer.from(chunk.subarray(-OUTPUT_BYTES))
        }
        const start = Math.max(0, buffer.length + chunk.length - OUTPUT_BYTES)
        return Buffer.concat([buffer.subarray(start), chunk])
      }
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutHash.update(chunk)
        stdoutTruncated ||= stdout.length + chunk.length > OUTPUT_BYTES
        stdout = append(stdout, chunk)
        tail = append(tail, chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        tail = append(tail, chunk)
      })
      const timer = setTimeout(() => {
        if (child.pid !== undefined) killTree(child.pid, `WILLBOT_PRECHECK=${id}`)
        finish({ verdict: 'error', detail: detail(`Timed out after ${p.timeoutSec}s.`) })
      }, options.timeoutMs ?? p.timeoutSec * 1000)
      child.on('error', (e) => {
        finish({ verdict: 'error', detail: `Couldn't run the precheck: ${e.message}` })
      })
      child.on('exit', (code, signal) => {
        if (settled) return
        clearTimeout(timer)
        const complete = (outputOpen = false) => {
          if (settled) return
          // The output was cut at a different point on each run, so a watch would see changes that aren't there.
          if (outputOpen && p.mode === 'watch') {
            finish({ verdict: 'error', detail: BACKGROUND_OUTPUT })
            return
          }
          const failed = signal !== null || code === 126 || code === 127
          const reason = signal === null ? `Exit code ${code}.` : `Killed by ${signal}.`
          if (failed) {
            finish({ verdict: 'error', detail: detail(reason) })
            return
          }
          if (stdoutTruncated) {
            const newline = stdout.indexOf(10)
            const dropLine = newline !== -1 && newline < stdout.length - 1
            let start = dropLine ? newline + 1 : 0
            // One long line has no line to drop: skip only a partial UTF-8 character.
            while (!dropLine && start < stdout.length && (stdout[start]! & 0xc0) === 0x80) start++
            stdout = stdout.subarray(start)
          }
          const output = { stdout: stdout.toString('utf8'), stdoutHash: stdoutHash.digest('hex'), stdoutTruncated }
          finish(code === 0
            ? { verdict: 'pass', detail: null, ...output }
            : { verdict: 'skip', detail: detail(reason), ...output })
        }
        const drained = () => {
          const ended = child.stdout.readableEnded && child.stderr.readableEnded
          if (ended) complete()
        }
        drainTimer = setTimeout(() => complete(true), 200)
        child.stdout.once('end', drained)
        child.stderr.once('end', drained)
        drained()
      })
    })
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    return { verdict: 'error', detail: `Couldn't run the precheck: ${message}` }
  }
}
