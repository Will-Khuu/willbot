import { z } from 'zod'
import { decideRun, readDraft, releasedDraft, stopRun, TaskError } from '@/lib/engine'
import { error, parseBody, type IdParams } from '@/lib/http'
import { HUMAN_DECISIONS } from '@/lib/runs'
import { traceOf } from '@/lib/runStore'
import { getBot } from '@/lib/store'
import { checkTrace } from '@/lib/trace'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: IdParams) {
  const trace = traceOf((await params).id)
  if (!trace) return error(404, 'No such task.')
  const draft = readDraft(releasedDraft(trace.run, trace.steps))
  return Response.json({ ...trace, draft: draft === false ? null : draft, problems: checkTrace(trace, (id, ref) => id === ref || getBot(id)?.template === ref) })
}

// Answering what a task asks and stopping one that still works are different
// things. An answer always names the question that was on screen.
const TaskBody = z.union([
  z.strictObject({ ask: z.string().min(1), decision: z.enum(HUMAN_DECISIONS), note: z.string().max(10_000) }),
  z.strictObject({ stop: z.literal(true) }),
])

export async function POST(req: Request, { params }: IdParams) {
  const body = await parseBody(req, TaskBody)
  if (body instanceof Response) return body
  try {
    const { id } = await params
    if ('stop' in body) stopRun(id)
    else decideRun(id, body.ask, body.decision, body.note, 'user')
    return Response.json({ ok: true })
  } catch (e) {
    if (e instanceof TaskError) return error(409, e.message)
    throw e
  }
}
