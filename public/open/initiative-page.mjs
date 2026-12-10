import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {createDashboardReaders} from '../../src/dashboard-read.mjs';
import deployments from './wallet-tracks.json' with {type:'json'};
import {initiativeIds} from './initiative-activity.mjs';
import {followInitiativeActivity} from './initiative-live.mjs';

const trackContracts = Object.fromEntries(initiativeIds.map(id => [id,deployments[id].ledger]));
const {trackReads} = createDashboardReaders({client:createClient({chain:studionet}),trackContracts});
followInitiativeActivity(trackReads);

import {progressMarkup} from './initiative-progress.mjs';
import {siteUrl, siteLinks} from './initiative-origin.mjs';
import {agentPrompt, agentTracks, platformGuide} from './agent-guide.mjs';
import {setAgentAppLinks} from './agent-apps.mjs';
import {resultsGlobe} from './results-globe.mjs';

const pqSelect = document.getElementById('pq-agent-track');
const pqText = document.getElementById('pq-agent-instructions');
const pqGuide = document.getElementById('pq-guide');
const pqCopy = document.getElementById('pq-copy');
const pqStatus = document.getElementById('pq-copy-status');
if (pqSelect && pqText) {
  pqSelect.addEventListener('change', () => {
    const id = pqSelect.value;
    const track = agentTracks.find(item => item.id === id);
    pqText.value = id === 'ethereum-pq' ? agentPrompt('ethereum-pq') : agentPrompt(track);
    setAgentAppLinks(pqText.closest('.agent-card'), pqText.value);
    if (pqGuide) pqGuide.href = track?.guide ?? platformGuide;
    if (pqStatus) pqStatus.textContent = '';
  });
}
if (pqCopy && pqText) {
  pqCopy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(pqText.value);
      if (pqStatus) pqStatus.textContent = 'Copied. Paste the instructions into your agent.';
    } catch {
      pqText.focus();
      pqText.select();
      if (pqStatus) pqStatus.textContent = 'Select and copy the instructions above, or share the full guide.';
    }
  });
}

const progress = document.getElementById('progress');
let lastRead = Date.now(), busy = false;
async function refreshProgress() {
  if (!progress || document.hidden || busy || Date.now()-lastRead < 300000) return;
  busy = true;
  lastRead = Date.now();
  try {
    const response = await fetch(siteUrl('/ethereum-pq/progress.json'),{cache:'no-cache',signal:AbortSignal.timeout(8000)});
    if (response.ok) {
      const markup = progressMarkup(await response.json());
      if (markup) progress.innerHTML = siteLinks(markup);
    }
  } catch { /* The HTML still contains the published results. */ }
  finally { busy = false; }
}
window.setInterval(refreshProgress,300000);
document.addEventListener('visibilitychange',refreshProgress);

// ethpq.org's five tracks come up one after another the first time their row is seen. The row is
// marked before it is on screen and again when it arrives; the stylesheet does the rest, and
// leaves the row alone when less motion is asked for.
const trackRow = document.querySelector('.theme-ethpq .track-strip');
if (trackRow && 'IntersectionObserver' in window) {
  trackRow.classList.add('deal');
  new IntersectionObserver((entries, observer) => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    trackRow.classList.add('dealt');
  }, {rootMargin:'0px 0px -12% 0px', threshold:.15}).observe(trackRow);
}

