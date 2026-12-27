// How a tracked task of a live test ended, so a draft that somebody accepted is
// never counted as one that passed.
export const ENDINGS = ['passed by itself', 'accepted by a person', 'did not pass']

export function endedAs(run, openFailures) {
  if (run.status !== 'succeeded') return ENDINGS[2]
  return run.reason === 'accepted' || openFailures.length > 0 ? ENDINGS[1] : ENDINGS[0]
}

export const tally = (endings) => ENDINGS.map((e) => `${endings.filter((x) => x === e).length} ${e}`).join(', ')

// How the first draft did, whatever became of the task later.
export function firstDraftWords(first) {
  if (!first) return 'no first draft was judged'
  const failed = [...new Set(first.verdicts.filter((v) => !v.pass).map((v) => v.id))].join(', ')
  if (first.complete) return first.passed ? 'passed' : [failed && `failed ${failed}`, first.problems.join(' ')].filter(Boolean).join('; ')
  return `not fully checked, ${first.problems.length ? `the review was invalid: ${first.problems.join(' ')}` : 'a check or review never ended'}${failed && `; failed ${failed}`}`
}

// Points come only from first drafts that went through every check, so half a check never looks like a full score.
export function firstDraftTotals(firsts) {
  const judged = firsts.filter((f) => f?.complete)
  const verdicts = judged.flatMap((f) => f.verdicts)
  const left = firsts.length - judged.length
  return `First drafts passed ${judged.filter((f) => f.passed).length}/${firsts.length}${left ? `, ${left} not fully checked` : ''}. `
    + (judged.length ? `${verdicts.reduce((n, v) => n + v.score, 0)}/${verdicts.length * 3} points in the ${judged.length} fully checked.` : 'No points, because none was fully checked.')
}
