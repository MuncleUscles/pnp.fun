import { abi } from 'genlayer-js';
import { digest } from '../src/security.mjs';
import { decodeStudioCalldata } from '../src/studio-client.mjs';
import { FinalizedExecutionError, finalizedNonExecution, studioTransactionStatus, validCanceledReceipt } from './runtime.mjs';

const RELEASABLE = new Set(['submitted', 'provisional', 'challenged', 'approved']);
const EXPIRATION_REASON = 'The unmerged PR closed, no longer matches its signed head or target branch, conflicts with the canonical branch (its submission path already exists there), or its signed base is no longer a bounded canonical ancestor. This decision and its statement reservation expire.';

export function blockedConsensusFailure(error, failure = String(error?.message ?? error)) {
  if (error?.code === 'STUDIO_REGISTER_DECIDED') return false;
  return ['WORKER_ATTESTATION_MISMATCH', 'STUDIO_FINALIZED_OUTCOME_INVALID', 'STUDIO_REGISTER_UNEXECUTED'].includes(error?.code) ||
    /UNDETERMINED|CANCELED|LEADER_TIMEOUT|VALIDATORS_TIMEOUT|Finalized execution failed|failed receipt verification|corrected attribution requires|attribution changed before impact/.test(failure);
}

export function claimFailureOutcome(report, error) {
  const registration = report.transactions.register;
  if (!report.record && error instanceof FinalizedExecutionError &&
      error.stage === 'register' && error.receipt.method === 'register' &&
      registration?.hash === error.hash && registration.failedReceipt?.hash === error.hash) {
    return {
      status: 'rejected',
      registrationRejection: {
        hash: error.hash,
        reason: error.reason ?? 'The finalized registration transaction failed execution.',
      },
    };
  }
  return {status: report.record?.status ?? (registration ? 'registration-pending' : report.attestation ? 'verifying' : 'invalid')};
}

// `isValidOpenClaimOnBranch` decides whether an open PR on its signed head and
// branch can still merge. It must throw on transient GitHub failures (never
// return false), so a 502 cannot release a valid registered claim. The default
// is the legacy exact-base rule.
export async function expireStaleUnmergedClaim({
  pr, claim, branchHead, registered, expirationStarted, confirmRegistration, readRecord, release,
  isValidOpenClaimOnBranch = async () => await branchHead(claim.branch) === claim.base,
}) {
  if (!expirationStarted) {
    if (pr.merged === true) return false;
    if (pr.merged !== false) throw Error('GitHub PR merge status is missing');
    if (pr.state === 'open' && pr.head.sha === claim.head && pr.base.ref === claim.branch &&
        await isValidOpenClaimOnBranch({ pr, claim }) === true) return false;
  }
  if (!registered) return true;

  await confirmRegistration();
  const record = await readRecord();
  // A journaled release may already be in flight even if the PR changed back.
  if (expirationStarted || RELEASABLE.has(record.status)) {
    await release(EXPIRATION_REASON);
    await readRecord();
  }
  return true;
}

// Studio ended a transaction in one of these states without running its call.
export const UNEXECUTED = new Set(['UNDETERMINED', 'CANCELED', 'LEADER_TIMEOUT', 'VALIDATORS_TIMEOUT']);
// The first release and at most three more. Past that the saved call is left for a person.
export const MAX_RELEASE_SENDS = 4;

// Each send is a distinct exact call, so receipt recovery never adopts a retired one.
export function releaseReason(reason, attempts) {
  return Array.isArray(attempts) && attempts.length ? `${reason} Release attempt ${attempts.length + 1}.` : reason;
}

const RELEASE_HASH = /^0x[a-f0-9]{64}$/i;
const RELEASE_METHODS = new Set(['release_unmerged', 'release_unadjudicated']);

function calldataBytes(rawBytes) {
  if (rawBytes instanceof Uint8Array) return rawBytes;
  if (!Array.isArray(rawBytes)) return null;
  const bytes = new Uint8Array(rawBytes.length);
  for (let i = 0; i < rawBytes.length; i++) {
    if (!Object.hasOwn(rawBytes, i) || !Number.isInteger(rawBytes[i]) || rawBytes[i] < 0 || rawBytes[i] > 255) return null;
    bytes[i] = rawBytes[i];
  }
  return bytes;
}