// The results map. It builds itself in merge order the first time it is scrolled to, and a slider
// replays it. Hovering a dot names the result and lights everything it builds on and everything
// built on it; a target's label lights its group; a project type above the map lights its targets.
// On a touch screen the first tap on a dot names it and a second opens its pull request.
const mapFigure = document.querySelector('.results-map');
if (mapFigure) {
  const forms = {lean:'Lean proof', note:'Research note', bytecode:'Bytecode record'};
  const views = [...mapFigure.querySelectorAll('svg')].map(svg => {
    const dots = [];
    for (const dot of svg.querySelectorAll('.map-dots circle')) dots[Number(dot.dataset.i)] = dot;
    const labels = [...svg.querySelectorAll('.map-label')];
    return {svg, dots, lines:[...svg.querySelectorAll('.map-links line')], labels, counts:labels.map(label => label.querySelector('.map-count'))};
  });
  // The build sizes each label's box for pnp.fun's typeface. ethpq.org sets the names wider (capitals,
  // tracking) and gives its boxes round corners, so there each box is redrawn around its text with
  // room to breathe: 18 units either side and 5 more above and below. A drawing that is not on
  // screen measures nothing and keeps its boxes.
  // The home page's layer (style.css, "the home page layer") sets the names in a narrower face, but the design's
  // boxes were drawn around the names as the theme sets them without it, and that is the width they keep: the
  // layer is switched off for the measuring and on again straight after, before anything is painted.
  if (document.documentElement.classList.contains('theme-ethpq')) {
    const root = document.documentElement, tone = root.getAttribute('data-tone');
    if (tone) root.removeAttribute('data-tone');
    for (const {labels} of views) for (const label of labels) {
      const rect = label.querySelector('rect'); if (!rect) continue;
      const text = Math.max(...[...label.querySelectorAll('text')].map(text => text.getComputedTextLength()));
      if (!text) continue;
      const need = Math.max(Math.ceil(text + 36), Number(rect.getAttribute('width')));
      rect.setAttribute('width', need); rect.setAttribute('x', -need / 2);
      rect.setAttribute('y', Number(rect.getAttribute('y')) - 5); rect.setAttribute('height', Number(rect.getAttribute('height')) + 10);
    }
    if (tone) root.setAttribute('data-tone', tone);
  }
  const bar = mapFigure.querySelector('.map-bar'), slider = bar?.querySelector('.map-time'), clock = bar?.querySelector('.map-clock');
  const showing = bar?.querySelector('.map-showing'), picks = [...document.querySelectorAll('.helps-pick')];
  const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tip = document.createElement('div');
  tip.className = 'map-tip';
  tip.hidden = true;
  tip.append(document.createElement('p'), document.createElement('p'));
  document.body.append(tip);
  let results, reading, wanted = null, shown = null;
  let order = [], rank = [], builds = [], built = [];   // merge order, and the links each way
  let pinned = null, hoverTargets = null, chain = null, frame = 0;

  const read = () => reading ??= fetch(siteUrl('/ethereum-pq/results-map.json'), {signal:AbortSignal.timeout(8000)})
    .then(response => response.ok ? response.json() : Promise.reject(new Error(String(response.status))))
    .then(json => {
      results = json;
      const count = json.nodes.length;
      order = json.nodes.map((_, index) => index).sort((a, b) => json.nodes[a][7] - json.nodes[b][7] || a - b);
      order.forEach((index, place) => { rank[index] = place; });
      builds = Array.from({length:count}, () => []);
      built = Array.from({length:count}, () => []);
      for (const [from, to] of json.edges ?? []) { builds[from]?.push(to); built[to]?.push(from); }
    })
    .catch(() => { reading = undefined; });

  // How much of the map is drawn: the first `count` results in merge order.
  const day = minutes => new Date(Date.parse(results.first) + minutes * 60000).toLocaleDateString('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
  const draw = upTo => {
    // Never outside the results there are: a frame can ask for a count just below zero.
    const count = Math.max(0, Math.min(order.length, Math.round(Number(upTo) || 0)));
    const totals = new Map();
    for (let place = 0; place < count; place += 1) { const target = results.nodes[order[place]][2]; totals.set(target, (totals.get(target) ?? 0) + 1); }
    for (const view of views) {
      view.dots.forEach((dot, index) => dot.classList.toggle('off', rank[index] >= count));
      view.lines.forEach((line, index) => { const [from, to] = results.edges[index]; line.classList.toggle('off', rank[from] >= count || rank[to] >= count); });
      view.labels.forEach((label, index) => {
        const total = totals.get(Number(label.dataset.target)) ?? 0;
        label.classList.toggle('off', !total);
        if (view.counts[index]) view.counts[index].textContent = total.toLocaleString('en-US') + (total === 1 ? ' result' : ' results');
      });
    }
    if (slider) slider.value = String(count);
    if (clock) clock.textContent = count ? day(results.nodes[order[count - 1]][7]) + ' · ' + count.toLocaleString('en-US') + (count === 1 ? ' result' : ' results') : day(0);
  };
  // The replay button runs at an even pace, to be watched. The first build is for someone scrolling past: it is
  // short and front-loaded (more than half the results within half a second), so the map is never seen empty.
  const play = (length = 6500, pace = part => part) => {
    cancelAnimationFrame(frame);
    const total = order.length, started = performance.now();
    const step = now => {
      // A frame's timestamp can be a little earlier than the click that started the replay.
      const part = Math.min(1, Math.max(0, (now - started) / length));
      draw(Math.round(pace(part) * total));
      if (part < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  };

  // What is lit: a hovered result's chain first, then a hovered label, then whatever is pinned.
  const paint = () => {
    if (!results) return;
    const targets = hoverTargets ?? pinned?.targets ?? null, focus = Boolean(chain || targets);
    const lit = index => chain ? chain.has(index) : targets.has(results.nodes[index][2]);
    for (const view of views) {
      view.svg.classList.toggle('focus', focus);
      view.dots.forEach((dot, index) => dot.classList.toggle('lit', focus && lit(index)));
      view.lines.forEach((line, index) => {
        const [from, to] = results.edges[index];
        line.classList.toggle('lit', focus && lit(from) && lit(to));
        line.classList.toggle('flow', Boolean(chain) && chain.has(from) && chain.has(to));
      });
      view.labels.forEach(label => label.classList.toggle('lit', focus && (Boolean(chain) || targets.has(Number(label.dataset.target)))));
    }
  };
  const pin = next => {
    pinned = next && pinned?.key === next.key ? null : next;
    for (const pick of picks) pick.setAttribute('aria-pressed', String(pinned?.key === 'for:' + pick.dataset.group));
    if (showing) {
      showing.hidden = !pinned;
      showing.firstElementChild.textContent = pinned?.text ?? '';
    }
    paint();
  };
  const follow = (start, links) => {
    const seen = new Set([start]), queue = [start];
    while (queue.length) for (const next of links[queue.pop()] ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); }
    return seen;
  };

  const hide = () => {
    wanted = null;
    tip.hidden = true;
    shown?.classList.remove('on');
    shown = null;
    if (chain) { chain = null; paint(); }
  };
  const show = async (dot, x, y) => {
    wanted = dot;
    if (!results) await read();
    const index = Number(dot.dataset.i), result = results?.nodes[index];
    if (!result || wanted !== dot) return;
    const [title, track, target, form, pr, by, used] = result;
    tip.firstChild.textContent = title;
    tip.lastChild.textContent = [forms[form] ?? form, target < 0 ? 'no named target' : 'targets ' + results.targets[target],
      (results.tracks[track] ?? track) + ', PR ' + pr, '@' + by, builds[index]?.length ? 'builds on ' + builds[index].length : '', used ? 'built on by ' + used : '',
      results.changed?.includes(index) ? 'changed upstream' : ''].filter(Boolean).join(' · ');
    tip.hidden = false;
    const width = tip.offsetWidth, height = tip.offsetHeight;
    tip.style.left = Math.max(8, Math.min(x + 14, window.innerWidth - width - 8)) + 'px';
    tip.style.top = (y + 18 + height > window.innerHeight ? Math.max(8, y - height - 12) : y + 18) + 'px';
    if (shown !== dot) {
      shown?.classList.remove('on');
      shown = dot;
      dot.classList.add('on');
      const all = new Set([...follow(index, builds), ...follow(index, built)]);
      chain = all.size > 1 ? all : null;
      paint();
    }
  };
  for (const view of views) {
    const {svg} = view;
    svg.addEventListener('pointermove', event => {
      if (event.pointerType !== 'mouse') return;
      const dot = event.target.closest('.map-dots circle'), label = event.target.closest('.map-label');
      if (dot) show(dot, event.clientX, event.clientY); else hide();
      const next = label && results ? Number(label.dataset.target) : null;
      if (next !== (hoverTargets ? [...hoverTargets][0] : null)) { hoverTargets = next === null ? null : new Set([next]); paint(); }
    });
    svg.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'mouse') return;
      hide();
      if (hoverTargets) { hoverTargets = null; paint(); }
    });
    svg.addEventListener('click', async event => {
      const label = event.target.closest('.map-label');
      if (label) {
        if (!results) await read();
        if (!results) return;
        const target = Number(label.dataset.target), name = results.targets[target];
        pin({key:'target:' + target, targets:new Set([target]), text: name ? 'Showing results that target ' + name + '.' : 'Showing results that name no target.'});
        return;
      }
      const dot = event.target.closest('.map-dots circle');
      if (!dot) return;
      if (shown !== dot) { show(dot, event.clientX, event.clientY); return; }
      const [, track, , , pr] = results?.nodes[Number(dot.dataset.i)] ?? [];
      if (/^[a-z0-9-]+$/.test(track ?? '') && Number.isInteger(pr)) window.open('https://github.com/MuncleUscles/' + track + '/pull/' + pr, '_blank', 'noopener');
    });
  }
  document.addEventListener('pointerdown', event => { if (!event.target.closest?.('.map-dots circle')) hide(); });
  window.addEventListener('scroll', hide, {passive:true});

  // A project type lights its targets, and brings the map into view when it is still below the fold.
  for (const pick of picks) pick.addEventListener('click', async () => {
    if (!results) await read();
    if (!results) return;
    const targets = new Set(pick.dataset.targets.split(' ').filter(Boolean).map(Number));
    pin({key:'for:' + pick.dataset.group, targets, text:'Showing results relevant to ' + pick.dataset.name.toLowerCase() + '.'});
    if (pinned && mapFigure.getBoundingClientRect().top > window.innerHeight * .55) pick.closest('section')?.scrollIntoView({block:'start', behavior: still ? 'auto' : 'smooth'});
  });
  showing?.querySelector('.map-all')?.addEventListener('click', () => pin(null));

  // The data is read as the map nears the screen; the build plays once, as soon as a tenth of the map is in view.
  let armed = false, played = false;
  const arm = async () => {
    if (armed) return;
    armed = true;
    await read();
    if (!results || !bar) return;
    bar.hidden = false;
    // ethpq.org shows the map as a globe that can be turned; the flat map is one button away.
    if (document.documentElement.classList.contains('theme-ethpq')) resultsGlobe({figure:mapFigure, views, results, still});
    slider?.addEventListener('input', () => { cancelAnimationFrame(frame); played = true; draw(Number(slider.value)); });
    bar.querySelector('.map-play')?.addEventListener('click', () => { played = true; play(); });
    if (still) { draw(order.length); return; }
    draw(0);
    new IntersectionObserver((entries, observer) => {
      if (!entries.some(entry => entry.isIntersecting)) return;
      observer.disconnect();
      if (!played) { played = true; play(2000, part => 1 - (1 - part) ** 3); }
    }, {threshold:.1}).observe(mapFigure);
  };
  if ('IntersectionObserver' in window) new IntersectionObserver((entries, observer) => {
    if (!entries.some(entry => entry.isIntersecting)) return;
    observer.disconnect();
    arm();
  }, {rootMargin:'120% 0px'}).observe(mapFigure);
}
