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
      if (pqStatus) pqStatus.textContent = 'Copied. Paste the instructions into Codex, Claude Code, or Gemini CLI.';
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
