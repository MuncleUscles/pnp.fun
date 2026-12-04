// Links that open a desktop agent app with the instructions already in its composer.
// None of them sends anything: each app waits for the contributor to review and send.
// Claude: https://support.claude.com/en/articles/14729294-open-claude-desktop-with-a-link
// Codex: https://developers.openai.com/codex/app/commands
// Grok Build (formerly Cursor; it still claims cursor://): https://cursor.com/docs/reference/deeplinks
// Antigravity: https://antigravity.google/press/

const escape = text => String(text).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');

export const agentApps = [
  {id:'claude', name:'Claude', href: prompt => 'claude://code/new?q=' + encodeURIComponent(prompt)},
  {id:'codex', name:'Codex', href: prompt => 'codex://new?prompt=' + encodeURIComponent(prompt)},
  // The web form opens a page first, so it still says something when the app is missing.
  {id:'grok-build', name:'Grok Build', web:true, href: prompt => {
    const url = new URL('https://cursor.com/link/prompt');
    url.searchParams.set('text', prompt);
    return url.toString();
  }},
  {id:'antigravity', name:'Antigravity', href: prompt => 'antigravity://open?prompt=' + encodeURIComponent(prompt)},
];

export function agentAppsMarkup(prompt, id) {
  const links = agentApps.map(app =>
    `<li><a class="open-in-app" data-app="${app.id}" href="${escape(app.href(prompt))}"${app.web ? ' target="_blank" rel="noopener"' : ''}>${app.name}</a></li>`).join('');
  return `<div class="open-in"><p class="open-in-label" id="${id}">Open in</p><ul class="open-in-apps" aria-labelledby="${id}">${links}</ul>`
    + `<p class="fine open-in-note">Opens the app with these instructions filled in, ready for you to send. No app? Copy them instead.</p></div>`;
}

// Points every app link under root at the current instructions.
export function setAgentAppLinks(root, prompt) {
  for (const link of root?.querySelectorAll?.('a[data-app]') ?? []) {
    const app = agentApps.find(entry => entry.id === link.dataset.app);
    if (app) link.href = app.href(prompt);
  }
}
