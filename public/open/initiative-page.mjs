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
const progress = document.getElementById('progress');
let lastRead = Date.now(), busy = false;
async function refreshProgress() {
  if (!progress || document.hidden || busy || Date.now()-lastRead < 300000) return;
  busy = true;
  lastRead = Date.now();
  try {
    const response = await fetch('/ethereum-pq/progress.json',{cache:'no-cache',signal:AbortSignal.timeout(8000)});
    if (response.ok) {
      const markup = progressMarkup(await response.json());
      if (markup) progress.innerHTML = markup;
    }
  } catch { /* The HTML still contains the published results. */ }
  finally { busy = false; }
}
window.setInterval(refreshProgress,300000);
document.addEventListener('visibilitychange',refreshProgress);
