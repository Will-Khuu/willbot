import { z } from 'zod'
import { markStale } from '@/lib/agent'
import { currentHandbook } from '@/lib/handbook'
import { error, parseBody } from '@/lib/http'
import { listBots, readHandbookVersions, restoreHandbook, saveHandbook } from '@/lib/store'
import type { HandbookVersion } from '@/lib/types'

export const dynamic = 'force-dynamic'

function handbookResponse(versions: HandbookVersion[]): Response {
  return Response.json({ current: currentHandbook(versions), versions: [...versions].reverse() })
}

// Every employee's prompt carries the handbook, so each one reopens.
function markEveryoneStale(): void {
  for (const bot of listBots()) markStale(bot.id)
}

export async function GET() {
  return handbookResponse(readHandbookVersions())
}

const HandbookBody = z.object({
  howWeWork: z.string().trim().min(1).max(20000),
  aboutMe: z
    .array(
      z.object({
        date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        text: z.string().trim().min(1).max(500),
      }),
    )
    .max(300),
})

export async function PUT(req: Request) {
  const body = await parseBody(req, HandbookBody)
  if (body instanceof Response) return body
  const versions = saveHandbook(body, 'user')
  markEveryoneStale()
  return handbookResponse(versions)
}

const RestoreBody = z.object({ restore: z.number().int().positive() })

export async function POST(req: Request) {
  const body = await parseBody(req, RestoreBody)
  if (body instanceof Response) return body
  if (!readHandbookVersions().some((v) => v.version === body.restore)) return error(404, 'No such version.')
  const versions = restoreHandbook(body.restore)
  markEveryoneStale()
  return handbookResponse(versions)
}
