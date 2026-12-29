import { z } from 'zod'
import { TaskError } from '@/lib/engine'
import { error, findBot, parseBody, type IdParams } from '@/lib/http'
import { purge, purgePreview } from '@/lib/retire'

export const dynamic = 'force-dynamic'

async function answer(params: IdParams['params'], act: (id: string) => Response): Promise<Response> {
  const bot = findBot((await params).id)
  if (bot instanceof Response) return bot
  try {
    return act(bot.id)
  } catch (e) {
    if (e instanceof TaskError) return error(409, e.message)
    throw e
  }
}

export function GET(_req: Request, { params }: IdParams) {
  return answer(params, (id) => Response.json(purgePreview(id)))
}

// preview is the id of the preview that was on screen.
const Purge = z.strictObject({ preview: z.string().min(1) })

export async function POST(req: Request, { params }: IdParams) {
  const body = await parseBody(req, Purge)
  if (body instanceof Response) return body
  return answer(params, (id) => {
    purge(id, body.preview)
    return new Response(null, { status: 204 })
  })
}
