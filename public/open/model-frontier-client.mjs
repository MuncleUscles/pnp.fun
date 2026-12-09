// Progressive-enhancement client controller for `ethpq.org/research/#frontier`:
// - Toggles `By Model` | `By Harness` across legend, ratchet step-chart dots, and scoreboard.
// - Switches Lean track filter tabs inside the scoreboard.
// - Renders interactive hover/focus/click tooltips using pure DOM `textContent` (never `innerHTML`).

function initModelFrontier() {
  const section = document.querySelector('[data-model-frontier]');
  if (!section) return;

  const modeButtons = [...section.querySelectorAll('[data-frontier-mode]')];
  const legends = [...section.querySelectorAll('[data-frontier-legend]')];
  const boards = [...section.querySelectorAll('[data-frontier-board]')];
  const dots = [...section.querySelectorAll('.frontier-dot')];
  const tip = section.querySelector('.frontier-tip');

  let activeMode = 'model';
  let activeTrack = 'all';

  function applyMode(mode) {
    activeMode = mode === 'harness' ? 'harness' : 'model';
    for (const btn of modeButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.frontierMode === activeMode));
    }
    for (const legend of legends) {
      legend.hidden = legend.dataset.frontierLegend !== activeMode;
    }
    for (const board of boards) {
      board.hidden = board.dataset.frontierBoard !== activeMode;
    }
    for (const dot of dots) {
      const nextFill = activeMode === 'harness' ? dot.dataset.harnessColor : dot.dataset.modelColor;
      if (nextFill) dot.setAttribute('fill', nextFill);
    }
    applyTrack(activeTrack);
  }

  function applyTrack(track) {
    activeTrack = track || 'all';
    for (const board of boards) {
      const tabs = [...board.querySelectorAll('[data-frontier-track-tab]')];
      const panels = [...board.querySelectorAll('[data-frontier-track]')];
      for (const tab of tabs) {
        tab.setAttribute('aria-pressed', String(tab.dataset.frontierTrackTab === activeTrack));
      }
      for (const panel of panels) {
        panel.hidden = panel.dataset.frontierTrack !== activeTrack;
      }
    }
  }

  function showTip(dot) {
    if (!tip || !dot) return;
    const contributor = dot.dataset.contributor || 'contributor';
    const model = dot.dataset.model || 'Unspecified';
    const harness = dot.dataset.harness || 'Unspecified';
    const value = dot.dataset.value || '';
    const delta = dot.dataset.delta || '';
    const unit = dot.dataset.unit || 'gas';
    const pr = dot.dataset.pr || '';
    const target = dot.dataset.target || '';

    tip.replaceChildren();
    const head = document.createElement('p');
    head.className = 'frontier-tip-head';
    head.textContent = `${target} · PR #${pr}`;

    const detail = document.createElement('p');
    detail.className = 'frontier-tip-meta';
    detail.textContent = `@${contributor} · ${model} · ${harness} · ${value} ${unit} · -Δ ${delta} ${unit}`;

    tip.append(head, detail);
    tip.hidden = false;

    const rect = dot.getBoundingClientRect();
    const left = Math.min(window.innerWidth - tip.offsetWidth - 12, Math.max(12, rect.left + rect.width / 2 - tip.offsetWidth / 2));
    const top = Math.max(12, rect.top - tip.offsetHeight - 10);
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  function hideTip() {
    if (tip) tip.hidden = true;
  }

  section.addEventListener('click', event => {
    const modeBtn = event.target.closest('[data-frontier-mode]');
    if (modeBtn) {
      applyMode(modeBtn.dataset.frontierMode);
      return;
    }
    const trackBtn = event.target.closest('[data-frontier-track-tab]');
    if (trackBtn) {
      applyTrack(trackBtn.dataset.frontierTrackTab);
    }
  });

  for (const dot of dots) {
    dot.addEventListener('mouseenter', () => showTip(dot));
    dot.addEventListener('focus', () => showTip(dot));
    dot.addEventListener('mouseleave', hideTip);
    dot.addEventListener('blur', hideTip);
  }
}

initModelFrontier();
