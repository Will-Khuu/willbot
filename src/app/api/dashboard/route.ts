import { readDashboard } from '@/lib/dashboardData'
import { error } from '@/lib/http'

export const dynamic = 'force-dynamic'

export function GET() {
  try {
    return Response.json(readDashboard())
  } catch (e) {
    console.error('will-bot: could not read the dashboard', e)
    return error(500, "Couldn't read the dashboard.")
  }
}
