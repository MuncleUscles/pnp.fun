// Temporary: the Ethereum Foundation's 5× bug-bounty window. A break published in a pull request is
// not eligible, and our tracks take contributions as public pull requests. After BOUNTY_END every
// export here does nothing. The keyword check is a warning aid only; it cannot tell what a proof shows.
import {extractSurfaceTheorem} from './bricks-index.mjs';

export const BOUNTY_END = Date.parse('2027-01-07T23:59:59Z');
export const BOUNTY_TRACKS = ['pq-evm-blueprints', 'verified-ethereum', 'post-quantum-signatures', 'pq-theory'];
export const OVERRIDE_FLAG = '--not-a-break';
export const BOUNTY_NOTICE = "The Ethereum Foundation pays bug bounties, at 5× until 7 January 2027 23:59 UTC, for breaks in ethereum/lean-xmss-specs, ethereum/eth-xmss-vrf and the EIP-8483 registration contracts in ethereum/sys-asm. If your work finds a break in one of these, do not open a pull request. Report it through the Foundation's form at https://ethereum.org/bug-bounty/ first: a public pull request makes it ineligible for their bounty. You can submit the formal result here afterwards. Proofs about these targets are welcome as usual.";

// Matched anywhere, so identifiers such as PqRegistrationAdd or leanxmss.hex count; a bare xmss only
// where it starts a word or module name (Xmss.verify, XMSSSignature).
export const TARGET_PATTERNS = ['lean[-_]xmss[-_]specs', 'eth[-_]xmss[-_]vrf', 'sys[-_]asm', 'leanxmss', 'leanvrf', 'eip[-_ ]?8483', 'pqregistration', 'ethxmss', '(?<![a-z0-9])xmss'];
// Matched as whole words only, so unforgeability, unforgeable and soundness do not count.
export const BREAK_WORDS = ['counterexample', 'counter-example', 'forgery', 'forgeries', 'forged', 'exploit', 'exploits', 'vulnerability', 'vulnerabilities', 'vulnerable', 'unsound', 'refute', 'refutes', 'refuted', 'refutation', 'bypass', 'bypasses', 'does not verify', 'accepts an invalid'];

const targetRe = new RegExp(TARGET_PATTERNS.join('|'), 'i');
const breakRe = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${BREAK_WORDS.map(word => word.replaceAll(' ', '\\s+')).join('|')})(?![\\p{L}\\p{N}_])`, 'iu');

export const bountyWindowOpen = (track, now = Date.now()) => now <= BOUNTY_END && BOUNTY_TRACKS.includes(track);

// Spread into a command's JSON output.
export const bountyNoticeField = (track, now = Date.now()) => bountyWindowOpen(track, now) ? {bountyNotice:BOUNTY_NOTICE} : {};

export function looksLikeBountyBreak({texts = [], fileNames = []}) {
  const text = [...texts, ...fileNames.map(name => String(name ?? '').replaceAll('_', '-'))]
    .filter(value => typeof value === 'string').join('\n');
  return targetRe.test(text) && breakRe.test(text);
}

export function assertNotUnreportedBreak({track, texts, fileNames, override = false, now = Date.now()}) {
  // track null: a public note that names no track is checked too.
  const inScope = track === null ? now <= BOUNTY_END : bountyWindowOpen(track, now);
  if (override || !inScope || !looksLikeBountyBreak({texts, fileNames})) return;
  throw Error(`Stopped: this text names an Ethereum Foundation bounty target and uses break language. Nothing was posted or signed. ${BOUNTY_NOTICE} Do not put it in a public issue, comment or note either. If it is already public, report it through the form now and add no further detail. If you have confirmed that this result is not a break, rerun with ${OVERRIDE_FLAG}. This is a simple keyword check: it can be wrong both ways, and passing it does not mean a result is safe to publish.`);
}

// The parts of a local contribution that say what it establishes. limitations, prior_art and
// provenance are left out: they routinely name attacks the work does not claim.
export function contributionTexts(submission, artifactText, bundle) {
  const theorem = bundle?.theorem;
  return [
    submission?.title, submission?.claim, submission?.novelty, submission?.research_direction,
    submission?.evidence?.kind === 'research-note' ? artifactText : null,
    bundle?.statement, theorem, bundle?.source ? extractSurfaceTheorem(bundle.source, theorem) : null,
  ];
}
