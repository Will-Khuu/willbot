import { cardOf, listCatalog } from '@/lib/marketplace'
import { listBots } from '@/lib/store'

export const dynamic = 'force-dynamic'

export function GET() {
  const bots = listBots()
  return Response.json(listCatalog().filter((e) => e.listed).map((e) => cardOf(e, bots)))
}
