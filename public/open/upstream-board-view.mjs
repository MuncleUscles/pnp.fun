// The leaderboard page's upstream board: contributors ranked by results that the maintainers of the
// target code merged or acted on. The build writes upstream-board.json; these check it before the page draws it.
import {initiativeScope} from './problem-directory.mjs';
import {initiativeIds} from './initiative-activity.mjs';

const login = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const count = value => Number.isSafeInteger(value) && value > 0;

// The board, or null when the file is missing, malformed or has no usable rows.
export function readUpstreamBoard(json) {
 if (!json || typeof json !== 'object' || json.version !== 1 || !Array.isArray(json.rows)) return null;
 const rows = json.rows.filter(row => row && typeof row === 'object' && typeof row.github === 'string' && login.test(row.github) && count(row.rank) && count(row.results))
  .map(({rank, github, results}) => ({rank, github, results}));
 if (!rows.length) return null;
 const asOf = typeof json.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(json.asOf) && !Number.isNaN(Date.parse(json.asOf + 'T00:00:00Z')) ? json.asOf : null;
 return {asOf, rows, results: count(json.results) ? json.results : null, register: registerUrl(json.register)};
}

function registerUrl(value) {
 if (typeof value !== 'string') return null;
 try {
  const url = new URL(value);
  return url.protocol === 'https:' && ['ethpq.org', 'pnp.fun'].includes(url.hostname) && !url.username && !url.password && !url.port ? url.href : null;
 } catch { return null; }
}

// The register covers the Ethereum post-quantum tracks only.
export const showsUpstreamBoard = selected => selected === 'all' || selected === initiativeScope || initiativeIds.includes(selected);

export const upstreamAsOf = asOf => new Date(asOf + 'T00:00:00Z').toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'});
