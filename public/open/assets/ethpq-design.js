// ethpq.org, the redesign layer (Pablo de Pablo, 9 Dec 2026). The home page's look as picked on the preview:
//   one type system, two families (Geist Serif for the hero, titles and numbers; Geist for the rest; sentence case),
//   darker colours, square corners, the split hero with the ink monkey (the pnp.fun character) centred in his half, the five tracks in a row,
//   a reticle (two rails and a hairline with a cross at the top of every section), and the footer as a section of it.
// The menu is in ethpq-nav.js. This file began as the test panel of the preview: the picks below are fixed, the panel
// is gone, and the rules still read the picks from data attributes on <html>. Rules for options that were not picked
// were left out where they were easy to cut; folding the rest into style.css is the next step.
(() => {
  const root = document.documentElement;
  if (!document.querySelector('.initiative-agent') || window.top !== window) return;
  const FONTS = new URL('fonts/', document.currentScript?.src || location.href).href;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const PICKS = {type: 'paper', bar: 'float', navScroll: 'full', grid: 'on', titleFace: 'serif', heroFace: 'title', heroSplit: 'split', monoFace: 'geist',
    dataFace: 'serif', buttonText: 'cream', titles: 'tech', textFont: 'geist', tone: 'dark', monkey: 'ink', trackIcons: 'line', corners: 'square', helpsStart: 'all'};
  for (const [key, value] of Object.entries(PICKS)) root.dataset[key] = value;
  // Titles. A title is found by how it is set now: Futura, 15.5 px or more, outside the hero, the closing band, the bar,
  // the footer and the buttons. Its size is read from the poster look and kept in --pt-fs, so each face can scale from it.
  const OUTSIDE = '.initiative-hero, .motto-band, header, footer, .button, .pn-sheet, svg, pre, code, select, table';
  const retitle = () => {
    const now = root.dataset.titles; root.dataset.titles = 'poster';
    for (const el of document.querySelectorAll('.pt-title')) { el.classList.remove('pt-title'); el.style.removeProperty('--pt-fs'); delete el.dataset.ptKind; }
    const found = [];
    // Technical: every Futura on the page, the hero included, goes to Geist Mono capitals (the faces swap through
    // --display and --label below); display type is tagged here so it can be lighter and smaller than Futura Condensed.
    if (now === 'tech') for (const el of document.querySelectorAll('body *')) {
      if (el.closest('svg, pre, code, .lockup, .wordmark, .foot-mark, select, textarea') || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const c = getComputedStyle(el), px = parseFloat(c.fontSize);
      const face = c.fontFamily.split(',')[0];
      if (/ethpq label/i.test(face)) { found.push([el, px, 'label']); continue; }
      if (!/ethpq display/i.test(face)) continue;
      found.push([el, px, px >= 56 ? 'hero' : px >= 28 ? 'big' : 'mid']);
    }
    else if (now && now !== 'poster') for (const el of document.querySelectorAll('.initiative-page *')) {
      if (el.closest(OUTSIDE) || ![...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) continue;
      const c = getComputedStyle(el), px = parseFloat(c.fontSize), face = c.fontFamily.split(',')[0];
      if (px < 15.5 || !/ethpq (display|label)/i.test(face)) continue;
      found.push([el, px, /display/i.test(face) ? (px >= 28 ? 'big' : 'mid') : 'small']);
    }
    for (const [el, px, kind] of found) { el.classList.add('pt-title'); el.style.setProperty('--pt-fs', px + 'px'); el.dataset.ptKind = kind; }
    if (now) root.dataset.titles = now;
  };
  let again = 0; addEventListener('resize', () => { clearTimeout(again); again = setTimeout(retitle, 160); });
  addEventListener('load', () => { retitle(); setTimeout(retitle, 2500); });
  // Who it helps. The page's own script opens on the first tab; "Show all" takes that back until someone picks a tab.
  let touched = false;
  const helps = (v, go) => {
    const pressed = document.querySelector('.helps-pick[aria-pressed="true"]');
    if (v === 'all' && pressed) document.querySelector('.map-all')?.click();
    if (v === 'first' && go && !pressed) document.querySelector('.helps-pick')?.click();
  };
  const list = document.querySelector('.helps');
  if (list) {
    for (const type of ['pointerdown', 'keydown']) list.addEventListener(type, () => { touched = true; }, {capture: true});
    const watch = new MutationObserver(() => { if (!touched && root.dataset.helpsStart === 'all') helps('all', false); });
    watch.observe(list, {subtree: true, attributes: true, attributeFilter: ['aria-pressed']});
    setTimeout(() => watch.disconnect(), 6000);
  }
  // The site already breaks the line before "your" (em::before); Technical drops the break after it, so it reads
  // "I want" / "your agent.". The size is measured on a canvas: the longer line fills the column.
  const FACE = {square: 'Geist Pixel Square', mono: 'Geist Mono', title: 'Geist Serif'};
  const ruler = document.createElement('canvas').getContext('2d');
  const fitHero = async () => {
    const h = document.querySelector('.want-headline'); if (!h) return;
    if (root.dataset.titles !== 'tech') { h.style.removeProperty('--hero-fs'); return; }
    const ty = root.dataset.type, sys = ty === 'paper' || ty === 'tech';
    const hf = root.dataset.heroFace, face = ty === 'paper' ? 'Geist Serif' : ty === 'tech' ? 'Geist' : FACE[hf] || 'Geist Pixel Square', wt = ty === 'tech' ? 600 : 400;
    try { await document.fonts.load(`${wt} 100px "${face}"`); } catch {}
    ruler.font = `${wt} 100px "${face}"`;
    const k = ty === 'tech' ? .96 : ty === 'paper' ? .98 : 1;
    const w = k * Math.max(...(sys ? ['I want', 'your agent.'] : ['I WANT', 'YOUR AGENT.']).map(t => ruler.measureText(t).width));
    const pc = getComputedStyle(h.parentElement), col = h.parentElement.clientWidth - parseFloat(pc.paddingLeft) - parseFloat(pc.paddingRight);
    h.style.setProperty('--hero-fs', Math.floor(Math.min(col / w * 100 * .98, sys ? 120 : 168)) + 'px');
  };
  // Reticle: two rails down the page, a hairline across the whole window at the top of every section, and a cross
  // where they meet. Drawn as one layer over the page (no pointer events), redrawn when the page changes height.
  const layer = Object.assign(document.createElement('div'), {className: 'pt-grid'}); layer.setAttribute('aria-hidden', 'true');
  const drawGrid = () => {
    const main = document.querySelector('main.initiative-page');
    if (root.dataset.grid !== 'on' || !main) { layer.remove(); root.style.removeProperty('--grid-w'); root.style.removeProperty('--grid-in'); return; }
    const m = main.getBoundingClientRect(), pad = parseFloat(getComputedStyle(main).paddingLeft) || 0;
    const g = Math.round(Math.max(8, Math.min(40, pad / 2))), L = Math.round(m.left + scrollX + g), R = Math.round(m.right + scrollX - g - 1);
    root.style.setProperty('--grid-w', (R - L + 1) + 'px'); root.style.setProperty('--grid-in', Math.max(0, Math.round(pad - g)) + 'px');
    // Measure the page without the layer, or a layer drawn for a taller page keeps the page tall (the gap under the footer).
    layer.style.height = '0px';
    const H = Math.ceil(Math.max(document.body.getBoundingClientRect().bottom + scrollY, main.getBoundingClientRect().bottom + scrollY)), bits = [];
    const line = (x, y, w, h) => bits.push(`<i style="left:${x}px;top:${y}px;width:${w}px;height:${h}px"></i>`);
    const cross = (x, y) => bits.push(`<b style="left:${x}px;top:${y}px"></b>`);
    line(L, 0, 1, H); line(R, 0, 1, H);
    const ys = new Set();
    const hd = document.querySelector('.initiative-header'), bar = hd ? Math.round(hd.getBoundingClientRect().bottom + scrollY - 1) : -1;
    if (hd && root.dataset.bar === 'rails') ys.add(bar);
    for (const el of document.querySelectorAll('.initiative-hero > .initiative-numbers, main.initiative-page > section, main.initiative-page > .motto-band, body > footer, main ~ footer')) {
      const r = el.getBoundingClientRect(); if (!r.height) continue;
      ys.add(Math.round(r.top + scrollY));
      if (el.matches('.initiative-numbers')) ys.add(Math.round(r.bottom + scrollY - 1));
    }
    for (const y of ys) { line(0, y, document.documentElement.clientWidth, 1); if (Math.abs(y - bar) > 2) { cross(L, y); cross(R, y); } }
    const pic = document.querySelector('.initiative-hero > img'), nums = document.querySelector('.initiative-hero > .initiative-numbers');
    if (pic && nums && parseFloat(getComputedStyle(pic).borderLeftWidth) > 0) cross(Math.round(pic.getBoundingClientRect().left + scrollX), Math.round(nums.getBoundingClientRect().top + scrollY));
    layer.style.height = H + 'px'; layer.innerHTML = bits.join('');
    if (!layer.isConnected) document.body.append(layer);
  };
  let gridTick = 0;
  const regrid = () => { cancelAnimationFrame(gridTick); gridTick = requestAnimationFrame(() => { fitHero().then(drawGrid); }); };
  addEventListener('resize', regrid); addEventListener('load', () => { regrid(); setTimeout(regrid, 1500); setTimeout(regrid, 4000); });
  const gridWatch = new ResizeObserver(regrid); gridWatch.observe(document.body); addEventListener('load', () => { for (const el of document.querySelectorAll('main.initiative-page, main.initiative-page > *, body > footer')) gridWatch.observe(el); setTimeout(regrid, 8000); });
  document.fonts?.ready.then(regrid);
  const OUT = 'fill: none; stroke: currentColor; stroke-width: 1.5px;';
  // The menu itself is in ethpq-nav.js; it reads data-nav-scroll (set to full above: the bar stays whole on scroll).
  const css = `
html.theme-ethpq[data-button-text="ink"] .button:not(.secondary):not(.outline), html.theme-ethpq[data-button-text="ink"] .button:not(.secondary):not(.outline):hover { color: var(--p-ink); }
html.theme-ethpq .foot-mark svg path { vector-effect: non-scaling-stroke; }
/* The footer's big name is the wordmark: "eth" in cream, "pq" in the blue. */
html.theme-ethpq .foot-mark { color: var(--p-cream) !important; }
html.theme-ethpq .foot-mark .foot-ring { fill: #7488e2 !important; }
html.theme-ethpq[data-foot-look="outline"] .foot-mark svg path, html.theme-ethpq[data-foot-look="mixed"] .foot-mark svg path.sub { ${OUT} }
html.theme-ethpq[data-titles="sans"] { --pt-face: "Instrument Sans", "Helvetica Neue", sans-serif; }
html.theme-ethpq[data-titles="mono"] { --pt-face: "Geist Mono", ui-monospace, Menlo, monospace; }
html.theme-ethpq { --pt-mono: "Geist Mono", ui-monospace, Menlo, monospace; }
@font-face { font-family: "Geist Serif"; src: url("${FONTS}GeistSerifVF.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
@font-face { font-family: "Geist Mono"; src: url("${FONTS}GeistMono-Variable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
@font-face { font-family: "Geist"; src: url("${FONTS}Geist-Variable.woff2") format("woff2"); font-weight: 100 900; font-display: swap; }
html.theme-ethpq { --pt-title-face: "Geist Serif", Georgia, serif; --data-face: "Geist Pixel Square", var(--pt-mono); }
html.theme-ethpq[data-title-face="paper"] { --pt-title-face: var(--pt-mono); }
html.theme-ethpq[data-data-face="serif"] { --data-face: "Geist Serif", Georgia, serif; }
html.theme-ethpq[data-data-face="mono"] { --data-face: "Geist Mono", ui-monospace, monospace; }
html.theme-ethpq[data-titles="tech"] { --display: var(--pt-title-face); --label: var(--pt-mono); }
html.theme-ethpq[data-titles="tech"] .pt-title { font-family: var(--pt-mono) !important; font-stretch: normal !important; text-transform: uppercase !important; font-size: calc(var(--pt-fs) * var(--pt-k, 1)) !important; font-weight: var(--pt-w, 500) !important; letter-spacing: var(--pt-ls, 0) !important; line-height: var(--pt-lh, 1.15) !important; }
html.theme-ethpq[data-titles="tech"] .pt-title[data-pt-kind="hero"] { --pt-k: .84; --pt-w: 400; --pt-ls: -.045em; --pt-lh: 1; }
html.theme-ethpq[data-titles="tech"] .pt-title[data-pt-kind="big"] { --pt-k: .9; --pt-w: 400; --pt-ls: -.04em; --pt-lh: 1.06; }
/* Titles (hero and big) take the title face; everything smaller (labels, tabs, buttons, data) stays Paper Mono. */
html.theme-ethpq[data-titles="tech"] .pt-title:is([data-pt-kind="hero"], [data-pt-kind="big"]) { font-family: var(--pt-title-face) !important; }
html.theme-ethpq[data-titles="tech"]:not([data-title-face="paper"]) .pt-title:is([data-pt-kind="hero"], [data-pt-kind="big"]) { --pt-k: .86; --pt-ls: -.012em; --pt-lh: 1.04; }
html.theme-ethpq[data-titles="tech"] .pt-title[data-pt-kind="label"] { --pt-k: .94; --pt-w: 500; --pt-ls: 0; --pt-lh: inherit; }
html.theme-ethpq[data-titles="tech"] .pt-title[data-pt-kind="mid"] { --pt-k: .96; --pt-w: 500; --pt-ls: -.02em; --pt-lh: 1.16; }
html.theme-ethpq[data-text-font="geist"] { --serif: "Geist", "Helvetica Neue", Arial, sans-serif; --sans: "Geist", "Helvetica Neue", Arial, sans-serif; }
html.theme-ethpq[data-tone="dark"] { --ink: #0f0e0d; --p-ink: #0f0e0d; --p-deep: #090908; --panel: #151412; --sheet: #181714; --tile: #181714; --on-accent: #0f0e0d;
  --cream: #dcd5c6; --p-cream: #dcd5c6; --paper: #d9c9a6; --muted: #958e7f; --quiet: #958e7f; --frame: #958e7f; --edge: #554e40; --edge-low: #2c2a25;
  --rust: #5f73d1; --p-blue: #5f73d1; --rust-deep: #4558ab; --light: #93a6de; }
html.theme-ethpq[data-tone="dark"], html.theme-ethpq[data-tone="dark"] body { background-color: #0f0e0d; }
html.theme-ethpq:is([data-titles="sans"], [data-titles="mono"]) .pt-title { font-family: var(--pt-face) !important; font-stretch: normal !important; text-transform: none !important; font-size: calc(var(--pt-fs) * var(--pt-k, 1)) !important; font-weight: var(--pt-w, 500) !important; letter-spacing: var(--pt-ls, 0) !important; }
html.theme-ethpq:is([data-titles="sans"], [data-titles="mono"]) .pt-title:is([data-pt-kind="big"], [data-pt-kind="mid"]) { line-height: var(--pt-lh, 1.12) !important; }
html.theme-ethpq[data-titles="sans"] .pt-title[data-pt-kind="big"] { --pt-k: .8; --pt-w: 500; --pt-ls: -.035em; --pt-lh: 1.06; }
html.theme-ethpq[data-titles="sans"] .pt-title[data-pt-kind="mid"] { --pt-k: .9; --pt-w: 600; --pt-ls: -.015em; --pt-lh: 1.2; }
html.theme-ethpq[data-titles="sans"] .pt-title[data-pt-kind="small"] { --pt-k: 1.02; --pt-w: 600; --pt-ls: -.01em; }
html.theme-ethpq[data-titles="mono"] .pt-title[data-pt-kind="big"] { --pt-k: .66; --pt-w: 500; --pt-ls: -.045em; --pt-lh: 1.14; }
html.theme-ethpq[data-titles="mono"] .pt-title[data-pt-kind="mid"] { --pt-k: .8; --pt-w: 500; --pt-ls: -.035em; --pt-lh: 1.25; }
html.theme-ethpq[data-titles="mono"] .pt-title[data-pt-kind="small"] { --pt-k: .92; --pt-w: 600; --pt-ls: -.03em; }
html.theme-ethpq:not([data-monkey="3d"]) .initiative-hero > img { aspect-ratio: var(--pm-ratio, 1200 / 1380); max-width: 100%; }
html.theme-ethpq:not([data-monkey="3d"]) .initiative-page > .motto-band::after { display: none; }
@media (max-width: 900px) { html.theme-ethpq:not([data-monkey="3d"]) .initiative-hero > img { width: min(86%, 21rem); } }
html.theme-ethpq[data-track-icons="hatch"] .track-strip > a::before { display: none; }
html.theme-ethpq[data-track-icons="hatch"] .track-strip > a > svg { display: block; width: clamp(3.25rem,4.4vw,4.5rem); height: clamp(3.25rem,4.4vw,4.5rem); color: var(--p-cream); }
/* Corners. Square takes every curve off the page (Edgars: cards, buttons, the nav); Soft keeps a 2 px break. */
html.theme-ethpq[data-corners="soft"] { --corner: 2px; }
html.theme-ethpq[data-corners="square"] { --corner: 0px; }
html.theme-ethpq:is([data-corners="soft"], [data-corners="square"]) body * { border-radius: var(--corner) !important; }
html.theme-ethpq { --hero-face: "Geist Pixel Square", var(--pt-mono); --line: #35322b; }
html.theme-ethpq[data-hero-face="mono"] { --hero-face: "Geist Mono", ui-monospace, monospace; }
html.theme-ethpq[data-hero-face="title"] { --hero-face: var(--pt-title-face); }
/* The hero line in two lines, in the hero face, at the size the script fits to the column. The numbers share the face. */
html.theme-ethpq[data-titles="tech"] .want-headline.pt-title { font-family: var(--hero-face) !important; font-size: var(--hero-fs, 64px) !important; font-weight: 400 !important; letter-spacing: 0 !important; line-height: .96 !important; white-space: nowrap; }
html.theme-ethpq[data-titles="tech"] .want-headline em.pt-title { font: inherit !important; letter-spacing: inherit !important; }
html.theme-ethpq[data-titles="tech"] .initiative-numbers dd { font-family: var(--data-face) !important; font-weight: 400 !important; letter-spacing: 0 !important; }
/* Buttons: less padding, and the same space above and below the capitals (the line box is trimmed to them). */
/* Buttons (round 11): 44 px tall, smaller type; the main call to action always on the right. Stacked on phones, it comes first. */
html.theme-ethpq :is(.initiative-hero .actions, .motto-actions, .initiative-agent .actions) .button { display: inline-flex !important; align-items: center; justify-content: center; box-sizing: border-box; min-height: 0 !important; height: 44px; padding: 0 20px !important; font-size: .8125rem !important; line-height: 1 !important; white-space: nowrap; }
html.theme-ethpq :is(.initiative-hero .actions, .motto-actions) > .button:not(.secondary) { order: 2; }
@media (max-width: 700px) {
  html.theme-ethpq :is(.initiative-hero .actions, .motto-actions) { display: flex !important; flex-direction: column-reverse; align-items: stretch; gap: 12px !important; width: 100%; }
  html.theme-ethpq :is(.initiative-hero .actions, .motto-actions) > .button { flex: none !important; width: 100%; height: 48px; margin: 0 !important; padding: 0 16px !important; font-size: .875rem !important; }
}
html.theme-ethpq[data-titles="tech"] .want-headline em::after { content: none; }
/* Reticle */
.pt-grid { position: absolute; left: 0; top: 0; width: 100%; z-index: 1; pointer-events: none; }
.pt-grid i { position: absolute; background: var(--line); }
.pt-grid b { position: absolute; width: 13px; height: 13px; margin: -6px 0 0 -6px; }
.pt-grid b::before, .pt-grid b::after { content: ""; position: absolute; background: var(--quiet); }
.pt-grid b::before { left: 6px; top: 0; width: 1px; height: 13px; }
.pt-grid b::after { left: 0; top: 6px; width: 13px; height: 1px; }
@media print { .pt-grid { display: none; } }
/* The menu: one bar from rail to rail, held at the top of the window. */
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar { position: sticky; top: 0; z-index: 40; box-sizing: border-box; width: var(--grid-w, 100%); max-width: none; margin: 0 auto; padding: 0; gap: 0; justify-content: space-between; align-items: stretch; min-height: 56px; border: 1px solid var(--line); border-top: 0; border-radius: 0; background: rgba(15,14,13,.88); }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar .lockup { display: flex; align-items: center; align-self: stretch; height: auto; margin: 0; padding: 0 20px; border-right: 1px solid var(--line); }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar { height: 56px; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar nav { align-self: stretch; align-items: stretch; flex: 1 1 auto; width: auto !important; height: auto !important; max-width: none; margin: 0; gap: 0; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar nav a { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; height: auto !important; padding: 0 clamp(10px, 1.3vw, 20px); line-height: 1; white-space: nowrap; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar nav a + a { border-left: 1px solid var(--line); }
@media (hover: hover) and (pointer: fine) { html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar nav a:hover { background: #1a1916; } }
html.theme-ethpq[data-grid="on"][data-nav-fold] .initiative-header.pn-bar .pn-toggle { align-self: stretch; flex: 0 0 55px; width: 55px; height: auto; min-height: 0; margin-left: auto; padding: 0; border: 0; border-left: 1px solid var(--line); background: none; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar > .button, html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar .header-actions .button { align-self: stretch; align-items: center; min-height: 0; height: auto; margin: 0; padding: 0 22px; line-height: 1; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar .header-actions { align-self: stretch; margin: 0; }
html.theme-ethpq[data-grid="on"] .initiative-header { margin-bottom: 0; }
html.theme-ethpq[data-grid="on"] .initiative-hero { padding-top: clamp(2rem, 4vw, 3.5rem); }
@media (min-width: 901px) { html.theme-ethpq[data-grid="on"] .initiative-hero > img { align-self: center; margin-bottom: clamp(1.5rem, 3vw, 3rem); } }
/* The numbers: three cells of the reticle, out to the rails, not three boxes. */
html.theme-ethpq[data-grid="on"] .initiative-hero > .initiative-numbers { margin-inline: calc(-1 * var(--grid-in, 0px)); }
html.theme-ethpq[data-grid="on"] .initiative-hero .initiative-numbers dl { gap: 0; }
html.theme-ethpq[data-grid="on"] .initiative-hero .initiative-numbers dl > div:nth-child(n) { display: flex; flex-direction: column-reverse; align-items: flex-start; justify-content: flex-end; gap: .5rem; padding: clamp(1rem, 1.6vw, 1.5rem) clamp(1rem, 2vw, 2rem); text-align: left; background: none; border: 0; border-left: 1px solid var(--line); }
html.theme-ethpq[data-grid="on"] .initiative-hero .initiative-numbers dl > div:first-child { border-left: 0; }
html.theme-ethpq[data-grid="on"] .initiative-hero .initiative-numbers dt { color: var(--quiet); }
/* Track cards: cells of one grid, out to the rails, sharing their lines. */
html.theme-ethpq[data-grid="on"] .initiative-why > .track-strip { gap: 1px; margin-inline: calc(1px - var(--grid-in, 0px)); }
html.theme-ethpq[data-grid="on"] .track-strip > a:nth-of-type(n) { background: none; border: 0; outline: 1px solid var(--line); outline-offset: 0; }
@media (hover: hover) and (pointer: fine) { html.theme-ethpq[data-grid="on"] .track-strip > a:nth-of-type(n):hover { background-color: #191815; } }
/* The bar (round 11): 52 px, a smaller logo and button; anything you tap stays 44 px or more. */
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar { height: 52px; min-height: 52px; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar .lockup { --logo: 1.5rem; padding: 0 18px; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar > .button { padding: 0 18px !important; font-size: .75rem !important; letter-spacing: .04em; min-height: 0 !important; height: auto !important; }
html.theme-ethpq[data-grid="on"] .initiative-header.pn-bar nav a { font-size: .75rem; }
html.theme-ethpq[data-grid="on"][data-nav-fold] .initiative-header.pn-bar .pn-toggle { flex-basis: 51px; width: 51px; min-width: 51px; }
/* The menu (round 11): one solid sheet under the bar, rail to rail, down to the bottom of the window. No icons, big links, no glass. */
html.theme-ethpq[data-grid="on"] .pn-sheet.pn-drop { margin-top: -8px; height: calc(100dvh - var(--pn-y, 60px) + 8px); max-height: none; overflow-y: auto; align-content: start; gap: 0; padding: 0; border: 1px solid var(--line); border-top: 0; border-radius: 0; background: var(--p-ink, #0f0e0d); -webkit-backdrop-filter: none; backdrop-filter: none; box-shadow: none; }
html.theme-ethpq[data-grid="on"] .pn-drop .pn-item { min-height: 64px; padding: 0 20px; gap: 0; border-radius: 0; border-bottom: 1px solid var(--line); font-size: 1.25rem; }
html.theme-ethpq[data-grid="on"] .pn-drop .pn-item svg { display: none; }
html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts { grid-auto-flow: row; grid-auto-columns: auto; grid-template-columns: minmax(0, 1fr); gap: 10px; margin: 0; padding: 20px; }
html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts .button { display: flex; align-items: center; justify-content: center; height: 52px; min-height: 0; font-size: .875rem; }
html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts .button:not(.secondary) { order: -1; }
/* The hero split (round 11): the words on the left half, the monkey filling the right half down to the numbers line. */
@media (min-width: 901px) {
  html.theme-ethpq[data-grid="on"][data-hero-split="split"] .initiative-hero { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) !important; grid-template-rows: minmax(2rem, 1fr) auto auto minmax(2rem, 1fr) auto !important; column-gap: 0 !important; row-gap: 0 !important; min-height: min(calc(100svh - 52px), 64vw); margin-inline: calc(-1 * var(--grid-in, 0px)); padding: 0 !important; }
  /* The monkey is always centred in his half, never stuck to the top or the bottom (Pablo, 9 Dec). */
  html.theme-ethpq[data-grid="on"][data-hero-split="split"] .initiative-hero > .hero-title { grid-column: 1 !important; grid-row: 2 !important; align-self: end; margin: 0 !important; padding: 0 var(--grid-in, 36px) !important; }
  html.theme-ethpq[data-grid="on"][data-hero-split="split"] .initiative-hero > .hero-pitch { grid-column: 1 !important; grid-row: 3 !important; align-self: start; margin: 0 !important; padding: 0 var(--grid-in, 36px) !important; }
  html.theme-ethpq[data-grid="on"][data-hero-split="split"] .initiative-hero .hero-lede { margin: clamp(1.5rem, 2.5vw, 2.25rem) 0 !important; max-width: 34em; }
  html.theme-ethpq[data-grid="on"][data-hero-split="split"] .initiative-hero > img { position: relative !important; z-index: 0; grid-column: 2 !important; grid-row: 1 / 5 !important; align-self: stretch !important; justify-self: stretch !important; box-sizing: border-box; width: 100% !important; height: 100% !important; min-height: 0; max-width: none !important; aspect-ratio: auto !important; inset: auto !important; margin: 0 !important; padding: clamp(2rem, 4vw, 4rem) clamp(1rem, 2.5vw, 2.5rem); object-fit: contain !important; object-position: center center !important; border-left: 1px solid var(--line); }
  html.theme-ethpq[data-grid="on"][data-hero-split="split"] .initiative-hero > .initiative-numbers { grid-column: 1 / -1 !important; grid-row: 5 !important; margin: 0 !important; }
}
/* Tracks: one row of five from 901 px (three by two when there are six), smaller icons, one padding for the card and its NEW tag. */
html.theme-ethpq .track-strip > a:nth-of-type(n) { --cp: clamp(16px, 1.5vw, 22px); --ih: 28px; padding: var(--cp); }
html.theme-ethpq .track-strip > a::before, html.theme-ethpq .track-strip > a:hover::before { width: var(--ih); height: var(--ih); }
html.theme-ethpq .track-strip > a > .track-new { grid-row: auto !important; grid-column: auto !important; top: calc(var(--cp) + (var(--ih) - 20px) / 2) !important; right: var(--cp) !important; }
@media (min-width: 901px) {
  html.theme-ethpq .initiative-why > .track-strip { grid-template-columns: repeat(5, minmax(0, 1fr)) !important; }
  /* Six tracks: three by two, and all six on one row where there is room for them. */
  html.theme-ethpq .initiative-why > .track-strip:has(> a:nth-of-type(6)) { grid-template-columns: repeat(3, minmax(0, 1fr)) !important; }
  html.theme-ethpq .initiative-why > .track-strip > a:nth-of-type(n) { grid-column: auto !important; grid-row: auto !important; }
  html.theme-ethpq .track-strip > a:has(> .track-new) strong { padding-right: 0; }
}
/* The sixth track, Cryptographic Theory: the atom (Central Icons), in the same line and blue as the other five. */
html.theme-ethpq .track-strip > a:nth-of-type(6)::before { background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='48' height='48' viewBox='0 0 24 24' fill='none'%3E%3Cpath d='M19.7074 4.29256C21.329 5.91416 19.1929 10.6795 14.9362 14.9362C10.6795 19.1929 5.91416 21.329 4.29256 19.7074C2.67096 18.0858 4.80713 13.3205 9.06383 9.06383C13.3205 4.80713 18.0858 2.67096 19.7074 4.29256Z' stroke='%237488E2' stroke-width='2'/%3E%3Cpath d='M19.7074 19.7074C18.0858 21.329 13.3205 19.1929 9.06383 14.9362C4.80713 10.6795 2.67096 5.91416 4.29256 4.29256C5.91416 2.67096 10.6795 4.80713 14.9362 9.06383C19.1929 13.3205 21.329 18.0858 19.7074 19.7074Z' stroke='%237488E2' stroke-width='2'/%3E%3C/svg%3E"); }
@media (min-width: 1280px) { html.theme-ethpq .initiative-why > .track-strip:has(> a:nth-of-type(6)) { grid-template-columns: repeat(6, minmax(0, 1fr)) !important; } }
/* The line under the hero is always in the mono face, whatever its size, so the hero has one face for the words and one for the line. */
html.theme-ethpq[data-titles="tech"] .want-sub.pt-title { font-family: var(--pt-mono) !important; font-weight: 500 !important; font-size: clamp(1rem, 1.6vw, 1.5rem) !important; letter-spacing: .02em !important; line-height: 1.2 !important; }
@media (max-width: 560px) { html.theme-ethpq[data-titles="tech"] .initiative-numbers dd { font-size: 2.25rem !important; } }
/* ===== Type system (round 12). Two families, one scale, sentence case. Every text role on the page is listed once.
   Scale: display (fitted, max 120) / 48 h2 / 24 h3 / 18 title / 20 lede / 16 body / 14 ui / 12 label. Numbers 48 and 32. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) { font-synthesis: none; -webkit-font-smoothing: antialiased; --ts-sans: "Geist", ui-sans-serif, system-ui, sans-serif; --ts-mono: "Geist Mono", ui-monospace, Menlo, monospace; --ts-serif: "Geist Serif", Georgia, serif; }
html.theme-ethpq[data-type="paper"] { --ts-head: var(--ts-serif); --ts-head-w: 400; --ts-head-ls: -.015em; --ts-ui: var(--ts-sans); --ts-ui-w: 500; --ts-ui-tt: none; --ts-ui-ls: 0; --ts-label: var(--ts-sans); --ts-label-tt: none; --ts-label-ls: 0; --ts-label-fs: 13px; --ts-num: var(--ts-serif); --ts-num-w: 400; }
html.theme-ethpq[data-type="tech"] { --ts-head: var(--ts-sans); --ts-head-w: 600; --ts-head-ls: -.035em; --ts-ui: var(--ts-mono); --ts-ui-w: 500; --ts-ui-tt: uppercase; --ts-ui-ls: .04em; --ts-label: var(--ts-mono); --ts-label-tt: uppercase; --ts-label-ls: .06em; --ts-label-fs: 12px; --ts-num: var(--ts-mono); --ts-num-w: 400; }
/* Nothing shouts by default; only the tech system's small labels and UI go to capitals. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .pt-title { text-transform: none !important; letter-spacing: 0 !important; }
/* Catch-alls first, so every tagged text has a role even where the list below does not name it. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.pt-title[data-pt-kind="label"], .pt-title[data-pt-kind="mid"], .record-range, .map-legend span) { font-family: var(--ts-label) !important; font-weight: 500 !important; font-size: var(--ts-label-fs) !important; line-height: 1.35 !important; letter-spacing: var(--ts-label-ls) !important; text-transform: var(--ts-label-tt) !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .pt-title[data-pt-kind="big"] { font-family: var(--ts-num) !important; font-weight: var(--ts-num-w) !important; font-size: 32px !important; line-height: 1.1 !important; font-variant-numeric: tabular-nums; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(h3.pt-title, summary.pt-title, .agent-steps strong, main li h3) { font-family: var(--ts-sans) !important; font-weight: 600 !important; font-size: 18px !important; line-height: 1.3 !important; letter-spacing: -.01em !important; text-transform: none !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .initiative-leaders a { font-weight: 600 !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .reward-amount { font-size: clamp(17px, 1.2vw, 20px) !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.map-clock, .map-hint) { font-family: var(--ts-label) !important; font-weight: 500 !important; font-size: var(--ts-label-fs) !important; letter-spacing: var(--ts-label-ls) !important; text-transform: var(--ts-label-tt) !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .map-view { font-family: var(--ts-ui) !important; font-weight: var(--ts-ui-w) !important; font-size: 14px !important; letter-spacing: var(--ts-ui-ls) !important; text-transform: var(--ts-ui-tt) !important; }
html.theme-ethpq[data-type="paper"] .results-map svg text { font-family: var(--ts-sans) !important; text-transform: none !important; letter-spacing: 0 !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) h3.pt-title[data-pt-kind] { font-family: var(--ts-sans) !important; font-weight: 600 !important; font-size: 18px !important; letter-spacing: -.01em !important; text-transform: none !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .initiative-numbers dt::first-letter { text-transform: uppercase; }
html.theme-ethpq[data-type="tech"] .initiative-numbers dt::first-letter { text-transform: none; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .initiative-header.pn-bar > .button { font-family: var(--ts-ui) !important; font-weight: var(--ts-ui-w) !important; font-size: 14px !important; letter-spacing: var(--ts-ui-ls) !important; text-transform: var(--ts-ui-tt) !important; }
html.theme-ethpq[data-type="tech"] .initiative-header.pn-bar > .button { font-size: 13px !important; }
/* Display: the hero line. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.want-headline, .want-headline.pt-title, .want-headline em) { font-family: var(--ts-head) !important; font-weight: var(--ts-head-w) !important; font-style: normal !important; font-size: var(--hero-fs, 64px) !important; letter-spacing: calc(var(--ts-head-ls) * 1.4) !important; line-height: 1 !important; text-transform: none !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .want-headline em { font-size: inherit !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .want-sub, html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .want-sub.pt-title { font-family: var(--ts-sans) !important; font-weight: 500 !important; font-size: clamp(18px, 1.5vw, 22px) !important; line-height: 1.35 !important; letter-spacing: 0 !important; text-transform: none !important; margin-top: 24px !important; }
/* h2: every section title, one size. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(main h2, main h2.pt-title, .motto-line, .motto-line.pt-title, .motto-line span) { font-family: var(--ts-head) !important; font-weight: var(--ts-head-w) !important; font-size: clamp(32px, 1.4rem + 2vw, 48px) !important; line-height: 1.1 !important; letter-spacing: var(--ts-head-ls) !important; text-transform: none !important; text-wrap: balance; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .motto-line span { font-size: inherit !important; }
/* h3: group titles inside a section. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.strip-title, .strip-title.pt-title) { font-family: var(--ts-head) !important; font-weight: var(--ts-head-w) !important; font-size: 24px !important; line-height: 1.2 !important; letter-spacing: calc(var(--ts-head-ls) * .6) !important; text-transform: none !important; }
/* Title: the name of a thing (a point, a track, a step). Always the sans, semibold. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.why-points h3, .why-points h3.pt-title, .track-strip strong, .track-strip strong.pt-title, .reward-how h3) { font-family: var(--ts-sans) !important; font-weight: 600 !important; font-size: 18px !important; line-height: 1.3 !important; letter-spacing: -.01em !important; text-transform: none !important; }
/* Numbers: the figures that carry the page. Tabular so they never jiggle. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.initiative-numbers dd, .initiative-numbers dd.pt-title) { font-family: var(--ts-num) !important; font-weight: var(--ts-num-w) !important; font-size: clamp(36px, 1.6rem + 1.6vw, 48px) !important; line-height: 1 !important; letter-spacing: -.02em !important; font-variant-numeric: tabular-nums; text-transform: none !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.record-cut b, .record-cut b.pt-title, .reward-amount b, .reward-amount b.pt-title, .size-row b, .size-row b.pt-title, .initiative-leaders strong.pt-title) { font-family: var(--ts-num) !important; font-weight: var(--ts-num-w) !important; font-size: 32px !important; line-height: 1.1 !important; letter-spacing: -.01em !important; font-variant-numeric: tabular-nums; text-transform: none !important; }
/* UI: menu links, buttons, tabs, text links that act as buttons. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.initiative-header nav a, .initiative-header nav a.pt-title, .initiative-header .button, .button, .button.pt-title, .helps-pick, .helps-pick.pt-title, .next-links .text-link) { font-family: var(--ts-ui) !important; font-weight: var(--ts-ui-w) !important; font-size: 14px !important; letter-spacing: var(--ts-ui-ls) !important; text-transform: var(--ts-ui-tt) !important; }
html.theme-ethpq[data-type="tech"] :is(.initiative-header nav a, .initiative-header .button, .button, .next-links .text-link, .pn-acts .button) { font-size: 13px !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .helps-pick { font-size: 16px !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .pn-drop .pn-item { font-family: var(--ts-sans) !important; font-weight: 500 !important; font-size: 20px !important; text-transform: none !important; letter-spacing: -.01em !important; }
/* Labels: the quiet captions under numbers, the tag, hints, ranks. The smallest text on the page. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.initiative-numbers dt, .initiative-numbers dt.pt-title, .size-row span, .size-row span.pt-title, .track-new, .helps-hint, .helps-hint.pt-title, .record-cut p, dt.pt-title, .open-in-label, .next-label, .next-label.pt-title, .initiative-rank, .initiative-rank.pt-title) { font-family: var(--ts-label) !important; font-weight: 500 !important; font-size: var(--ts-label-fs) !important; line-height: 1.35 !important; letter-spacing: var(--ts-label-ls) !important; text-transform: var(--ts-label-tt) !important; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) .track-new { font-size: 11px !important; text-transform: uppercase !important; letter-spacing: .06em !important; font-family: var(--ts-mono) !important; }
/* Text: one lede size, one body size, one small size. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.hero-lede, .map-lead, .next-line, .reward-lead) { font-family: var(--ts-sans) !important; font-size: clamp(17px, 1.2vw, 20px) !important; line-height: 1.45 !important; max-width: 38em; text-wrap: pretty; }
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(.why-points p, .track-strip span span) { font-family: var(--ts-sans) !important; font-size: 15px !important; line-height: 1.5 !important; text-wrap: pretty; }
/* Code stays code, in the same mono as the system. */
html.theme-ethpq:is([data-type="paper"], [data-type="tech"]) :is(code, pre, .lean, .lean *) { font-family: var(--ts-mono) !important; }


/* Floating menu bar (round 13): it sits 12 px under the top of the window, only as wide as what it holds, centred.
   The links are packed with their own padding, so there is no stretched space between Tracks and the button. */
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar { top: 12px; width: fit-content; max-width: calc(100% - 24px); height: 48px; min-height: 48px; margin: 12px auto 0; border: 1px solid var(--line); background: rgba(15, 14, 13, .9); -webkit-backdrop-filter: blur(14px) saturate(1.2); backdrop-filter: blur(14px) saturate(1.2); box-shadow: 0 8px 24px rgba(0, 0, 0, .35); }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar .lockup { padding: 0 20px 0 16px; border-right: 0; }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav { flex: 0 0 auto; }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a { flex: 0 0 auto; padding: 0 14px; }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a + a { border-left: 0; }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a:last-child { margin-right: 10px; }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar > .button { margin: 5px 5px 5px 0; padding: 0 16px !important; }
@media (hover: hover) and (pointer: fine) { html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a:hover { background: none; color: var(--p-cream); } }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a { color: color-mix(in srgb, var(--p-cream) 72%, transparent); transition: color 150ms ease-out; }
html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a[aria-current] { color: var(--p-cream); }
@media (max-width: 1180px) {
  html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar nav a { padding: 0 10px; }
  html.theme-ethpq[data-grid="on"][data-bar="float"] .initiative-header.pn-bar .lockup { padding: 0 14px 0 14px; }
  html.theme-ethpq[data-type="tech"][data-bar="float"] .initiative-header.pn-bar :is(nav a, > .button) { font-size: 12px !important; letter-spacing: .03em !important; }
}
/* Folded (under 1,000 px): the same bar, full width inside the margins, name left and the square button right. */
html.theme-ethpq[data-grid="on"][data-bar="float"][data-nav-fold] .initiative-header.pn-bar { width: calc(100% - 24px); max-width: var(--grid-w, none); }
html.theme-ethpq[data-grid="on"][data-bar="float"][data-nav-fold] .initiative-header.pn-bar .pn-toggle { flex-basis: 46px; width: 46px; min-width: 46px; border-left: 1px solid var(--line); }
/* The open menu hangs 8 px under the floating bar, same width, down to 12 px above the bottom of the window. */
html.theme-ethpq[data-grid="on"][data-bar="float"] .pn-sheet.pn-drop { margin-top: 0; height: auto; max-height: calc(100dvh - var(--pn-y, 68px) - 12px); border-top: 1px solid var(--line); box-shadow: 0 16px 40px rgba(0, 0, 0, .45); }

/* Phone bar and menu (round 14, after goexponential.org): bigger everything. The bar is 64 px, flush to the top between
   the rails, the name 28 px, and a "Menu" button 44 px tall. The open menu fills the screen under the bar: links in Geist
   30 px, 56 px rows, no lines between them; the two buttons sit at the bottom, blue first. */
@media (max-width: 699px) {
  html.theme-ethpq[data-grid="on"][data-nav-fold] .initiative-header.pn-bar { top: 0; width: var(--grid-w, 100%) !important; max-width: none !important; height: 64px; min-height: 64px; margin: 0 auto; border: 1px solid var(--line); border-top: 0; box-shadow: none; background: rgba(15, 14, 13, .92); }
  html.theme-ethpq[data-grid="on"][data-nav-fold] .initiative-header.pn-bar .lockup { --logo: 1.75rem; padding: 0 20px; border-right: 0; }
  html.theme-ethpq[data-grid="on"][data-nav-fold] .initiative-header.pn-bar .pn-toggle { align-self: center; flex: 0 0 auto !important; width: auto !important; min-width: 0 !important; height: 44px !important; margin: 0 10px 0 auto !important; padding: 0 18px !important; border: 1px solid var(--line) !important; border-radius: 0; background: none; color: var(--p-cream); font: 500 16px/1 "Geist", ui-sans-serif, system-ui, sans-serif; letter-spacing: -.01em; }
  html.theme-ethpq[data-grid="on"][data-nav-fold] .pn-toggle::before { content: "Menu"; width: auto; height: auto; background: none; transform: none !important; }
  html.theme-ethpq[data-grid="on"][data-nav-fold] .pn-toggle::after { display: none; }
  html.theme-ethpq[data-grid="on"][data-nav-fold][data-nav-open="menu"] .pn-toggle { background: rgba(236, 230, 216, .08); }
  html.theme-ethpq[data-grid="on"][data-nav-fold][data-nav-open="menu"] .pn-toggle::before { content: "Close"; }
  html.theme-ethpq[data-grid="on"] .pn-sheet.pn-drop { display: flex; flex-direction: column; margin-top: -8px !important; height: calc(100dvh - var(--pn-y, 72px) + 8px) !important; max-height: none !important; padding: 0; border: 1px solid var(--line); border-top: 0; box-shadow: none; background: var(--p-ink, #0f0e0d); }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-item { flex: none; gap: 16px !important; min-height: 68px; padding: 0 20px; border: 0; border-bottom: 1px solid var(--line) !important; font: 500 30px/1.15 "Geist", ui-sans-serif, system-ui, sans-serif !important; letter-spacing: -.03em !important; color: var(--p-cream); text-transform: none !important; }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-item[aria-current=page] { background: none; color: var(--p-blue); }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-item svg { display: block !important; flex: none; width: 26px !important; height: 26px !important; color: var(--p-blue) !important; }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-item svg.pn-out { width: 18px !important; height: 18px !important; margin-left: auto; color: var(--quiet) !important; }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts { border-top: 0 !important; }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts { display: grid; margin-top: auto; padding: 16px 20px calc(16px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); gap: 10px; }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts .button.secondary { border-color: var(--line) !important; }
  html.theme-ethpq[data-grid="on"] .pn-drop .pn-acts .button { height: 52px; font: 500 16px/1 "Geist", ui-sans-serif, system-ui, sans-serif !important; letter-spacing: -.01em !important; text-transform: none !important; }
}

/* Footer (round 14): a section of the reticle like the others, not a lighter panel set in from the rails. It runs rail to rail,
   its words start where every section's words start, it does not slide up as it enters (that put the reticle line through its
   text), and the page ends where it ends. The closing band above gets room under its buttons. */
html.theme-ethpq[data-grid="on"] :is(.initiative-page + footer, .ethpq-foot) { box-sizing: border-box; width: var(--grid-w, 100%) !important; max-width: none !important; margin: 0 auto !important; padding: clamp(3.5rem, 5vw, 6rem) var(--grid-in, 36px) clamp(2rem, 3vw, 3rem) !important; border: 0 !important; border-radius: 0 !important; background: none !important; box-shadow: none !important; clip-path: none !important; animation: none !important; transform: none !important; position: relative; z-index: 2; isolation: isolate; }
html.theme-ethpq[data-grid="on"] .initiative-page > .motto-band { padding-bottom: clamp(3.5rem, 6vw, 6rem) !important; }
html.theme-ethpq[data-grid="on"] .initiative-page > .motto-band::before { bottom: 0 !important; }`;
  document.head.append(Object.assign(document.createElement('style'), {textContent: css}));
  document.fonts?.ready.then(() => setTimeout(retitle, 0));

})();
