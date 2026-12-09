// Who the work is relevant to: a handful of project types, each with the targets and open problems
// tagged for it in audiences.json and bounties.json. The tags are a draft by the maintainers; a
// named project is an example of a type, never a claim that it uses or endorses the work.
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const number = value => Number(value).toLocaleString('en-US');
const plural = (n, word) => number(n) + ' ' + word + (n === 1 ? '' : 's');
const problems = bounties => (Array.isArray(bounties?.challenges) ? bounties.challenges : []).flatMap(challenge => challenge.subPools ?? []);
export const problemAudiences = problem => (Array.isArray(problem?.audiences) ? problem.audiences : []).filter(id => typeof id === 'string');

// One row a type: its targets as indexes into the map's targets, and how much is tagged for it.
export function audienceRows(audiences, map, bounties) {
  const names = map.targets.map(target => target.name);
  return (audiences?.groups ?? []).map(group => {
    const targets = names.map((name, index) => (audiences.targets?.[name] ?? []).includes(group.id) ? index : -1).filter(index => index >= 0);
    return {...group, targets, results: targets.reduce((sum, index) => sum + map.targets[index].results, 0),
      open: problems(bounties).filter(problem => problemAudiences(problem).includes(group.id)).length};
  });
}

// The home page's block: a type's name is a switch that lights its targets on the map below.
export function helpsMarkup(rows, {research = 'research/'} = {}) {
  if (!rows.length) return '';
  return `<section id="helps" class="initiative-helps" aria-labelledby="helps-heading"><h2 id="helps-heading">Who it helps</h2><ul class="helps">${rows.map(row =>
    `<li><button type="button" class="helps-pick" data-group="${escape(row.id)}" data-name="${escape(row.name)}" data-targets="${row.targets.join(' ')}" aria-pressed="false">${escape(row.name)}</button>`
    + `<p class="helps-gives">${escape(row.gives)}</p><p class="helps-examples">${escape(row.examples)}</p>`
    + `<p class="helps-counts"><span class="helps-n">${plural(row.results, 'result')}</span><span class="helps-sep">, </span><a href="${research}#for-${escape(row.id)}">${row.open} open</a></p></li>`).join('')}</ul>`
    + `<p class="helps-hint">Pick who you build for to light their results.</p><p class="fine">Named projects are examples, not affiliates.</p></section>`;
}
