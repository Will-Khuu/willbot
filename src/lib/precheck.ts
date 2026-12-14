import { spawn } from 'node:child_process'
import { sdkEnv } from './env'
import type { Precheck } from './routines'

export type PrecheckResult = { verdict: 'pass' | 'skip' | 'error'; detail: string | null }

const OUTPUT_BYTES = 16 * 1024

export async function runPrecheck(
  p: Precheck,
  cwd: string,
  options: { timeoutMs?: number } = {},
): Promise<PrecheckResult> {
  try {
    return await new Promise<PrecheckResult>((resolve) => {
      const child = spawn('/bin/sh', ['-c', p.command], {
        cwd,
        // Next requires NODE_ENV in ProcessEnv, but shell commands must not inherit it.
        env: sdkEnv() as NodeJS.ProcessEnv,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let tail = Buffer.alloc(0)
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
      const collect = (chunk: Buffer) => {
        if (chunk.length >= OUTPUT_BYTES) {
          tail = Buffer.from(chunk.subarray(-OUTPUT_BYTES))
          return
        }
        const start = Math.max(0, tail.length + chunk.length - OUTPUT_BYTES)
        tail = Buffer.concat([tail.subarray(start), chunk])
      }
      child.stdout.on('data', collect)
      child.stderr.on('data', collect)
      const timer = setTimeout(() => {
        if (child.pid !== undefined) {
          try {
            process.kill(-child.pid, 'SIGKILL')
          } catch (e) {
            const exited = e instanceof Error && 'code' in e && e.code === 'ESRCH'
            if (!exited) console.error('will-bot: failed to kill precheck process group', e)
          }
        }
        finish({ verdict: 'error', detail: detail(`Timed out after ${p.timeoutSec}s.`) })
      }, options.timeoutMs ?? p.timeoutSec * 1000)
      child.on('error', (e) => {
        finish({ verdict: 'error', detail: `Couldn't run the precheck: ${e.message}` })
      })
      child.on('exit', (code, signal) => {
        if (settled) return
        clearTimeout(timer)
        const complete = () => {
          if (code === 0) {
            finish({ verdict: 'pass', detail: null })
            return
          }
          const failed = signal !== null || code === 126 || code === 127
          const reason = signal === null ? `Exit code ${code}.` : `Killed by ${signal}.`
          finish({ verdict: failed ? 'error' : 'skip', detail: detail(reason) })
        }
        const drained = () => {
          const ended = child.stdout.readableEnded && child.stderr.readableEnded
          if (ended) complete()
        }
        drainTimer = setTimeout(complete, 200)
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
