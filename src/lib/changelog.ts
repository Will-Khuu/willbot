// The bullets under `## <version>` in CHANGELOG.md, shown after an update as plain text.
export function notesFor(changelog: string, version: string): string[] {
  const lines = changelog.split('\n').map((l) => l.trim())
  const start = lines.indexOf(`## ${version}`)
  if (start === -1) return []
  const rest = lines.slice(start + 1)
  const end = rest.findIndex((l) => l.startsWith('## '))
  return (end === -1 ? rest : rest.slice(0, end)).filter((l) => l.startsWith('- ')).map((l) => l.slice(2).replaceAll('**', ''))
}
