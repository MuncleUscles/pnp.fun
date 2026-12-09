import {randomBytes} from 'node:crypto';
import {
  COMMONS_CONFIG,
  COMMONS_DOMAIN,
  COMMONS_ISSUE,
  COMMONS_ISSUE_URL,
  COMMONS_KINDS,
  COMMONS_KIND_LABELS,
  COMMONS_MAX_COMMENT_BYTES,
  COMMONS_MAX_FUTURE_MS,
  COMMONS_MAX_REF_CHARS,
  COMMONS_MAX_TEXT_CHARS,
  COMMONS_MIN_TIMESTAMP_MS,
  COMMONS_NOTE_PREFIX,
  COMMONS_RATE_LIMIT_PER_HOUR,
  COMMONS_RATE_WINDOW_MS,
  COMMONS_REPOSITORY,
  COMMONS_TRACKS,
  COMMONS_TRACK_LABELS,
  COMMONS_URLS,
  UNTRUSTED_PEER_NOTE_WARNING,
  canonicalNotePayload,
  escapeHtml,
  escapePeerNoteWrapperBody,
  formatAttributionLabel,
  formatBoardOutput,
  isAllowedLinkUrl,
  linkifyText,
  lookupCreditedWallet,
  normalizeWallet,
  parseNoteComment,
  safeCommentUrl,
  sha256Hex,
  shortWallet,
  tokenizeNoteText,
  validateNotePayload,
  verifyNoteComment,
  verifyNotes,
} from './commons-core.mjs';

export {
  COMMONS_CONFIG,
  COMMONS_DOMAIN,
  COMMONS_ISSUE,
  COMMONS_ISSUE_URL,
  COMMONS_KINDS,
  COMMONS_KIND_LABELS,
  COMMONS_MAX_COMMENT_BYTES,
  COMMONS_MAX_FUTURE_MS,
  COMMONS_MAX_REF_CHARS,
  COMMONS_MAX_TEXT_CHARS,
  COMMONS_MIN_TIMESTAMP_MS,
  COMMONS_NOTE_PREFIX,
  COMMONS_RATE_LIMIT_PER_HOUR,
  COMMONS_RATE_WINDOW_MS,
  COMMONS_REPOSITORY,
  COMMONS_TRACKS,
  COMMONS_TRACK_LABELS,
  COMMONS_URLS,
  UNTRUSTED_PEER_NOTE_WARNING,
  canonicalNotePayload,
  escapeHtml,
  escapePeerNoteWrapperBody,
  formatAttributionLabel,
  formatBoardOutput,
  isAllowedLinkUrl,
  linkifyText,
  lookupCreditedWallet,
  normalizeWallet,
  parseNoteComment,
  safeCommentUrl,
  sha256Hex,
  shortWallet,
  tokenizeNoteText,
  validateNotePayload,
  verifyNoteComment,
  verifyNotes,
};

export function createNotePayload({
  text,
  kind,
  track,
  ref,
  wallet,
  now = Date.now(),
  nonce = randomBytes(16).toString('hex'),
}) {
  const cleanText = typeof text === 'string' ? text.replace(/\r\n?/g, '\n').trim() : text;
  const cleanWallet = normalizeWallet(wallet);
  const note = {
    version: 1,
    domain: COMMONS_DOMAIN,
    kind,
    ...(track !== undefined && track !== null && track !== '' ? {track} : {}),
    ...(ref !== undefined && ref !== null && ref !== '' ? {ref} : {}),
    text: cleanText,
    wallet: cleanWallet,
    timestamp: new Date(now).toISOString(),
    nonce,
  };
  validateNotePayload(note, {now});
  return note;
}

export function formatNoteComment(note, signature, {now = Date.now()} = {}) {
  const payload = canonicalNotePayload(note, {now});
  const hash = sha256Hex(payload);
  if (typeof signature !== 'string' || !/^0x[a-fA-F0-9]{130}$/.test(signature)) {
    throw Error('Commons note: valid hex EIP-191 signature required');
  }
  return `${COMMONS_NOTE_PREFIX} ${hash}\n\`\`\`json\n${JSON.stringify({note, signature}, null, 2)}\n\`\`\`\n`;
}

export async function signNote(account, input) {
  if (!account || typeof account.signMessage !== 'function' || !account.address) {
    throw Error('Commons note: local signer account required');
  }
  const now = input?.now ?? Date.now();
  const note = createNotePayload({...input, wallet: account.address, now});
  const payload = canonicalNotePayload(note, {now});
  const sha256 = sha256Hex(payload);
  const signature = await account.signMessage({message: payload});
  const body = formatNoteComment(note, signature, {now});
  return {note, signature, payload, sha256, body};
}

export async function fetchCommonsIssueComments({
  repository = COMMONS_REPOSITORY,
  issue = COMMONS_ISSUE,
  token = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
  maxPages = 10,
} = {}) {
  if (typeof fetchImpl !== 'function') throw Error('Fetch unavailable');
  const comments = [];
  for (let page = 1; page <= maxPages; page++) {
    const url = `https://api.github.com/repos/${repository}/issues/${Number(issue)}/comments?per_page=100&page=${page}`;
    const res = await fetchImpl(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(token ? {Authorization: `Bearer ${token}`} : {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res?.ok) {
      throw Error(`GitHub ${res?.status ?? 'error'} reading commons issue comments`);
    }
    const batch = await res.json();
    if (!Array.isArray(batch)) throw Error('Malformed GitHub comments response');
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  return comments;
}
