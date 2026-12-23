import fs from 'node:fs'
import { error, type IdParams } from '@/lib/http'
import { entryOf } from '@/lib/marketplace'

export const dynamic = 'force-dynamic'

export async function GET(_req: Request, { params }: IdParams) {
  const entry = entryOf({ template: (await params).id })
  if (!entry?.hasAvatar) return error(404, 'No picture.')
  return new Response(fs.readFileSync(`${entry.dir}/avatar.png`), {
    headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=3600' },
  })
}
