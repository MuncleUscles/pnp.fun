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
export const siteLinks = (html, from = origin) => from ? html.replace(/\b(href|src)="\/(?!\/)/g, '$1="' + from + '/') : html;
