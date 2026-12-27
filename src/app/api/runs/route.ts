import { findBot } from '@/lib/http'
import type { RunSummary } from '@/lib/runs'
import { runsOf } from '@/lib/runStore'
import { getBot } from '@/lib/store'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const bot = findBot(new URL(req.url).searchParams.get('botId') ?? '')
  if (bot instanceof Response) return bot
  const name = (id: string) => getBot(id)?.name ?? 'a deleted employee'
  return Response.json(runsOf(bot.id).map(({ id, status, reason, createdAt, deliveredPath, brief, employeeId, requesterId }): RunSummary => ({
    id, status, reason, createdAt, deliveredPath, goal: brief.goal, employee: name(employeeId), requester: requesterId && name(requesterId),
  })))
}
