import {activityMarkup, collectInitiativeActivity, publishedActivity} from './initiative-activity.mjs';
import {siteUrl, siteLinks} from './initiative-origin.mjs';

export function followInitiativeActivity(readers) {
  const panel = document.querySelector('[data-initiative-activity]');
  if (!panel) return;
  let previous, running = false, inView = false, lastAttempt = 0;
  async function refresh() {
    if (!inView || document.hidden || running || Date.now()-lastAttempt < 300000) return;
    running = true;
    lastAttempt = Date.now();
    try {
      previous ??= await publishedActivity(siteUrl('/ethereum-pq/activity.json'));
      if (previous) panel.innerHTML = siteLinks(activityMarkup(previous));
      previous = await collectInitiativeActivity(readers, previous);
      panel.innerHTML = siteLinks(activityMarkup(previous));
    } catch { /* Keep the dated published totals when a Studio read is interrupted. */ }
    finally { running = false; }
  }
  new IntersectionObserver(([entry]) => { inView = entry.isIntersecting; void refresh(); }).observe(panel);
  document.addEventListener('visibilitychange',refresh);
  window.setInterval(refresh,300000);
}
