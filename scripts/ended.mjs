// How a tracked task of a live test ended, so a draft that somebody accepted is
// never counted as one that passed.
export const ENDINGS = ['passed by itself', 'accepted by a person', 'did not pass']

export function endedAs(run, openFailures) {
  if (run.status !== 'succeeded') return ENDINGS[2]
  return run.reason === 'accepted' || openFailures.length > 0 ? ENDINGS[1] : ENDINGS[0]
}

export const tally = (endings) => ENDINGS.map((e) => `${endings.filter((x) => x === e).length} ${e}`).join(', ')
