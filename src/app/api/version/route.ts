import fs from 'node:fs'
import path from 'node:path'
import pkg from '../../../../package.json'
import { notesFor } from '@/lib/changelog'
import { isRunning } from '@/lib/evalRunner'
import { botViews } from '@/lib/views'

export const dynamic = 'force-dynamic'

function changelog(): string {
  try {
    return fs.readFileSync(path.join(process.cwd(), 'CHANGELOG.md'), 'utf8')
  } catch {
    return ''
  }
}

// scripts/installed.sh reads `release` (the folder this server runs from) to
// know a new version is up, and waits for `busy` to be false before switching.
export function GET() {
  const busy = botViews().some((b) => b.status === 'working' || b.status === 'needs_approval' || isRunning(b.id))
  return Response.json({ version: pkg.version, notes: notesFor(changelog(), pkg.version), release: path.basename(process.cwd()), busy })
}
