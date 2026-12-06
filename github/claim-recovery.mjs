import { FinalizedExecutionError } from './runtime.mjs';

const RELEASABLE = new Set(['submitted', 'provisional', 'challenged', 'approved']);
const EXPIRATION_REASON = 'The unmerged PR closed, no longer matches its signed head or target branch, conflicts with the canonical branch (its submission path already exists there), or its signed base is no longer a bounded canonical ancestor. This decision and its statement reservation expire.';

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
