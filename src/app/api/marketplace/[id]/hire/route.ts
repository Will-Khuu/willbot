import { markChiefStale, markStale } from '@/lib/agent'
import { HireError, hireFromCatalog } from '@/lib/hire'
import { error, type IdParams } from '@/lib/http'

// The click on Hire is the user's approval, so there is no card. proxy.ts
// refuses requests from other sites.
export async function POST(_req: Request, { params }: IdParams) {
  try {
    const { bot, relinked } = hireFromCatalog((await params).id)
    for (const id of relinked) markStale(id)
    markChiefStale()
    return Response.json(bot, { status: 201 })
  } catch (e) {
    if (e instanceof HireError) return error(e.status, e.message)
    throw e
  }
}
