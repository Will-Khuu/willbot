import { z } from 'zod'
import { switchChat } from '@/lib/agent'
import { error, findBot, parseBody, type IdParams } from '@/lib/http'
import { pastChats } from '@/lib/store'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: IdParams) {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  return Response.json(pastChats(bot.id))
}

// The past chat to open, or null for a new one.
const Switch = z.object({ open: z.string().nullable() }).strict()

export async function POST(req: Request, { params }: IdParams) {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  const body = await parseBody(req, Switch)
  if (body instanceof Response) return body
  const result = switchChat(bot.id, body.open)
  return result.ok ? Response.json({ ok: true }) : error(result.status, result.error)
}
