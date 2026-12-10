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
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const PICKS = {type: 'paper', bar: 'float', navScroll: 'full', grid: 'on', titleFace: 'serif', heroFace: 'title', heroSplit: 'split', monoFace: 'geist',
    dataFace: 'serif', buttonText: 'cream', titles: 'tech', textFont: 'geist', tone: 'dark', monkey: 'ink', trackIcons: 'solid', corners: 'square', helpsStart: 'all'};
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
  // Once now, as soon as the page is read, so titles are not left in the earlier face until every picture has loaded;
  // then again as before, when sizes have settled.
  retitle();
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
  // The menu itself is in ethpq-nav.js; it reads data-nav-scroll (set to full above: the bar stays whole on scroll).
  // The layer's rules are in style.css ("the home page layer", at the end), read from the same picks, which the page now carries from the start.
  document.fonts?.ready.then(() => setTimeout(retitle, 0));

})();
