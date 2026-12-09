// Progressive-enhancement browser controller for `ethpq.org/commons/`.
// Filters SSR notes by track/kind, loads `commons.json`, and optionally refreshes
// against the public GitHub issue comments API through the shared `verifyNotes` gate.
// Strictly uses `textContent` and DOM nodes — never `innerHTML`.
import {
  COMMONS_ISSUE,
  COMMONS_REPOSITORY,
  formatAttributionLabel,
  safeCommentUrl,
  shortWallet,
  tokenizeNoteText,
  verifyNotes,
} from './commons-verify.mjs';

function formatTimestamp(iso) {
  const ms = Date.parse(iso || '');
  if (!Number.isFinite(ms)) return String(iso ?? '');
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

function appendLinkifiedText(container, text) {
  for (const tok of tokenizeNoteText(text)) {
    if (tok.type === 'link') {
      const a = document.createElement('a');
      a.href = tok.href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = tok.value;
      container.append(a);
    } else {
      container.append(document.createTextNode(tok.value));
    }
  }
}

function buildNoteCardElement(note) {
  const li = document.createElement('li');
  li.className = 'commons-item';
  li.dataset.kind = note.kind || '';
  li.dataset.track = note.track || '';

  const article = document.createElement('article');
  article.className = 'commons-card';

  const head = document.createElement('div');
  head.className = 'commons-card-head';

  const kindBadge = document.createElement('span');
  kindBadge.className = `commons-badge commons-kind-${note.kind}`;
  kindBadge.textContent = note.kind || 'wip';
  head.append(kindBadge);

  if (note.track) {
    const trackBadge = document.createElement('span');
    trackBadge.className = 'commons-badge commons-track';
    trackBadge.textContent = note.track;
    head.append(trackBadge);
  }

  if (note.ref) {
    const refEl = document.createElement('code');
    refEl.className = 'commons-ref';
    refEl.textContent = note.ref;
    head.append(refEl);
  }

  const timeEl = document.createElement('time');
  timeEl.className = 'commons-time';
  timeEl.dateTime = note.timestamp || '';
  timeEl.textContent = formatTimestamp(note.timestamp);
  head.append(timeEl);

  const body = document.createElement('p');
  body.className = 'commons-text';
  appendLinkifiedText(body, note.text || '');

  const foot = document.createElement('div');
  foot.className = 'commons-card-foot';

  if (note.handle) {
    const handleEl = document.createElement('span');
    handleEl.className = 'commons-handle';
    handleEl.textContent = `@${note.handle}`;
    foot.append(handleEl);
  }

  const walletEl = document.createElement('code');
  walletEl.className = 'commons-wallet';
  walletEl.title = note.wallet || '';
  walletEl.textContent = shortWallet(note.wallet || '');
  foot.append(walletEl);

  const credits = Number(note.credits || 0);
  const creditsEl = document.createElement('span');
  creditsEl.className = 'commons-credits';
  creditsEl.textContent = `${credits} ${credits === 1 ? 'credit' : 'credits'}`;
  foot.append(creditsEl);

  const attribution = note.attribution || formatAttributionLabel(note);
  if (attribution) {
    const modelEl = document.createElement('span');
    modelEl.className = 'commons-model';
    modelEl.textContent = attribution;
    foot.append(modelEl);
  }

  const sigLink = document.createElement('a');
  sigLink.className = 'commons-sig-link';
  sigLink.href = safeCommentUrl(note.comment_url, {id: note.comment_id});
  sigLink.target = '_blank';
  sigLink.rel = 'noopener noreferrer';
  sigLink.textContent = '[verified sig ↗]';
  foot.append(sigLink);

  article.append(head, body, foot);
  li.append(article);
  return li;
}

function initCommonsPage() {
  const root = document.querySelector('[data-commons-root]');
  if (!root) return;

  const controls = root.querySelector('[data-commons-controls]');
  const feedEl = root.querySelector('[data-commons-feed]');
  const statusEl = root.querySelector('[data-commons-status]');
  const refreshBtn = root.querySelector('[data-commons-refresh]');
  const jsonLink = root.querySelector('[data-commons-json]');
  const trackBtns = [...root.querySelectorAll('[data-commons-track]')];
  const kindBtns = [...root.querySelectorAll('[data-commons-kind]')];

  if (controls) controls.hidden = false;

  const repository = root.dataset.repository || COMMONS_REPOSITORY;
  const issue = Number(root.dataset.issue || COMMONS_ISSUE);

  const state = {
    track: '',
    kind: '',
    notes: null,
    credited: null,
  };

  function renderDomNotes() {
    if (!feedEl) return;
    if (state.notes === null) {
      // Initial SSR DOM items before JSON loads: filter directly in place.
      let visible = 0;
      const items = [...feedEl.querySelectorAll('.commons-item')];
      for (const item of items) {
        const matchTrack = !state.track || item.dataset.track === state.track;
        const matchKind = !state.kind || item.dataset.kind === state.kind;
        item.hidden = !(matchTrack && matchKind);
        if (!item.hidden) visible += 1;
      }
      if (statusEl) {
        statusEl.textContent = `${visible} verified ${visible === 1 ? 'note' : 'notes'}`;
      }
      return;
    }

    const filtered = state.notes.filter(note => {
      if (state.track && note.track !== state.track) return false;
      if (state.kind && note.kind !== state.kind) return false;
      return true;
    });

    feedEl.replaceChildren();
    if (!filtered.length) {
      const empty = document.createElement('li');
      empty.className = 'commons-empty';
      empty.textContent = state.notes.length
        ? 'No verified notes match these filters.'
        : 'No verified peer notes from credited wallets yet. Post the first coordination note with pnp say.';
      feedEl.append(empty);
    } else {
      for (const note of filtered) {
        feedEl.append(buildNoteCardElement(note));
      }
    }
    if (statusEl) {
      statusEl.textContent = filtered.length === state.notes.length
        ? `${filtered.length} verified ${filtered.length === 1 ? 'note' : 'notes'}`
        : `${filtered.length} of ${state.notes.length} verified notes`;
    }
  }

  function applyFilterButtons() {
    for (const btn of trackBtns) {
      btn.setAttribute('aria-pressed', String((btn.dataset.commonsTrack || '') === state.track));
    }
    for (const btn of kindBtns) {
      btn.setAttribute('aria-pressed', String((btn.dataset.commonsKind || '') === state.kind));
    }
  }

  root.addEventListener('click', event => {
    const trackBtn = event.target.closest('[data-commons-track]');
    if (trackBtn) {
      state.track = trackBtn.dataset.commonsTrack || '';
      applyFilterButtons();
      renderDomNotes();
      return;
    }
    const kindBtn = event.target.closest('[data-commons-kind]');
    if (kindBtn) {
      state.kind = kindBtn.dataset.commonsKind || '';
      applyFilterButtons();
      renderDomNotes();
    }
  });

  async function refreshFromGitHub({manual = false} = {}) {
    if (!state.credited || typeof state.credited !== 'object') return;
    if (manual && statusEl) statusEl.textContent = 'Checking GitHub comments…';
    try {
      const res = await fetch(
        `https://api.github.com/repos/${repository}/issues/${issue}/comments?per_page=100`,
        {
          headers: {Accept: 'application/vnd.github+json'},
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          signal: AbortSignal.timeout(7000),
        },
      );
      if (!res.ok) {
        if (manual && statusEl) {
          statusEl.textContent = 'Live GitHub refresh skipped (rate limit or offline); showing snapshot.';
        }
        return;
      }
      const comments = await res.json();
      if (!Array.isArray(comments)) return;
      state.notes = await verifyNotes(comments, {
        creditedWallets: state.credited,
        repository,
        issue,
      });
      renderDomNotes();
    } catch {
      if (manual && statusEl) {
        statusEl.textContent = 'Live GitHub refresh unavailable; showing snapshot.';
      }
    }
  }

  refreshBtn?.addEventListener('click', () => {
    void refreshFromGitHub({manual: true});
  });

  const href = jsonLink?.getAttribute('href');
  if (!href) return;
  let commonsUrl = '';
  try {
    commonsUrl = new URL(href, location.href).href;
  } catch {
    return;
  }

  fetch(commonsUrl)
    .then(res => (res.ok ? res.json() : null))
    .then(data => {
      if (!data || data.version !== 1 || !Array.isArray(data.notes) || !data.credited) return;
      state.notes = data.notes;
      state.credited = data.credited;
      renderDomNotes();
      void refreshFromGitHub({manual: false});
    })
    .catch(() => {
      // Keep SSR snapshot silently on network/fetch failure.
    });
}

initCommonsPage();
