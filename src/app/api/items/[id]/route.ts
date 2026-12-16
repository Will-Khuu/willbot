import { error, parseBody, type IdParams } from '@/lib/http'
import { ItemPatchSchema } from '@/lib/items'
import { updateItem } from '@/lib/store'

const PatchItem = ItemPatchSchema.pick({ status: true, title: true, due: true }).strict()

export async function PATCH(req: Request, { params }: IdParams) {
  const { id } = await params
  const body = await parseBody(req, PatchItem)
  if (body instanceof Response) return body
  try {
    const updated = updateItem(id, body, 'user')
    return updated ? Response.json(updated) : error(404, 'No such item.')
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    console.error('will-bot: item update failed', cause)
    return error(400, message)
  }
}
