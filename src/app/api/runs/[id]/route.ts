import { z } from 'zod'
import { readArtifact } from '@/lib/artifacts'
import { decideRun, releasedDraft, TaskError } from '@/lib/engine'
import { error, parseBody, type IdParams } from '@/lib/http'
import { HUMAN_DECISIONS } from '@/lib/runs'
import { traceOf } from '@/lib/runStore'
import { getBot } from '@/lib/store'
import { checkTrace } from '@/lib/trace'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: IdParams) {
  const trace = traceOf((await params).id)
  if (!trace) return error(404, 'No such task.')
  const artifact = releasedDraft(trace.run, trace.steps)
  return Response.json({ ...trace, draft: artifact && readArtifact(artifact), problems: checkTrace(trace, (id, ref) => id === ref || getBot(id)?.template === ref) })
}

const DecisionBody = z.strictObject({ decision: z.enum(HUMAN_DECISIONS), note: z.string().max(10_000), step: z.string().optional() })

export async function POST(req: Request, { params }: IdParams) {
  const body = await parseBody(req, DecisionBody)
  if (body instanceof Response) return body
  try {
    decideRun((await params).id, body.decision, body.note, 'user', body.step)
    return Response.json({ ok: true })
  } catch (e) {
    if (e instanceof TaskError) return error(409, e.message)
    throw e
  }
}
