import { z } from 'zod'
import { routineStretches } from '@/lib/health'
import { error, findBot, parseBody } from '@/lib/http'
import { keepingAwake } from '@/lib/keepAwake'
import { RoutineInputSchema } from '@/lib/routines'
import { resultOf } from '@/lib/routineResults'
import { askedFor } from '@/lib/runStore'
import { chatState } from '@/lib/runtime'
import { ensureScheduler } from '@/lib/scheduler'
import { createRoutine, readAllRunHistory, readRoutines, readTimeline } from '@/lib/store'

export const dynamic = 'force-dynamic'

// A chat that can't be read costs only the results, not the routines.
function chatOf(botId: string) {
  try {
    return readTimeline(botId)
  } catch (e) {
    console.error('will-bot: could not read a chat for its routine results', e)
    return []
  }
}

const CreateRoutine = RoutineInputSchema.extend({ botId: z.string() }).strict()

export function GET(req: Request) {
  ensureScheduler()
  const botId = new URL(req.url).searchParams.get('botId')
  if (!botId) return error(400, 'botId is required.')
  const bot = findBot(botId)
  if (bot instanceof Response) return bot
  const history = readAllRunHistory()
  const routines = readRoutines().filter((r) => r.botId === bot.id).map((r) => ({ ...r, runs: history[r.id] ?? [] }))
  const oldest = routines.flatMap((r) => r.runs.map((run) => run.at)).sort()[0]
  const stretches = oldest ? routineStretches(chatOf(bot.id)) : []
  const tasks = oldest ? askedFor(bot.id, oldest).map(({ status, reason, createdAt, brief }) => ({ status, reason, createdAt, goal: brief.goal })) : []
  const chat = chatState(bot.id)
  return Response.json({
    routines: routines.map((r) => ({ ...r, runs: r.runs.map((run) => ({ ...run, result: resultOf(r.id, run, stretches, tasks, chat) })) })),
    keepingAwake: keepingAwake(),
  })
}

export async function POST(req: Request) {
  ensureScheduler()
  const body = await parseBody(req, CreateRoutine)
  if (body instanceof Response) return body
  const bot = findBot(body.botId)
  if (bot instanceof Response) return bot
  return Response.json(createRoutine(bot.id, body), { status: 201 })
}
