import { z } from 'zod'
import { restartSession } from '@/lib/agent'
import { findBot, parseBody } from '@/lib/http'

const Restart = z.object({ botId: z.string() })

export async function POST(req: Request) {
  const body = await parseBody(req, Restart)
  if (body instanceof Response) return body
  const bot = findBot(body.botId)
  if (bot instanceof Response) return bot
  restartSession(bot.id)
  return Response.json({ ok: true })
}
