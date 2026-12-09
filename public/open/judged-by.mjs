// Who decided a result's merit, said once beside the result. The proof checkers decide that a proof
// is correct; GenLayer validators judge whether it advances the problem. The link is the result's
// own record page, which holds their decision and its Studio transaction. A result with no record
// on a ledger gets no line.
// `base` is where the research app lives as seen from the page: "/" on pnp.fun, and the path the
// build gave the page's other app links on ethpq.org, for a panel redrawn in the browser.
const record = /^pr-[1-9][0-9]*-[0-9a-f]{12}-[0-9a-f]{12}$/, trackId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/, appBase = /^(?:https:\/\/[a-z0-9.-]+)?(?:\/|(?:\.\.\/)*)(?:app\/)?$/;
export function judgedByMarkup(track, id, base = '/') {
  if (typeof track !== 'string' || typeof id !== 'string' || !trackId.test(track) || !record.test(id)) return '';
  return `Judged by <a href="${typeof base === 'string' && base && appBase.test(base) ? base : '/'}#/contributions/${track}/${id}">GenLayer validators</a>`;
}

// A submission has been judged once GenLayer validators agreed a merit verdict on it, whether that
// credited or rejected it. A row still in review, or closed with no agreed verdict, has not. Track
// rows carry `hasVerdict`; a row of the first ledger is judged when its native record holds a verdict.
export function rowIsJudged(row, native) {
  return typeof row?.hasVerdict === 'boolean' ? row.hasVerdict : Boolean(native?.verdict);
}
