import { z } from 'zod'
import { TaskError } from '@/lib/engine'
import { error, parseBody, type IdParams } from '@/lib/http'
import { dismissSuggestion, startSuggestion } from '@/lib/improver'

const Body = z.strictObject({ action: z.enum(['start', 'dismiss']) })

export async function POST(req: Request, { params }: IdParams) {
  const body = await parseBody(req, Body)
  if (body instanceof Response) return body
  try {
    const act = body.action === 'start' ? startSuggestion : dismissSuggestion
    act((await params).id)
    return Response.json({ ok: true })
  } catch (e) {
    if (e instanceof TaskError) return error(409, e.message)
    throw e
  }
}
