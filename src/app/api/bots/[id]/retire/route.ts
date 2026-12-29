import { error, findBot, type IdParams } from '@/lib/http'
import { dutiesOf } from '@/lib/retire'

export const dynamic = 'force-dynamic'

// What the employee still has open, to look at before retiring it. DELETE on the employee does it.
export async function GET(_req: Request, { params }: IdParams) {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  if (bot.builtin === 'chief') return error(400, "The Chief of Staff can't be retired.")
  return Response.json(dutiesOf(bot.id))
}
