// Progressive-enhancement client explorer for `#bricks` (`ethpq.org/research/#bricks`).
// Hydrates from same-origin `bricks.json`, supports live filtering, interlocking closure stack inspection,
// URL deep links (`#brick=<id>`, `#bricks-track=<track>`), and one-click `pnp snap` copying.
import {
  renderClosureStackHtml,
  renderMiniBrickCardHtml,
  renderInspectorHtml,
  count,
} from './bricks-library.mjs';

const PAGE_SIZE = 24;

function copyText(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  }
  return fallbackCopy(text);
}

function fallbackCopy(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  try {
    document.execCommand('copy');
  } finally {
    area.remove();
  }
  return Promise.resolve();
}

function brickSearchHaystack(brick) {
  return [
    brick.id,
    brick.pr ? `#${brick.pr}` : '',
    brick.pr ? String(brick.pr) : '',
    brick.track,
    brick.author,
    brick.title,
    brick.theorem,
    brick.call,
    ...(brick.imports ?? []),
    ...(brick.sockets?.inputs ?? []),
    ...(brick.sockets?.outputs ?? []),
    ...(brick.sockets?.upstreamSymbols ?? []),
  ].join(' ').toLowerCase();
}

function initBricksExplorer() {
  const section = document.getElementById('bricks');
  const root = section?.querySelector('[data-bricks-explorer]');
  if (!section || !root) return;

  const controls = root.querySelector('.bricks-controls');
  const trackBtns = [...root.querySelectorAll('[data-brick-track]')];
  const milestoneSelect = root.querySelector('[data-brick-milestone]');
  const searchInput = root.querySelector('[data-brick-search]');
  const countEl = root.querySelector('[data-brick-count]');
  const stackEl = root.querySelector('[data-brick-stack]');
  const gridEl = root.querySelector('[data-brick-grid]');
  const subEl = root.querySelector('[data-brick-catalog-sub]');
  const moreWrap = root.querySelector('[data-brick-more-wrap]');
  const moreBtn = root.querySelector('[data-brick-more]');
  const inspectorEl = root.querySelector('[data-brick-inspector]');

  // Wire copy-snap clicks immediately, even while SSR-only or before JSON finishes loading.
  root.addEventListener('click', async event => {
    const copyBtn = event.target.closest('[data-copy-snap]');
    if (!copyBtn) return;
    const cmd = copyBtn.getAttribute('data-copy-snap') || '';
    if (!cmd) return;
    await copyText(cmd);
    const prev = copyBtn.textContent;
    copyBtn.textContent = 'Copied!';
    copyBtn.setAttribute('data-copied', 'true');
    setTimeout(() => {
      copyBtn.textContent = prev;
      copyBtn.removeAttribute('data-copied');
    }, 1800);
  });

  const linkEl = section.querySelector('a[href$="bricks.json"]');
  const href = linkEl?.getAttribute('href');
  if (!href) return;

  let bricksUrl = '';
  try {
    bricksUrl = new URL(href, location.href).href;
  } catch {
    return;
  }

  let data = null;
  let byId = new Map();
  // The build pointed this page's app links at the site's own copy of the app; a redrawn panel follows them.
  const appBase = section.querySelector('a[href*="#/contributions"]')?.getAttribute('href')?.split('#/')[0] || '/';
  let limits = {
    maxImported: Number(root.dataset.maxImported || 32),
    maxClosureBytes: Number(root.dataset.maxClosureBytes || 1048576),
    appBase,
  };

  const state = {
    track: '',
    milestone: '',
    query: '',
    limit: PAGE_SIZE,
    activeId: root.querySelector('.bricks-stack-panel [data-brick-id]')?.dataset.brickId || '',
  };

  function getFilteredBricks() {
    if (!data) return [];
    const q = state.query.trim().toLowerCase();
    const terms = q ? q.split(/\s+/).filter(Boolean) : [];
    return data.bricks.filter(brick => {
      if (state.track && brick.track !== state.track) return false;
      if (state.milestone) {
        const ms = brick.plugsIntoOpenMilestones ?? [];
        if (!ms.some(m => m.id === state.milestone)) return false;
      }
      if (terms.length) {
        const hay = brick._haystack ?? (brick._haystack = brickSearchHaystack(brick));
        for (const term of terms) {
          if (!hay.includes(term)) return false;
        }
      }
      return true;
    });
  }

  function renderActive() {
    if (!data) return;
    const active = byId.get(state.activeId) ?? data.bricks[0];
    if (!active) return;
    state.activeId = active.id;
    if (stackEl) stackEl.innerHTML = renderClosureStackHtml(active, byId, limits);
    if (inspectorEl) inspectorEl.innerHTML = renderInspectorHtml(active, byId, limits);
    for (const btn of gridEl?.querySelectorAll('[data-brick-id]') ?? []) {
      const pressed = btn.getAttribute('data-brick-id') === state.activeId;
      btn.classList.toggle('is-active', pressed);
      btn.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    }
  }

  function renderList() {
    if (!data || !gridEl) return;
    const matches = getFilteredBricks();
    const visible = matches.slice(0, state.limit);

    for (const btn of trackBtns) {
      btn.setAttribute('aria-pressed', String((btn.dataset.brickTrack || '') === state.track));
    }
    if (milestoneSelect) milestoneSelect.value = state.milestone;
    if (countEl) {
      countEl.textContent = matches.length === data.bricks.length
        ? `${count(matches.length)} verified Lean proofs`
        : `${count(matches.length)} of ${count(data.bricks.length)} proofs`;
    }
    if (subEl) {
      subEl.textContent = matches.length
        ? `Showing ${count(visible.length)} of ${count(matches.length)} matching proofs`
        : 'No verified Lean proofs match those filters';
    }
    if (!visible.length) {
      gridEl.innerHTML = '<li class="brick-grid-empty">No matching proofs. Try clearing the search or switching tracks.</li>';
    } else {
      gridEl.innerHTML = visible.map(b => renderMiniBrickCardHtml(b, state.activeId)).join('');
    }
    if (moreWrap && moreBtn) {
      const remaining = matches.length - visible.length;
      moreWrap.hidden = remaining <= 0;
      if (remaining > 0) {
        moreBtn.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${count(remaining)} remaining)`;
      }
    }
  }

  function selectBrick(brickId, {scroll = false, syncHash = false} = {}) {
    if (!data || !byId.has(brickId)) return;
    state.activeId = brickId;
    renderActive();
    if (syncHash) {
      try {
        history.replaceState(null, '', `#brick=${encodeURIComponent(brickId)}`);
      } catch {
        location.hash = `brick=${encodeURIComponent(brickId)}`;
      }
    }
    if (scroll) {
      const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
      section.scrollIntoView({block: 'start', behavior: smooth ? 'smooth' : 'auto'});
    }
  }

  function applyHash({scroll = true} = {}) {
    const hash = location.hash || '';
    const brickMatch = /^#brick=([^&]+)/.exec(hash);
    if (brickMatch) {
      let id = '';
      try {
        id = decodeURIComponent(brickMatch[1]);
      } catch {
        id = brickMatch[1];
      }
      if (byId.has(id)) {
        const brick = byId.get(id);
        state.track = '';
        state.milestone = '';
        state.query = '';
        if (searchInput) searchInput.value = '';
        state.activeId = brick.id;
        renderList();
        renderActive();
        if (scroll) {
          const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
          section.scrollIntoView({block: 'start', behavior: smooth ? 'smooth' : 'auto'});
        }
        return;
      }
    }
    const trackMatch = /^#bricks-track=([a-z0-9-]+)/.exec(hash);
    if (trackMatch && trackBtns.some(btn => btn.dataset.brickTrack === trackMatch[1])) {
      state.track = trackMatch[1];
      state.limit = PAGE_SIZE;
      const filtered = getFilteredBricks();
      if (filtered.length) state.activeId = filtered[0].id;
      renderList();
      renderActive();
      if (scroll) {
        const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
        section.scrollIntoView({block: 'start', behavior: smooth ? 'smooth' : 'auto'});
      }
    }
  }

  root.addEventListener('click', event => {
    const brickBtn = event.target.closest('[data-brick-id]');
    if (brickBtn) {
      const id = brickBtn.getAttribute('data-brick-id');
      if (id && byId.has(id)) selectBrick(id, {syncHash: true});
      return;
    }
    const trackBtn = event.target.closest('[data-brick-track]');
    if (trackBtn) {
      state.track = trackBtn.getAttribute('data-brick-track') || '';
      state.limit = PAGE_SIZE;
      const matches = getFilteredBricks();
      if (matches.length && !matches.some(b => b.id === state.activeId)) {
        state.activeId = matches[0].id;
      }
      renderList();
      renderActive();
    }
  });

  milestoneSelect?.addEventListener('change', () => {
    state.milestone = milestoneSelect.value || '';
    state.limit = PAGE_SIZE;
    const matches = getFilteredBricks();
    if (matches.length && !matches.some(b => b.id === state.activeId)) {
      state.activeId = matches[0].id;
    }
    renderList();
    renderActive();
  });

  searchInput?.addEventListener('input', () => {
    state.query = searchInput.value || '';
    state.limit = PAGE_SIZE;
    renderList();
  });

  moreBtn?.addEventListener('click', () => {
    state.limit += PAGE_SIZE;
    renderList();
  });

  fetch(bricksUrl)
    .then(res => (res.ok ? res.json() : null))
    .then(payload => {
      if (!payload || !Array.isArray(payload.bricks) || !payload.bricks.length) return;
      data = payload;
      byId = new Map(payload.bricks.map(b => [b.id, b]));
      if (payload.limits) {
        limits = {
          maxImported: Number(payload.limits.maxImported || limits.maxImported),
          maxClosureBytes: Number(payload.limits.maxClosureBytes || limits.maxClosureBytes),
          appBase,
        };
      }
      if (controls) controls.hidden = false;
      if (!byId.has(state.activeId)) {
        state.activeId = payload.bricks[0].id;
      }
      renderList();
      renderActive();
      applyHash({scroll: true});
      addEventListener('hashchange', () => applyHash({scroll: true}));
    })
    .catch(() => {
      // Keep clean server-rendered fallback visible if bricks.json fails to load.
    });
}

initBricksExplorer();
