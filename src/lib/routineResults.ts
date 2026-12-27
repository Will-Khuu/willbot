import type { Stretch } from './health'
import type { RoutineRun } from './routines'
import { isOver, REASON_WORDS, type Run } from './runs'
import { runKey } from './health'

// Whether what a routine set off got done, from the employee's chat and the
// tracked tasks it gave out in that turn. Nothing extra is saved for it.

export const RESULT_STATES = ['working', 'needs_you', 'done', 'failed', 'stopped', 'unknown'] as const
export type RoutineResult = { state: (typeof RESULT_STATES)[number]; text: string }

export type ChatState = 'idle' | 'working' | 'asking'
type Task = Pick<Run, 'status' | 'reason' | 'createdAt'> & { goal: string }

const short = (text: string, max = 200) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

// tasks: the tracked tasks the employee asked for. chat: what its session does now.
export function resultOf(routineId: string, run: RoutineRun, stretches: readonly Stretch[], tasks: readonly Task[], chat: ChatState): RoutineResult | null {
  if (run.outcome !== 'ran') return null
  const stretch = stretches.find((s) => s.runs.has(runKey(routineId, run.at)))
  if (!stretch) return { state: 'unknown', text: 'Sent. Its chat is gone, so the result is not known.' }
  if (stretch.open && chat === 'asking') return { state: 'needs_you', text: 'Waiting for your answer on a card' }
  if (stretch.open && chat === 'working') return { state: 'working', text: 'Working' }
  if (stretch.failed) return { state: 'failed', text: `Failed: ${short(stretch.errors.at(-1)!.text)}` }

  const mine = tasks.filter((t) => t.createdAt >= stretch.from && (stretch.until === null || t.createdAt < stretch.until))
  const about = (t: Task) => `${short(t.goal, 100)}`
  const waiting = mine.find((t) => t.status === 'waiting_human')
  if (waiting) return { state: 'needs_you', text: `Its task needs you: ${about(waiting)}` }
  const open = mine.filter((t) => !isOver(t.status))
  if (open.length) return { state: 'working', text: open.length === 1 ? `Its task is under way: ${about(open[0]!)}` : `${open.length} of its tasks are under way` }
  const bad = mine.find((t) => t.status !== 'succeeded')
  if (bad) return { state: 'failed', text: `Its task ${bad.status === 'cancelled' ? 'was cancelled' : 'failed'}.${bad.status === 'failed' && bad.reason ? ` ${REASON_WORDS[bad.reason]}` : ''} Task: ${about(bad)}` }
  // A turn ends with an answer. Without one it was stopped, or will-bot closed.
  if (!stretch.replied && !stretch.open) return { state: 'unknown', text: 'Sent. Another message came in before it answered, so the result is not known.' }
  if (!stretch.replied) return { state: 'stopped', text: 'Stopped before it finished' }
  return { state: 'done', text: mine.length ? `Finished, with ${mine.length === 1 ? 'its task' : `all ${mine.length} tasks`} done` : 'Finished' }
}
