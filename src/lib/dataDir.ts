import path from 'node:path'

// Where chats, memory, settings and employees' folders live. The background
// service sets WILLBOT_DATA; without it (npm run dev, tests) it is data/ in the
// current folder, so a second checkout never touches live data.
export function resolveDataDir(configured: string | undefined, cwd: string): string {
  if (!configured) return `${cwd}${path.sep}data`
  // The service's working folder changes with each version, so a relative path
  // would silently start an empty will-bot.
  if (!path.isAbsolute(configured)) throw new Error(`WILLBOT_DATA must be an absolute path, got "${configured}"`)
  return configured
}

const DATA_DIR = resolveDataDir(process.env.WILLBOT_DATA, process.cwd())

// Turbopack's build treats path.join and path.resolve as file references and walks
// every folder they could name, following symlinks. A symlink in an employee's
// folder that points outside the project then crashes the build. Plain string
// joins keep the data folder out of the build.
export const dataPath = (...parts: string[]): string => [DATA_DIR, ...parts].join(path.sep)
