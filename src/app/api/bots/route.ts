import { z } from 'zod'
import { parseBody } from '@/lib/http'
import { ensureScheduler } from '@/lib/scheduler'
import { reorderBots } from '@/lib/store'
import { MAX_BOTS } from '@/lib/types'
import { botViews } from '@/lib/views'

export const dynamic = 'force-dynamic'

// No POST: employees join only through the marketplace's hire route.
export function GET() {
  ensureScheduler()
  return Response.json(botViews())
}

const Order = z.object({ order: z.array(z.string()).max(MAX_BOTS) }).strict()

// The order of the list, which the user drags employees into.
export async function PATCH(req: Request) {
  const body = await parseBody(req, Order)
  if (body instanceof Response) return body
  reorderBots(body.order)
  return Response.json(botViews())
}
