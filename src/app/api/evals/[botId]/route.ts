import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { addTest, removeTest } from '@/lib/evals'
import { evalsState } from '@/lib/evalRunner'
import { listPlaybooks } from '@/lib/skill'
import { error, findBot, parseBody, type BotParams } from '@/lib/http'
import { updateEvals } from '@/lib/store'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: BotParams) {
  const bot = findBot((await params).botId)
  if (bot instanceof Response) return bot
  return Response.json(evalsState(bot))
}

const TestBody = z.object({
  input: z.string().trim().min(1).max(4000),
  expectPlaybook: z.string().nullable(),
  lookFor: z.string().trim().min(1).max(500),
})

export async function POST(req: Request, { params }: BotParams) {
  const bot = findBot((await params).botId)
  if (bot instanceof Response) return bot
  const body = await parseBody(req, TestBody)
  if (body instanceof Response) return body
  if (body.expectPlaybook !== null && !listPlaybooks(bot).includes(body.expectPlaybook)) {
    return error(400, `No playbook named ${body.expectPlaybook}.`)
  }
  return Response.json(updateEvals(bot.id, (file) => addTest(file, body, randomUUID(), new Date())))
}

export async function DELETE(req: Request, { params }: BotParams) {
  const bot = findBot((await params).botId)
  if (bot instanceof Response) return bot
  const testId = new URL(req.url).searchParams.get('testId')
  if (!testId) return error(400, 'Missing testId.')
  return Response.json(updateEvals(bot.id, (file) => removeTest(file, testId)))
}
