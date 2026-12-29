import { isOpen } from '@/lib/items'
import { ownItems, taskAsks } from '@/lib/asks'
import { getBot } from '@/lib/store'

export const dynamic = 'force-dynamic'

export function GET() {
  const recent = Date.now() - 86_400_000
  const name = (id: string) => getBot(id)?.name ?? 'a deleted employee'
  const items = ownItems().filter((i) => isOpen(i) || Date.parse(i.updatedAt) >= recent)
  return Response.json({
    items: items.map((i) => ({ ...i, employee: name(i.botId) })),
    tasks: taskAsks().map((a) => ({ runId: a.runId, botId: a.ownerId, title: a.title, employee: name(a.ownerId) })),
  })
}
