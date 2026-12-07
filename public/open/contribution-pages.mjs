import deployments from './wallet-tracks.json' with {type:'json'};

export const pageSize = 10;

export function contributionPage(rows, requested) {
  const pages = Math.ceil(rows.length / pageSize);
  const number = Math.max(1, Math.min(Number.isSafeInteger(requested) ? requested : 1, pages));
  const start = (number - 1) * pageSize;
  return {number,pages,start,items:rows.slice(start,start+pageSize)};
}

export function archiveRows(archive, id) {
  const track = archive?.tracks?.[id];
  const policies = [deployments[id]?.policy, ...(deployments[id]?.priorPolicyHashes ?? [])];
  if (archive?.version !== 1 || track?.ledger !== deployments[id]?.ledger || !policies.includes(track.policy) ||
      !Array.isArray(track.rows) || !Number.isFinite(Date.parse(track.checkedAt))) return [];
  return track.rows;
}

// Current finalized reads take precedence when a saved record appears in both sets.
export function withContributionHistory(activity, archive) {
  const result = new Map(activity);
  for (const [id, summary] of activity) {
    const saved = archiveRows(archive,id);
    if (!saved.length) continue;
    const rows = new Map(saved.map(row => [row.id,row]));
    for (const row of summary.rows) rows.set(row.id,row);
    if (rows.size <= Number(summary.count)) result.set(id,{...summary,rows:[...rows.values()]});
  }
  return result;
}

export async function publishedArchive(url, timeout = 10000) {
  try {
    const response = await fetch(url,{cache:'no-cache',signal:AbortSignal.timeout(timeout)});
    if (response.ok) {
      const archive = await response.json();
      if (archive.version === 1 && archive.tracks) return archive;
    }
  } catch { /* The newest ledger pages remain available independently. */ }
  return null;
}
