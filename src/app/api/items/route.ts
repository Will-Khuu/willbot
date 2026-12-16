import { isOpen } from '@/lib/items'
import { listBots, listItems } from '@/lib/store'

export const dynamic = 'force-dynamic'

export function GET() {
  const recent = Date.now() - 86_400_000
  const names = new Map(listBots().map((b) => [b.id, b.name]))
  const items = listItems().filter((i) => isOpen(i) || Date.parse(i.updatedAt) >= recent)
  return Response.json({ items: items.map((i) => ({ ...i, employee: names.get(i.botId) ?? i.botId })) })
}
