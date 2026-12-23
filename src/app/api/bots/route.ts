import { ensureScheduler } from '@/lib/scheduler'
import { botViews } from '@/lib/views'

export const dynamic = 'force-dynamic'

// No POST: employees join only through the marketplace's hire route.
export function GET() {
  ensureScheduler()
  return Response.json(botViews())
}
