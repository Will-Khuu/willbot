import { findBot } from '@/lib/http'
import { improvementsState } from '@/lib/improver'

export const dynamic = 'force-dynamic'

export async function GET(req: Request) {
  const bot = findBot(new URL(req.url).searchParams.get('botId') ?? '')
  return bot instanceof Response ? bot : Response.json(improvementsState(bot))
}
