import { readChat } from '@/lib/store'
import { pendingDecisions } from '@/lib/runtime'

export const dynamic = 'force-dynamic'

export function GET() {
  return Response.json(pendingDecisions().map((decision) => {
    const card = readChat(decision.ownerId).items.find((item) => item.id === decision.id)
    const action = card?.kind === 'approval' ? card.action : 'Answer a question'
    return { ...decision, action }
  }))
}
