// A push to main changes what the site looks like, not what the ledgers hold. Such a build can
// republish the data files of the last deploy and make no Studio read at all. This module reads
// those files from a directory, and accepts them only if every one of them still describes the
// contracts, policies and tracks this build is configured for. Anything else is reported as
// unavailable, and the caller reads the ledgers instead.
import fs from 'node:fs';
import path from 'node:path';
import {canonical} from '../src/claim-format.mjs';
import {validateOpenSnapshot} from '../src/open-snapshot.mjs';
import {validateGitHubAccountsSnapshot} from '../src/github-accounts.mjs';
import {validateFederationSnapshot} from '../src/federation-snapshot.mjs';
import {initiativeTotals} from '../public/open/initiative-activity.mjs';
import deployments from '../public/open/wallet-tracks.json' with {type:'json'};

export class PublishedDataUnavailable extends Error {}

const unavailable = reason => new PublishedDataUnavailable(reason);
const same = (left, right) => canonical(left ?? null) === canonical(right ?? null);
const count = value => typeof value === 'string' && /^(0|[1-9][0-9]*)$/.test(value) && Number.isSafeInteger(Number(value));
const dated = value => typeof value === 'string' && Number.isFinite(Date.parse(value));

// The scheduled read is meant to keep the data current, but the scheduler runs it far less often
// than asked. Until this change every push read the ledgers, and that is what kept the site
// fresh. So a push republishes data only while it is recent, and reads the ledgers once it is
// older than the scheduled refresh cadence would have left it.
export const MAX_AGE = 4 * 60 * 60 * 1000;

const defaultValidators = {
  ledger: validateOpenSnapshot,
  accounts: validateGitHubAccountsSnapshot,
  federation: validateFederationSnapshot,
};

function validFeed(feed, id) {
  return feed && typeof feed === 'object' && feed.ledger === deployments[id]?.ledger && count(feed.count) && dated(feed.checkedAt) &&
    Number.isSafeInteger(feed.offset) && feed.offset >= 0 && Array.isArray(feed.rows) && feed.offset + feed.rows.length === Number(feed.count);
}

function validArchive(archive, ids) {
  if (archive?.version !== 1 || !archive.tracks || typeof archive.tracks !== 'object') return false;
  return Object.entries(archive.tracks).every(([id, track]) => ids.includes(id) && track?.ledger === deployments[id].ledger &&
    track.policy === deployments[id].policy && Array.isArray(track.rows) && dated(track.checkedAt));
}

// Returns the published files as text, to be written out unchanged, with the parsed values the
// build renders from. `trackIds` are the tracks other than the primary problem.
export function loadPublishedData({directory, problem, githubAccounts, federation = false, trackIds, trackProblems, validators = defaultValidators,
  now = Date.now(), maxAge = MAX_AGE}) {
  if (!directory || !fs.existsSync(directory)) throw unavailable('no earlier deploy was found');
  const files = {};
  const read = (name, required = true) => {
    const file = path.join(directory, name);
    if (!fs.existsSync(file)) {
      if (required) throw unavailable(name + ' was not published');
      return undefined;
    }
    const text = fs.readFileSync(file, 'utf8');
    try { files[name] = text; return JSON.parse(text); }
    catch { throw unavailable(name + ' is not JSON'); }
  };
  const check = (name, validate) => {
    try { return validate(); }
    catch (error) {
      if (error instanceof PublishedDataUnavailable) throw error;
      throw unavailable(name + ' no longer matches this release: ' + error.message);
    }
  };

  const site = read('problem.json');
  delete files['problem.json']; // Rebuilt for every release; only its data is carried over.
  if (site.preview !== false || !same(site.descriptor, problem.descriptor) || !same(site.deployment, problem.deployment) ||
      site.policyHash !== problem.policyHash || !same(site.policy, problem.policy))
    throw unavailable('the problem configuration changed since the last deploy');
  if (!same(site.githubAccounts, githubAccounts) || (site.federation === true) !== federation)
    throw unavailable('the account or attribution configuration changed since the last deploy');
  if (!same(site.trackProblems, trackProblems)) throw unavailable('a track configuration changed since the last deploy');
  const trackActivity = site.trackActivity ?? {};
  if (!same(Object.keys(trackActivity).sort(), [...trackIds].sort())) throw unavailable('the list of tracks changed since the last deploy');
  for (const id of trackIds) if (!validFeed(trackActivity[id], id)) throw unavailable('the published activity for ' + id + ' is not usable');
  const profileLabels = Array.isArray(site.profileLabels) ? site.profileLabels : [];

  const ledger = read('ledger-snapshot.json');
  check('ledger-snapshot.json', () => validators.ledger(ledger, problem));
  const captured = Date.parse(ledger.completedAt);
  if (!Number.isFinite(captured) || now - captured > maxAge) throw unavailable('the last ledger read is more than four hours old');
  let accounts, federationSnapshot;
  if (githubAccounts) {
    accounts = read('github-accounts-snapshot.json');
    check('github-accounts-snapshot.json', () => validators.accounts(accounts, githubAccounts));
  }
  if (federation) {
    federationSnapshot = read('federation-snapshot.json');
    check('federation-snapshot.json', () => validators.federation(federationSnapshot, {...problem, federation: true}));
  }
  const archive = read('contribution-archive.json');
  if (!validArchive(archive, [...trackIds, problem.descriptor.id])) throw unavailable('contribution-archive.json no longer matches this release');
  const initiativeActivity = read('ethereum-pq/activity.json');
  delete files['ethereum-pq/activity.json']; // Written again with the initiative pages.
  if (!check('ethereum-pq/activity.json', () => initiativeTotals(initiativeActivity))) throw unavailable('ethereum-pq/activity.json is incomplete');
  const trackFederations = {};
  for (const id of Object.keys(trackProblems)) {
    if (!trackProblems[id].federation) continue; // A ResearchV6 track publishes no attribution snapshot.
    const name = 'tracks/' + id + '/federation.json';
    trackFederations[id] = read(name);
    check(name, () => validators.federation(trackFederations[id], trackProblems[id]));
  }
  const progress = read('ethereum-pq/progress.json', false);
  delete files['ethereum-pq/progress.json']; // Rendered again from the carried-over feeds.
  return {files, accounts, federationSnapshot, trackActivity, archive, initiativeActivity, trackFederations, profileLabels, progress};
}
