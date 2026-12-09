// The initiative page is also served at ethpq.org, where its stylesheet, data and
// research links still live on pnp.fun. These keep root paths pointing at the site
// this script was loaded from.
const origin = (() => {
  try {
    const from = new URL(import.meta.url).origin;
    return from === 'null' || from === globalThis.location?.origin ? '' : from;
  } catch { return ''; }
})();

export const siteUrl = path => origin + path;
// On ethpq.org the research pages (#/…) are its own copy of the app, at app/, the blueprint index is at
// blueprints/, and the initiative's own pages (/ethereum-pq/, its research brief) are its root and research/;
// everything else is pnp.fun's. `up` is the way from the page to ethpq.org's root.
export const siteLinks = (html, from = origin, up = '') => from ? html
  .replace(/\bhref="\/#\//g, 'href="' + up + 'app/#/')
  .replace(/\bhref="\/open\/blueprints\/(?=[#"])/g, 'href="' + up + 'blueprints/')
  .replace(/\bhref="\/ethereum-pq\/(research\/|changelog\/|commons\/|bricks\.json|model-stats\.json|open\/commons\.json|commons\.json)?(?=[#"])/g, (_, sub) => 'href="' + (sub ? up + sub : up || './'))
  .replace(/\b(href|src)="\/(?!\/)/g, '$1="' + from + '/') : html;
// A file that ships beside the app's script (data snapshots, images), wherever the page itself is served.
export const siteFile = path => new URL(path, import.meta.url).href;
