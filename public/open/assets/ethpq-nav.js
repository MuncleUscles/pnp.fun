// ethpq.org, the menu (Pablo de Pablo, 8 and 9 Dec 2026). One menu at every width, built on the page's own header:
//   from 700 px   a compact bar that floats 12 px under the top of the window: the name, the links and the blue button
//   under 700 px  the bar runs between the rails with the name and a "Menu" button; the menu fills the screen under it,
//                 big links with a hairline between them and their icon in blue, the two buttons pinned at the bottom
//   the name      a click opens a small sheet: copy the logo, copy the symbol, go to the brand page
// Runs on every ethpq page (the home, the inner pages and the app). Icons: Central Icons, square outlined, 1.5 stroke
// (licensed for use inside a public site, not for redistribution as a set).
(() => {
  // Every ethpq page: the home and the inner pages have .initiative-header, the app has .masthead.
  const root = document.documentElement, header = document.querySelector('.initiative-header, .masthead');
  const links = header?.querySelector('nav'), cta = header?.querySelector(':scope > .button, :scope > .header-actions'), lockup = header?.querySelector('.lockup');
  const home = !!document.querySelector('.initiative-hero');
  if (!header || !links || !cta || !lockup || !root.classList.contains('theme-ethpq')) return;
  const ICON = {"tracks":"<path fill-rule=\"evenodd\" clip-rule=\"evenodd\" d=\"M11.998 2.90625L21.8858 7.99992L11.998 13.0936L2.11034 7.99992L11.998 2.90625ZM5.38576 7.99992L11.998 11.4062L18.6103 7.99992L11.998 4.59359L5.38576 7.99992Z\" fill=\"currentColor\"/><path d=\"M21.8858 11.9999L11.998 17.0936L2.11034 11.9999L3.74773 11.1564L11.998 15.4062L20.2478 11.1561L21.8858 11.9999Z\" fill=\"currentColor\"/><path d=\"M21.8848 16L11.9971 21.0936L2.10938 16L3.74677 15.1565L11.9971 19.4063L20.2468 15.1562L21.8848 16Z\" fill=\"currentColor\"/>","submissions":"<path d=\"M20.25 14.75V20.25H3.75V14.75M12 3.75L12 14M8.5 11.5L12 15L15.5 11.5\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/>","leaderboard":"<path d=\"M12 18V15\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M18.25 4.75H21.25V7.25C21.25 8.90685 19.9069 10.25 18.25 10.25\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M5.75 2.75H18.25V9.25C18.25 12.5637 15.5637 15.25 12.25 15.25H11.75C8.43629 15.25 5.75 12.5637 5.75 9.25V2.75Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M6.75 17.75H17.25V21.25H6.75V17.75Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M5.75 4.75H2.75V7.25C2.75 8.90685 4.09315 10.25 5.75 10.25\" stroke=\"currentColor\" stroke-width=\"1.5\"/>","how":"<path d=\"M21.25 12C21.25 17.1086 17.1086 21.25 12 21.25C6.89137 21.25 2.75 17.1086 2.75 12C2.75 6.89137 6.89137 2.75 12 2.75C17.1086 2.75 21.25 6.89137 21.25 12Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M15 9L10 10L9 15L14 14L15 9Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/>","researchers":"<path d=\"M13.2504 3.75L14.2504 4.75M14.2504 4.75L19.2504 9.75M14.2504 4.75L3.75038 15.25C2.36967 16.6307 2.36966 18.8693 3.75038 20.25C5.13109 21.6307 7.36967 21.6307 8.75038 20.25L19.2504 9.75M19.2504 9.75L20.2504 10.75\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/><path d=\"M6.73828 12.75H15.7344\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/><path d=\"M19.25 2.5C19.25 2.91421 18.9142 3.25 18.5 3.25C18.0858 3.25 17.75 2.91421 17.75 2.5C17.75 2.08579 18.0858 1.75 18.5 1.75C18.9142 1.75 19.25 2.08579 19.25 2.5Z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/><path d=\"M20 6.25C20.1381 6.25 20.25 6.13807 20.25 6C20.25 5.86193 20.1381 5.75 20 5.75C19.8619 5.75 19.75 5.86193 19.75 6C19.75 6.13807 19.8619 6.25 20 6.25Z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/><path d=\"M20 6.00023V5.99023\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"round\"/>","copy":"<path d=\"M15.25 8.75V2.75H2.75V15.25H8.75M8.75 8.75H21.25V21.25H8.75V8.75Z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/>","symbol":"<path d=\"M7 3.75V7M7 7V10.25M7 7H3.75M7 7H10.25M19.2981 14.7019L17 17M17 17L14.7019 19.2981M17 17L14.7019 14.7019M17 17L19.2981 19.2981M17 10.25C15.2051 10.25 13.75 8.79493 13.75 7C13.75 5.20507 15.2051 3.75 17 3.75C18.7949 3.75 20.25 5.20507 20.25 7C20.25 8.79493 18.7949 10.25 17 10.25ZM3.75 13.75H10.25V20.25H3.75V13.75Z\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/>","brand":"<path d=\"M21.25 12C21.25 19.1094 13.6572 12.7979 12 16.1176C10.9722 18.1765 14.9058 20.75 12 20.75C6.89137 20.75 2.75 16.8325 2.75 12C2.75 7.16751 6.89137 3.25 12 3.25C17.1086 3.25 21.25 7.16751 21.25 12Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M11.5 7.75C11.5 8.44036 10.9404 9 10.25 9C9.55964 9 9 8.44036 9 7.75C9 7.05964 9.55964 6.5 10.25 6.5C10.9404 6.5 11.5 7.05964 11.5 7.75Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M8.5 12C8.5 12.6904 7.94036 13.25 7.25 13.25C6.55964 13.25 6 12.6904 6 12C6 11.3096 6.55964 10.75 7.25 10.75C7.94036 10.75 8.5 11.3096 8.5 12Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/><path d=\"M16.5 9.25C16.5 9.94036 15.9404 10.5 15.25 10.5C14.5596 10.5 14 9.94036 14 9.25C14 8.55964 14.5596 8 15.25 8C15.9404 8 16.5 8.55964 16.5 9.25Z\" stroke=\"currentColor\" stroke-width=\"1.5\"/>","out":"<path d=\"M18.25 15.25V5.75H8.75\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/><path d=\"M6 18L17.6002 6.39978\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/>","check":"<path d=\"M4.75 12.7768L10 19.25L19.25 4.75\" stroke=\"currentColor\" stroke-width=\"1.5\" stroke-linecap=\"square\"/>"};
  const SYMBOL = 'M20.0156 0C22.9276 0 25.6161 0.496338 28.0801 1.48828C30.544 2.44824 32.656 3.79251 34.416 5.52051C36.2079 7.24848 37.5998 9.28038 38.5918 11.6162C39.5838 13.9201 40.0801 16.4166 40.0801 19.1045C40.08 21.7922 39.5837 24.3039 38.5918 26.6396C37.5998 28.9438 36.208 30.9604 34.416 32.6885C32.6561 34.4164 30.544 35.7767 28.0801 36.7686C25.6161 37.7285 22.9276 38.208 20.0156 38.208C17.072 38.208 14.3681 37.7284 11.9043 36.7686C9.47245 35.7767 7.37609 34.4163 5.61621 32.6885C3.8562 30.9604 2.48029 28.9438 1.48828 26.6396C0.496364 24.3039 6.00589e-05 21.7923 0 19.1045C0 16.4165 0.496304 13.9201 1.48828 11.6162C2.48026 9.28034 3.85627 7.2485 5.61621 5.52051C7.37616 3.79248 9.47229 2.44824 11.9043 1.48828C14.3681 0.496427 17.0719 4.1138e-05 20.0156 0ZM7.6543 19.1035L20.04 34.5596L32.4258 19.1035L20.04 3.64844L7.6543 19.1035Z', NAME = 'M469.2 43.4H366.7V104.9H466.2V141.2H366.7V226.6H469.2V262.9H328.1V7.2H469.2V43.4ZM590.4 43.4V262.9H551.8V43.4H493V7.2H649.1V43.4H590.4ZM722.1 107.2H832.5V7.2H871.1V262.9H832.5V143.5H722.1V262.9H683.5V7.2H722.1V107.2ZM995 124.5H1017C1041.5 124.5 1053.7 113.9 1053.7 92.6C1053.7 71.4 1041.5 60.7 1017 60.7H995V124.5ZM995 262.9H928.5V7.1H1034.3C1063.1 7.1 1085 14.6 1100.2 29.5C1115.5 44.4 1123.2 65.5 1123.2 92.6C1123.2 119.8 1115.5 140.8 1100.2 155.7C1085 170.6 1063.1 178.1 1034.3 178.1H995V262.9ZM1146.9 135C1146.9 116 1150.4 98.4 1157.4 82.1C1164.4 65.6 1174.1 51.2 1186.6 39C1199 26.8 1213.8 17.3 1231 10.5C1248.4 3.5 1267.5 0 1288.4 0C1308.9 0 1327.9 3.5 1345.3 10.5C1362.8 17.3 1377.7 26.8 1390.1 39C1402.8 51.2 1412.6 65.6 1419.7 82.1C1426.7 98.4 1430.2 116 1430.2 135C1430.2 152.7 1427.2 169.1 1421.3 184.2C1415.7 199.4 1407.4 212.8 1396.6 224.6L1440 270L1378.9 279.5L1355.5 255.5C1345.6 260 1335 263.5 1323.6 266C1312.5 268.7 1300.8 270 1288.4 270C1267.5 270 1248.4 266.7 1231 259.9C1213.8 252.9 1199 243.2 1186.6 231C1174.1 218.8 1164.4 204.6 1157.4 188.3C1150.4 171.8 1146.9 154 1146.9 135ZM1216.4 135C1216.4 145.2 1218.4 154.6 1222.2 163.2C1226 171.8 1231.2 179.2 1237.8 185.6C1244.4 191.9 1251.9 196.9 1260.5 200.5C1269.4 203.9 1278.6 205.6 1288.4 205.6C1294.2 205.6 1300.1 204.9 1306 203.6L1268 163.5L1330.8 155.7L1348.4 174.4C1356.5 163.1 1360.6 149.9 1360.6 135C1360.6 124.8 1358.7 115.5 1354.8 106.9C1351 98.3 1345.7 90.8 1338.9 84.5C1332.3 78.1 1324.7 73.3 1315.8 69.9C1307.2 66.3 1298.1 64.5 1288.4 64.5C1278.6 64.5 1269.4 66.3 1260.5 69.9C1251.9 73.3 1244.4 78.1 1237.8 84.5C1231.2 90.8 1226 98.3 1222.2 106.9C1218.4 115.5 1216.4 124.8 1216.4 135Z';
  // The logo as it is copied: the symbol in the accent, the name in the current colour (black when pasted on white).
  const LOGO = {
    logo: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 -10 1440 290" fill="none"><path transform="scale(7.0684)" fill-rule="evenodd" fill="#7488E2" d="${SYMBOL}"/><path fill="currentColor" d="${NAME}"/></svg>`,
    symbol: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40.0801 38.208" fill="none"><path fill-rule="evenodd" fill="#7488E2" d="${SYMBOL}"/></svg>`,
  };
  const EASE = 'cubic-bezier(.32,.72,0,1)', GLASS = 'background: rgba(33,31,27,.8); -webkit-backdrop-filter: blur(48px); backdrop-filter: blur(48px);';
  const css = `
/* Under 901 px the site's stylesheet still draws the plain bar. With this script on, the glass bar is the bar at every width. */
@media (max-width: 900px) {
  html[data-nav-one].theme-ethpq { scroll-padding-top: 84px; }
  html[data-nav-one].theme-ethpq .pn-bar { position: sticky; top: 12px; z-index: 40; display: flex; align-items: center; flex-wrap: nowrap; justify-content: center; gap: 12px; width: fit-content; max-width: calc(100% - 24px); margin: 12px auto 0; padding: 6px; border: 0; border-radius: 18px; ${GLASS} }
  html[data-nav-one].theme-ethpq .pn-bar .lockup { --logo: 1.375rem; display: flex; align-items: center; height: 44px; padding: 0 4px 0 12px; }
  html[data-nav-one].theme-ethpq .pn-bar .lockup-mark { display: block; }
  html[data-nav-one].theme-ethpq .pn-bar .lockup .run-on, html[data-nav-one].theme-ethpq .pn-bar nav, html[data-nav-one].theme-ethpq .pn-bar .menu-toggle { display: none; }
  html[data-nav-one].theme-ethpq .pn-bar .header-actions { display: flex; order: 0; margin: 0; }
  html[data-nav-one].theme-ethpq .pn-bar .button { min-height: 44px; padding: 8px 16px; font-size: .8125rem; font-weight: 600; line-height: 20px; letter-spacing: .06em; box-shadow: none; }
}
@media (max-width: 559px) {
  html[data-nav-one].theme-ethpq .pn-bar { width: auto; max-width: none; margin-inline: 12px; justify-content: space-between; }
  html[data-nav-one].theme-ethpq .pn-bar > .button, html[data-nav-one].theme-ethpq .pn-bar > .header-actions { display: none; }
}
/* The fold. The links close to nothing and the plus button opens in their place. */
html[data-nav-one] .pn-bar { transition: gap 380ms ${EASE}; }
html[data-nav-fold] .pn-bar { gap: 12px; }
@media (min-width: 901px) {
  html[data-nav-one] .pn-bar nav:not(.pn-twin) { flex: none; max-width: var(--nav-w, 44rem); overflow-x: clip; white-space: nowrap; transition: max-width 380ms ${EASE}, margin 380ms ${EASE}, padding 380ms ${EASE}, opacity 160ms ease-out 240ms, visibility 0s; }
  /* At rest the links have no cap at all, so no window width can cut a word. The cap is only there while the bar folds or opens. */
  html[data-nav-free] .pn-bar nav:not(.pn-twin) { max-width: none; overflow-x: visible; }
  /* A twin of the links that is never folded and never seen: its width is what the bar opens out to. */
  html[data-nav-one] .pn-bar nav.pn-twin { position: absolute; left: 0; top: 0; flex: none; visibility: hidden; pointer-events: none; white-space: nowrap; }
  html[data-nav-fold] .pn-bar nav:not(.pn-twin) { max-width: 0; margin-left: -12px; padding-inline: 0; opacity: 0; visibility: hidden; transition: max-width 320ms ${EASE}, margin 320ms ${EASE}, padding 320ms ${EASE}, opacity 120ms ease-out, visibility 0s 320ms; }
  html[data-nav-fold] .pn-bar .lockup { padding-right: 4px; }
}
html.theme-ethpq .pn-toggle { all: unset; box-sizing: border-box; flex: none; display: grid; place-items: center; width: 0; height: 44px; margin-left: -20px; overflow: clip; opacity: 0; visibility: hidden; border-radius: 12px; background: rgba(236,230,216,.08); color: var(--p-cream); cursor: pointer; touch-action: manipulation; transition: width 320ms ${EASE}, margin 320ms ${EASE}, opacity 120ms ease-out, background-color 150ms ease-out, visibility 0s 320ms; }
html[data-nav-fold] .pn-toggle { width: 44px; margin-left: 0; opacity: 1; visibility: visible; transition: width 380ms ${EASE}, margin 380ms ${EASE}, opacity 220ms ease-out 120ms, background-color 150ms ease-out, visibility 0s; }
html.theme-ethpq .pn-toggle::before, html.theme-ethpq .pn-toggle::after { content: ""; grid-area: 1 / 1; width: 15px; height: 1.5px; background: currentColor; transition: transform 320ms ${EASE}; }
html.theme-ethpq .pn-toggle::after { transform: rotate(90deg); }
html[data-nav-open="menu"] .pn-toggle { background: rgba(236,230,216,.14); }
html[data-nav-open="menu"] .pn-toggle::before { transform: rotate(45deg); }
html[data-nav-open="menu"] .pn-toggle::after { transform: rotate(135deg); }
html.theme-ethpq .pn-toggle:active { scale: .96; }
/* The two sheets. */
html.theme-ethpq .pn-sheet { position: fixed; z-index: 41; left: var(--pn-x, 12px); top: var(--pn-y, 76px); box-sizing: border-box; display: grid; gap: 2px; margin: 0; padding: 6px; border-radius: 18px; ${GLASS} visibility: hidden; opacity: 0; transform: translateY(-6px) scale(.98); transform-origin: top center; transition: opacity 150ms ease-out, transform 150ms ease-out, visibility 0s 150ms; }
html.theme-ethpq .pn-drop { width: var(--pn-w, 20rem); }
html.theme-ethpq .pn-logo { width: max-content; min-width: 15.5rem; max-width: calc(100vw - 24px); transform-origin: top left; }
html[data-nav-open="menu"] .pn-drop, html[data-nav-open="logo"] .pn-logo { visibility: visible; opacity: 1; transform: none; transition: opacity 200ms ${EASE}, transform 200ms ${EASE}, visibility 0s; }
html.theme-ethpq .pn-sheet .pn-item { all: unset; box-sizing: border-box; display: flex; align-items: center; gap: 12px; min-height: 48px; padding: 0 16px 0 14px; border-radius: 12px; font: 500 .9375rem/1.5 var(--label); letter-spacing: .08em; text-transform: uppercase; white-space: nowrap; color: var(--p-cream); cursor: pointer; touch-action: manipulation; transition: background-color 150ms ease-out; }
html.theme-ethpq .pn-sheet .pn-item svg { flex: none; width: 20px; height: 20px; color: var(--quiet); transition: color 150ms ease-out; }
html.theme-ethpq .pn-sheet .pn-item svg.pn-out { width: 16px; height: 16px; margin-left: auto; }
html.theme-ethpq .pn-sheet .pn-item[data-done] svg { color: var(--p-blue); }
html.theme-ethpq .pn-toggle:focus-visible, html.theme-ethpq .pn-sheet .pn-item:focus-visible { outline: 2px solid var(--p-cream); outline-offset: -2px; }
html.theme-ethpq .pn-acts { display: none; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 6px; margin-top: 4px; }
html.theme-ethpq .pn-sheet .pn-item[aria-current=page] { background: rgba(236,230,216,.07); }
html.theme-ethpq .pn-sheet .pn-item[aria-current=page] svg { color: var(--p-blue); }
html.theme-ethpq .pn-acts .button { min-height: 48px; padding: 8px 10px; font-size: .8125rem; letter-spacing: .05em; text-align: center; white-space: nowrap; }
@media (max-width: 559px) { html.theme-ethpq .pn-acts { display: grid; } }
html.theme-ethpq .pn-bar .lockup a { cursor: pointer; }
@media (hover: hover) and (pointer: fine) {
  html.theme-ethpq .pn-toggle:hover { background: rgba(236,230,216,.14); }
  html.theme-ethpq .pn-sheet .pn-item:hover { background: rgba(236,230,216,.07); }
  html.theme-ethpq .pn-sheet .pn-item:hover svg { color: var(--p-cream); }
}
@media (prefers-reduced-motion: reduce) {
  html[data-nav-one] .pn-bar, html[data-nav-one] .pn-bar nav:not(.pn-twin), html.theme-ethpq .pn-toggle, html.theme-ethpq .pn-toggle::before, html.theme-ethpq .pn-toggle::after { transition: none; }
  html.theme-ethpq .pn-sheet { transform: none; transition: opacity 150ms ease-out, visibility 0s 150ms; }
  html[data-nav-open] .pn-sheet { transition: opacity 150ms ease-out, visibility 0s; }
  html.theme-ethpq .pn-toggle:active { scale: none; }
}
html:not([data-nav-ready]) .pn-bar, html:not([data-nav-ready]) .pn-bar nav:not(.pn-twin), html:not([data-nav-ready]) .pn-toggle { transition: none; }`;
  document.head.append(Object.assign(document.createElement('style'), {textContent: css}));
  root.dataset.navOne = ''; header.classList.add('pn-bar');

  const el = (tag, cls, props) => Object.assign(document.createElement(tag), {className: cls}, props);
  const icon = (name, cls = '') => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" aria-hidden="true">${ICON[name]}</svg>`;
  const item = (tag, name, label, props) => { const n = el(tag, 'pn-item', props); n.innerHTML = icon(name) + '<span></span>'; n.lastChild.textContent = label; return n; };

  // The plus button and the sheet with the links.
  const toggle = el('button', 'pn-toggle', {type: 'button'});
  toggle.setAttribute('aria-label', 'Menu'); toggle.setAttribute('aria-controls', 'pn-drop');
  const drop = el('div', 'pn-sheet pn-drop', {id: 'pn-drop'});
  drop.setAttribute('role', 'navigation'); drop.setAttribute('aria-label', 'Main navigation, folded');
  // The sheet is filled when it opens, from the links as they are then: the app renames its links and marks the
  // current one after the page has loaded.
  const kinds = [[/track/i, 'tracks'], [/submission|contribution/i, 'submissions'], [/leaderboard|ranking/i, 'leaderboard'], [/how|protocol/i, 'how'], [/research/i, 'researchers']];
  const shown = a => !a.hidden && !a.classList.contains('pnp-only');
  const fill = () => {
    drop.textContent = '';
    for (const a of [...links.querySelectorAll('a')].filter(shown)) {
      const label = a.textContent.trim(), row = item('a', kinds.find(([re]) => re.test(label))?.[1] ?? 'tracks', label, {href: a.getAttribute('href')});
      if (a.getAttribute('aria-current')) row.setAttribute('aria-current', a.getAttribute('aria-current'));
      drop.append(row);
    }
    const acts = el('div', 'pn-acts'), hero = [...document.querySelectorAll('.initiative-hero .actions > a.button')];
    for (const b of (hero.length ? hero.slice(0, 2).reverse() : [...header.querySelectorAll('a.button')].filter(shown).slice(0, 1))) { const c = b.cloneNode(true); c.removeAttribute('id'); c.classList.remove('small'); acts.append(c); }
    if (acts.children.length) drop.append(acts);
  };

  // The sheet behind the name.
  const pop = el('div', 'pn-sheet pn-logo', {id: 'pn-logo'});
  pop.setAttribute('role', 'group'); pop.setAttribute('aria-label', 'The ethpq logo');
  const copyLogo = item('button', 'copy', 'Copy logo as SVG', {type: 'button'}), copySymbol = item('button', 'symbol', 'Copy symbol as SVG', {type: 'button'});
  const brand = item('a', 'brand', 'Brand page', {href: '/brand/'}); brand.insertAdjacentHTML('beforeend', icon('out', 'pn-out'));
  pop.append(copyLogo, copySymbol, brand);
  const names = lockup.querySelectorAll('a.wordmark, a.lockup-mark');
  for (const a of names) if (a.classList.contains('wordmark')) { a.setAttribute('aria-haspopup', 'true'); a.setAttribute('aria-controls', 'pn-logo'); }

  const place = () => {
    const r = header.getBoundingClientRect();
    root.style.setProperty('--pn-x', Math.round(r.left) + 'px'); root.style.setProperty('--pn-y', Math.round(r.bottom + 8) + 'px'); root.style.setProperty('--pn-w', Math.round(r.width) + 'px');
  };
  const open = which => {
    if (which === 'menu') fill();
    if (which) { place(); root.dataset.navOpen = which; } else delete root.dataset.navOpen;
    toggle.setAttribute('aria-expanded', String(which === 'menu'));
    lockup.querySelector('a.wordmark')?.setAttribute('aria-expanded', String(which === 'logo'));
  };
  const now = () => root.dataset.navOpen ?? null;
  const copy = async (button, text, label) => {
    try { await navigator.clipboard.writeText(text); }
    catch { const t = el('textarea', '', {value: text}); t.style.cssText = 'position:fixed;opacity:0'; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
    button.dataset.done = ''; button.innerHTML = icon('check') + '<span>Copied</span>';
    setTimeout(() => { delete button.dataset.done; button.innerHTML = icon(button === copyLogo ? 'copy' : 'symbol') + '<span></span>'; button.lastChild.textContent = label; }, 1600);
  };
  copyLogo.addEventListener('click', () => copy(copyLogo, LOGO.logo, 'Copy logo as SVG'));
  copySymbol.addEventListener('click', () => copy(copySymbol, LOGO.symbol, 'Copy symbol as SVG'));

  // From 1,000 px the bar is whole at the top and folds once the page is scrolled (past 160 px, and whole again above
  // 60 px, so it does not flicker at one line). Under 1,000 px it is always folded.
  const wide = matchMedia('(min-width: 1000px)');
  // The width the links open out to is read from a twin that is never folded, so it is right at every window width,
  // also when the window was resized while the bar was folded. (Reading it from the folded links themselves gave an old
  // or short number, and words were cut: Pablo, 8 Dec, "en ciertos breakpoints se ven las palabras cortadas".)
  const twin = el('nav', 'pn-twin'); twin.setAttribute('aria-hidden', 'true'); twin.inert = true;
  let twinOf = '';
  const measure = () => {
    const labels = [...links.querySelectorAll('a')].filter(shown).map(a => a.textContent.trim()).join('|');
    if (labels !== twinOf) { twinOf = labels; twin.textContent = ''; for (const label of labels.split('|')) twin.append(el('a', '', {textContent: label, tabIndex: -1})); }
    const w = twin.getBoundingClientRect().width; if (w) header.style.setProperty('--nav-w', Math.ceil(w) + 1 + 'px');
  };
  // The bar stays whole on scroll (Pablo's pick); set data-nav-scroll="fold" on <html> to fold the links away once scrolled.
  const mode = () => root.dataset.navScroll || 'full';
  let queued = false, rest = 0;
  const fold = () => {
    queued = false;
    const folded = 'navFold' in root.dataset, want = !wide.matches || (mode() !== 'full' && (folded ? scrollY > 60 : scrollY > 160));
    if (want === folded) return;
    clearTimeout(rest); measure();
    if (want) { delete root.dataset.navFree; void links.offsetWidth; root.dataset.navFold = ''; }
    else { delete root.dataset.navFold; if (now() === 'menu') open(null); rest = setTimeout(() => { if (!('navFold' in root.dataset)) root.dataset.navFree = ''; }, 'navReady' in root.dataset ? 420 : 0); }
  };
  root.dataset.navFree = '';
  open(null);
  toggle.addEventListener('click', () => open(now() === 'menu' ? null : 'menu'));
  // On the home page a click on the name opens its sheet: the name's own link only leads to where you already are.
  // On every other page the name still goes home, and the sheet opens with a right click (or a long press).
  for (const a of names) {
    if (home) a.addEventListener('click', e => { e.preventDefault(); open(now() === 'logo' ? null : 'logo'); });
    a.addEventListener('contextmenu', e => { e.preventDefault(); open('logo'); });
  }
  drop.addEventListener('click', e => { if (e.target.closest('a')) open(null); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !now()) return;
    const back = now() === 'menu' ? toggle : lockup.querySelector('a.wordmark'); open(null); back?.focus();
  });
  document.addEventListener('pointerdown', e => { if (now() && !e.target.closest('.pn-bar, .pn-sheet')) open(null); });
  addEventListener('scroll', () => { if (!queued) { queued = true; requestAnimationFrame(fold); } }, {passive: true});
  addEventListener('resize', () => { measure(); fold(); if (now()) place(); });
  new ResizeObserver(() => { if (now()) place(); }).observe(header);
  new MutationObserver(fold).observe(root, {attributes: true, attributeFilter: ['data-nav-scroll']});
  cta.before(toggle); header.append(twin); header.after(drop, pop);
  document.fonts?.ready.then(() => { measure(); fold(); });
  measure(); fold();
  requestAnimationFrame(() => requestAnimationFrame(() => { root.dataset.navReady = ''; }));
})();
