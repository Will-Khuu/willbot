import type { Handbook, HandbookVersion } from './types'

export const MAX_HANDBOOK_VERSIONS = 200

export const DEFAULT_HOW_WE_WORK = [
  "1. Restate real tasks first. Before multi-step work (a feature, a report, an application, a design), run the pstack:in-your-own-words skill: say back the goal, why the user wants it, what done looks like and what is out of scope, ask about anything unclear, then wait for the user's OK. Answer quick questions directly. In a routine run nobody can answer, so state your reading in one line and carry on.",
  '2. Work in poteto-mode. Load the pstack:poteto-mode skill and follow its process for the task. For code changes, work in william-mode: you make the design choices, Codex writes the code, and you review it.',
  '3. Prove it works. Before you say done, check the real result (run it, open it, read the actual value, check each source) rather than a proxy, and say what you checked.',
  '4. Learn from corrections. When the user corrects you or states a lasting preference, save it with the remember tool so it is not needed again.',
].join('\n')

export function currentHandbook(versions: HandbookVersion[]): Handbook {
  const last = versions.at(-1)
  return last ? { howWeWork: last.howWeWork, aboutMe: last.aboutMe } : { howWeWork: DEFAULT_HOW_WE_WORK, aboutMe: [] }
}

function sameHandbook(a: Handbook, b: Handbook): boolean {
  return (
    a.howWeWork.trim() === b.howWeWork.trim() &&
    a.aboutMe.length === b.aboutMe.length &&
    a.aboutMe.every((e, i) => e.text === b.aboutMe[i]!.text && e.date === b.aboutMe[i]!.date)
  )
}

// An unchanged handbook adds no version, so a repeated save is a no-op.
export function addVersion(versions: HandbookVersion[], next: Handbook, by: string, at: Date, restoredFrom?: number): HandbookVersion[] {
  if (sameHandbook(next, currentHandbook(versions))) return versions
  const version: HandbookVersion = {
    version: (versions.at(-1)?.version ?? 0) + 1,
    savedAt: at.toISOString(),
    by,
    howWeWork: next.howWeWork,
    aboutMe: next.aboutMe,
    ...(restoredFrom === undefined ? {} : { restoredFrom }),
  }
  return [...versions, version].slice(-MAX_HANDBOOK_VERSIONS)
}

export function restoreVersion(versions: HandbookVersion[], version: number, at: Date): HandbookVersion[] {
  const old = versions.find((v) => v.version === version)
  if (!old) throw new Error('No such version')
  return addVersion(versions, { howWeWork: old.howWeWork, aboutMe: old.aboutMe }, 'user', at, version)
}

export function handbookPrompt(h: Handbook, userName: string): string[] {
  return [
    'Team handbook, written by the user. Every employee follows it:',
    '',
    '## How we work',
    ...h.howWeWork.trim().split('\n'),
    '',
    `## About ${userName}`,
    ...(h.aboutMe.length ? h.aboutMe.map((e) => `- ${e.text}`) : ['(nothing saved yet)']),
  ]
}
