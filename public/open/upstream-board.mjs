// The upstream leaderboard: contributors ranked by how many of their results changed the code they target.
// The build works it out from the upstream register and publishes it as upstream-board.json, which the
// leaderboard page draws. The home page shows its first places.

const login = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

// Who wrote each result: the results map's nodes, as `track#pr` to GitHub account.
export function resultAuthors(nodes) {
  return new Map((nodes ?? []).filter(node => login.test(node?.by ?? '') && typeof node.track === 'string' && Number.isSafeInteger(node.pr))
    .map(node => [`${node.track}#${node.pr}`, node.by]));
}

// `results` are the register's rows ({track, pr}); a result with no known author is left out of the ranks but
// still counted in `results`. Equal counts share a place, and the next place skips past them (1, 2, 2, 4).
export function upstreamBoard(results, authors, {asOf = '', register = ''} = {}) {
  const counts = new Map();
  for (const result of results ?? []) {
    const by = authors.get(`${result.track}#${Number(result.pr)}`);
    if (by) counts.set(by, (counts.get(by) ?? 0) + 1);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'en', {sensitivity:'base'}));
  const rows = ranked.map(([github, count]) => ({rank: 1 + ranked.findIndex(other => other[1] === count), github, results: count}));
  return {version: 1, asOf, register, results: (results ?? []).length, credited: rows.reduce((sum, row) => sum + row.results, 0), rows};
}

// The places to show in a short line: the first `places`, never cutting through a tie unless it would run past `most`.
export function leadingPlaces(board, places = 5, most = 7) {
  const rows = board?.rows ?? [];
  if (rows.length <= places) return rows;
  const cut = rows[places - 1].results, through = rows.filter(row => row.results >= cut);
  return through.length <= most ? through : rows.slice(0, places);
}
