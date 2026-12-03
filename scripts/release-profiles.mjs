import {readProfileLabels,validProfileLabel} from '../public/open/profile-labels.mjs';

// This lookup runs only in the release builder. The website receives public names and timestamps.
export function releaseProfileRequest(token, request=fetch) {
  return (url,options) => {
    if (!/^https:\/\/api\.github\.com\/user\/[1-9][0-9]*$/.test(url)) throw Error('Unexpected public profile URL');
    const headers = {...options.headers};
    if (token) headers.Authorization = 'Bearer '+token;
    return request(url,{...options,headers,redirect:'error'});
  };
}

export async function releaseProfileLabels(ids,nativeAccounts,request,prior=[]) {
  const labels = new Map();
  function include(label) {
    if (ids.has(label.id) && validProfileLabel(label) && (labels.get(label.id)?.checkedAt ?? 0)<label.checkedAt) labels.set(label.id,label);
  }
  for(const label of prior) if(label)include(label);
  for(const row of nativeAccounts)include({id:String(row.github_author_id),login:row.login,checkedAt:Number(row.username_checked_at)*1000});
  for(const label of await readProfileLabels(ids,request)) include(label);
  return [...labels.values()];
}
