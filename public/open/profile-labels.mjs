// GitHub profile metadata is presentation-only. Ledger rows remain keyed by account ID.
export const validGitHubLogin = login => typeof login === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(login);
export function validProfileLabel(profile) {
 return profile && typeof profile.id === 'string' && /^[1-9][0-9]{0,15}$/.test(profile.id) &&
  validGitHubLogin(profile.login) &&
  Number.isSafeInteger(profile.checkedAt) && profile.checkedAt > 0;
}

// A renamed handle may point to a different person. Use the later observation
// when the providers disagree, and keep the native source for matching names.
export function displayProfile(native, github) {
 if (!native?.login) return github;
 if (github && github.login !== native.login && github.checkedAt > Number(native.username_checked_at)*1000) return github;
 return native;
}

export async function readProfileLabels(ids, request=fetch) {
 const labels=[];
 for (const id of new Set(ids)) {
  if (typeof id !== 'string' || !/^[1-9][0-9]{0,15}$/.test(id)) continue;
  try {
   const response=await request('https://api.github.com/user/'+id,{headers:{Accept:'application/vnd.github+json'},
    credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal:AbortSignal.timeout(3500)});
   if (response.status === 403 || response.status === 429 || response.status >= 500) break;
   if (!response.ok) continue;
   const profile=await response.json();
   const label={id,login:profile?.login,checkedAt:Date.now()};
   if (profile?.type==='User' && Number.isSafeInteger(profile.id) && String(profile.id)===id && validProfileLabel(label)) labels.push(label);
  } catch { break; }
 }
 return labels;
}
