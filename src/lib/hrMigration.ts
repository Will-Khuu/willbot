import { CHECKUP_PROMPT, EGG_JOB, HR_ID, SHIPPED_EGG_JOBS } from './hr'
import { newRoutine } from './routines'
import { getBot, hasTeam, holdSchedulerLock, isMigrated, markMigrated, readRoutines, saveRoutines, updateBot, upsertChatItem } from './store'

const ROUTINE_ID = 'hr-weekly-checkup'

const MOVED =
  "hey, new job. i'm hr now, so i don't hire anymore. use the + button at the top of the sidebar to hire from the marketplace.\n\n"
  + "every monday at 9 i check on everyone, and i only write if something's off. it's in my routines if you want to move it or turn it off. "
  + "or just ask me how the team's doing.\n\ni only look and suggest. changing anyone is up to you."
const KEPT_JOB =
  `\n\nyou wrote my job text yourself, so i left it alone. if you'd rather use the new one, paste this into my job:\n\n> ${EGG_JOB}`

let done = false

// Moves an install to Dr Egg as HR, once. Every step can be repeated, and the
// mark comes last, so stopping partway is safe. Only the process that runs
// routines may call it.
export function moveToHr(now: Date = new Date()): void {
  if (done) return
  if (isMigrated('hr')) {
    done = true
    return
  }
  const existing = hasTeam()
  const egg = getBot(HR_ID)
  if (egg) {
    const shipped = SHIPPED_EGG_JOBS.includes(egg.job)
    if (shipped) updateBot(HR_ID, { job: EGG_JOB })
    const routines = readRoutines()
    if (!routines.some((r) => r.id === ROUTINE_ID)) {
      const input = { name: 'Weekly checkup', prompt: CHECKUP_PROMPT, schedule: { kind: 'weekly' as const, day: 1 as const, time: '09:00' }, precheck: null }
      saveRoutines([...routines, { ...newRoutine(ROUTINE_ID, HR_ID, input, now), check: 'team-health' }])
    }
    if (existing) {
      const kept = !shipped && egg.job !== EGG_JOB
      upsertChatItem(HR_ID, { kind: 'assistant', id: 'hr-moved', botId: HR_ID, text: kept ? MOVED + KEPT_JOB : MOVED, at: now.toISOString() })
    }
  }
  markMigrated('hr', now)
  done = true
}

// At server start. If another server still runs the routines, the scheduler
// tries again once this one takes over.
export function startHr(): void {
  try {
    if (holdSchedulerLock()) moveToHr()
  } catch (e) {
    console.error('will-bot: could not move Dr Egg to HR; will try again', e)
  }
}
