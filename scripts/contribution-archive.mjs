import {archiveRows} from '../public/open/contribution-pages.mjs';
import {readTrackPage} from '../public/open/problem-directory.mjs';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};

export async function collectContributionArchive(feeds, problems, readers, previous) {
  const tracks = {};
  for (const [id,summary] of Object.entries(feeds)) {
    const cached = archiveRows(previous,id);
    const previousRows = new Map(cached.map(row => [row.id,row]));
    const rows = [];
    let end = summary.offset;
    try {
      while (end > 0) {
        const page = await readTrackPage(id,readers[id],summary,end,{problem:problems[id],previous:previousRows});
        rows.unshift(...page.rows);
        end = page.offset;
      }
      if (new Set(rows.map(row => row.id)).size !== summary.offset) throw Error('Incomplete contribution history');
      tracks[id] = {ledger:deployments[id].ledger,policy:deployments[id].policy,checkedAt:new Date().toISOString(),rows};
    } catch (error) {
      if (cached.length) tracks[id] = previous.tracks[id];
      console.warn('Could not refresh earlier contributions for', id, error.message);
    }
  }
  return {version:1,tracks};
}
