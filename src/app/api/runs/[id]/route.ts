import { z } from 'zod'
import { readArtifact } from '@/lib/artifacts'
import { decideRun, TaskError } from '@/lib/engine'
import { error, parseBody, type IdParams } from '@/lib/http'
import { HUMAN_DECISIONS } from '@/lib/runs'
import { traceOf } from '@/lib/runStore'
import { getBot } from '@/lib/store'
import { checkTrace } from '@/lib/trace'
import { latestArtifact } from '@/lib/workflow'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: IdParams) {
  const trace = traceOf((await params).id)
  if (!trace) return error(404, 'No such task.')
  const artifact = latestArtifact(trace.steps)
  return Response.json({ ...trace, draft: artifact && readArtifact(artifact), problems: checkTrace(trace, (id, ref) => id === ref || getBot(id)?.template === ref) })
}

const DecisionBody = z.strictObject({ decision: z.enum(HUMAN_DECISIONS), note: z.string().max(10_000) })

export async function POST(req: Request, { params }: IdParams) {
  const body = await parseBody(req, DecisionBody)
  if (body instanceof Response) return body
  try {
    decideRun((await params).id, body.decision, body.note, 'user')
    return Response.json({ ok: true })
  } catch (e) {
    if (e instanceof TaskError) return error(409, e.message)
    throw e
  }
}
