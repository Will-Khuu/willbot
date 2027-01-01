import { isRetired } from '@/lib/employee'
import { isRunning, runEvals } from '@/lib/evalRunner'
import { error, findBot, type BotParams } from '@/lib/http'
import { readEvals } from '@/lib/store'

export const dynamic = 'force-dynamic'

// Starts the run and answers at once; the panel polls GET for progress.
export async function POST(_req: Request, { params }: BotParams) {
  const bot = findBot((await params).botId)
  if (bot instanceof Response) return bot
  if (isRetired(bot)) return error(409, `${bot.name} is retired. Restore it first.`)
  if (bot.drive) return error(409, `${bot.name} works only in its own chat, so it has no tests.`)
  if (isRunning(bot.id)) return error(409, 'Tests are already running.')
  if (readEvals(bot.id).tests.length === 0) return error(400, 'Add a test first.')
  runEvals(bot.id).catch((e) => console.error(`will-bot: test run for ${bot.id} failed`, e))
  return Response.json({ ok: true })
}
