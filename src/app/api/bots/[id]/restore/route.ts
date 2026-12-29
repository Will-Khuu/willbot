import { TaskError } from '@/lib/engine'
import { error, findBot, type IdParams } from '@/lib/http'
import { restore } from '@/lib/retire'

export async function POST(_req: Request, { params }: IdParams) {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  try {
    restore(bot.id)
    return Response.json({ ok: true })
  } catch (e) {
    if (e instanceof TaskError) return error(409, e.message)
    throw e
  }
}
