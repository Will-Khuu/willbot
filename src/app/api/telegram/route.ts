import { z } from 'zod'
import { error, parseBody } from '@/lib/http'
import { configureTelegram, telegramSettings } from '@/lib/telegram'
import { CARD_MODES } from '@/lib/telegramCore'

const Action = z.discriminatedUnion('action', [
  z.object({ action: z.literal('token'), token: z.string().trim().regex(/^\d+:[A-Za-z0-9_-]{20,200}$/, 'Enter a bot token from BotFather.') }),
  z.object({ action: z.literal('pair') }),
  z.object({ action: z.literal('unpair') }),
  z.object({ action: z.literal('detail'), on: z.boolean() }),
  z.object({ action: z.literal('cards'), mode: z.enum(CARD_MODES) }),
  z.object({ action: z.literal('forget') }),
])

export function GET() {
  try { return Response.json(telegramSettings(), { headers: { 'cache-control': 'no-store' } }) }
  catch { return error(500, 'Could not read Telegram settings.') }
}

export async function POST(req: Request) {
  const body = await parseBody(req, Action)
  if (body instanceof Response) return body
  try { return Response.json(await configureTelegram(body), { headers: { 'cache-control': 'no-store' } }) }
  catch (cause) { return error(400, cause instanceof Error ? cause.message : 'Could not update Telegram settings.') }
}
