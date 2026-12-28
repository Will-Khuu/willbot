import { releasedDraft } from '@/lib/engine'
import { error, type IdParams } from '@/lib/http'
import { reportPage } from '@/lib/reports'
import { getRun, stepsOf } from '@/lib/runStore'

export const dynamic = 'force-dynamic'

// The finished report as an interactive page. The sandbox gives it an origin of
// its own, so nothing in it can reach will-bot or read its data.
export async function GET(_req: Request, { params }: IdParams) {
  const run = getRun((await params).id)
  const draft = run?.status === 'succeeded' ? releasedDraft(run, stepsOf(run.id)) : null
  const page = run && draft && reportPage(run, draft)
  if (!page) return error(404, 'There is no such report.')
  return new Response(page, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': "sandbox allow-scripts allow-downloads; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
      'cache-control': 'private, no-store',
    },
  })
}
