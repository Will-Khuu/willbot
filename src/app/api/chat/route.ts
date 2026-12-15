import { z } from 'zod'
import { sendUserMessage } from '@/lib/agent'
import { MAX_ATTACHMENTS } from '@/lib/context'
import { error, findBot, parseBody } from '@/lib/http'
import { EFFORTS, MODELS } from '@/lib/types'

export const dynamic = 'force-dynamic'

const SendMessage = z
  .object({
    botId: z.string(),
    message: z.string().trim().max(100_000),
    // Upload ids from POST /api/attachments.
    attachments: z.array(z.string()).max(MAX_ATTACHMENTS, `At most ${MAX_ATTACHMENTS} attachments per message.`).default([]),
    // A one-message model pick from the composer; absent means Auto.
    model: z.enum(MODELS).optional(),
    // The composer's effort level; null is the model's default, absent leaves it as is.
    effort: z.enum(EFFORTS).nullable().optional(),
  })
  .refine((b) => b.message || b.attachments.length, 'Type a message or attach a file.')

// Replies arrive on GET /api/chats/[id]/stream.
export async function POST(req: Request) {
  const body = await parseBody(req, SendMessage)
  if (body instanceof Response) return body
  const bot = findBot(body.botId)
  if (bot instanceof Response) return bot
  const result = await sendUserMessage(bot, body.message, body.attachments, body.model ?? null, body.effort)
  if (!result.ok) return error(result.status, result.error)
  return Response.json({ ok: true }, { status: 202 })
}