function matchesReleaseEntry(r, entry, reportId) {
  if (typeof entry.hash !== 'string' || !RELEASE_HASH.test(entry.hash)) return false;
  if (typeof r.hash !== 'string' || r.hash.toLowerCase() !== entry.hash.toLowerCase()) return false;
  if (!Object.hasOwn(entry, 'intent')) return true;
  const intent = entry.intent;
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return false;
  if (typeof intent.sender !== 'string' || typeof intent.address !== 'string' ||
      typeof intent.method !== 'string' || !RELEASE_METHODS.has(intent.method) ||
      typeof intent.argsSha256 !== 'string' || intent.independent !== false) return false;
  if (typeof r.from_address !== 'string' || r.from_address.toLowerCase() !== intent.sender.toLowerCase()) return false;
  if (typeof r.to_address !== 'string' || r.to_address.toLowerCase() !== intent.address.toLowerCase()) return false;
  const bytes = calldataBytes(r.data?.calldata?.raw);
  if (!bytes) return false;
  try {
    const decoded = decodeStudioCalldata(bytes);
    const entries = decoded instanceof Map
      ? [...decoded.entries()]
      : decoded && typeof decoded === 'object' && !Array.isArray(decoded)
        ? Object.entries(decoded)
        : null;
    if (!entries || entries.length !== 2) return false;
    const fields = new Map(entries);
    if (!fields.has('args') || (fields.has('method') === fields.has(''))) return false;
    const method = fields.has('method') ? fields.get('method') : fields.get('');
    const args = fields.get('args');
    if (method !== intent.method || !Array.isArray(args)) return false;
    if (typeof reportId === 'string' && args[0] !== reportId) return false;
    return digest(abi.calldata.encode(args)) === intent.argsSha256;
  } catch {
    return false;
  }
}

// The journal never sends an exact call twice. For a release that is too strict: a call
// Studio never executed, or one whose broadcast was reverted, would hold the slot for good.
// A second release is safe by contract. An id is never registered twice, and a release of a
// record that is no longer active fails, so a late first call cannot touch anything.
// This retires such a saved release so that the caller decides afresh from the PR and the
// native record. `readTransaction`, `transactionStatus` and `recordStatus` must read Studio,
// never the report. `readTransaction` requires a full Studio receipt object (never a bare
// status string) and recognizes CANCELED/FINALIZED non-execution outcomes bound to the saved
// entry hash and release intent. `transactionStatus` retains string status compatibility.
export async function retireUnexecutedRelease({ report, transactionStatus, readTransaction, recordStatus, save, now = Date.now }) {
  const entry = report.transactions.expire;
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || entry.receipt != null) return null;
  const attempts = report.releaseAttempts ?? [];
  if (!Array.isArray(attempts)) throw Error('Malformed release attempt journal');
  let cause;
  if (entry.failedReceipt != null) {
    // The call ran and failed. That settles the release only if another send already expired the record.
    if (await recordStatus() !== 'expired') return null;
    cause = 'record-already-expired';
  } else if (typeof entry.hash === 'string') {
    const raw = readTransaction ? await readTransaction(entry.hash) : await transactionStatus(entry.hash);
    if (typeof raw === 'string') {
      if (readTransaction || !UNEXECUTED.has(raw)) return null;
      cause = raw;
    } else {
      const status = studioTransactionStatus(raw);
      if (!matchesReleaseEntry(raw, entry, report.id)) return null;
      if (status === 'CANCELED') {
        if (!validCanceledReceipt(raw)) return null;
        cause = 'CANCELED';
      } else if (UNEXECUTED.has(status)) {
        cause = status;
      } else {
        const decision = status === 'FINALIZED' ? finalizedNonExecution(raw) : null;
        if (!decision) return null;
        cause = decision.outcome.toUpperCase();
      }
    }
  } else if (entry.transportFailure) {
    cause = 'studio-envelope-reverted';
  } else {
    return null; // A plain uncertain broadcast stays with the journal's nonce check.
  }
  if (cause !== 'record-already-expired' && attempts.length >= MAX_RELEASE_SENDS - 1) return null;
  report.releaseAttempts = [...attempts, { cause, retiredAt: new Date(now()).toISOString(), stage: entry }];
  delete report.transactions.expire;
  await save();
  return cause;
}
