import {createClient} from 'genlayer-js';
import {studionet} from 'genlayer-js/chains';
import {createDashboardReaders} from '../../src/dashboard-read.mjs';
import deployments from './wallet-tracks.json' with {type:'json'};
import {initiativeIds} from './initiative-activity.mjs';
import {followInitiativeActivity} from './initiative-live.mjs';

const trackContracts = Object.fromEntries(initiativeIds.map(id => [id,deployments[id].ledger]));
const {trackReads} = createDashboardReaders({client:createClient({chain:studionet}),trackContracts});
followInitiativeActivity(trackReads);
