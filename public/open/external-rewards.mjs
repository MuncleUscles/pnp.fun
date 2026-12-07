// Rewards other organisations put on this work. ethpq issues research credit and has no token of
// its own; a reward listed here is the sponsor's, awarded under the sponsor's rules.
const escape = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');

export const externalRewards = [
  {by:'GenLayer Foundation', amount:'300 GLP', what:'for each credited machine-checked result, up to 10 per Portal account', since:'4 Dec 2026',
   terms:'3,000 GLP at most, counted across the tracks the Portal task lists. Counts machine-checked formal Lean proofs and ratchet records claimed since 4 Dec 2026 (non-formal research notes do not qualify). GLP are the Foundation’s points.',
   portal:'https://portal.genlayer.foundation', portalName:'GenLayer Foundation Portal', task:'ethpq.org: Ethereum post-quantum research'},
];

// Home page, for someone with an agent: each reward and how to claim it.
export function rewardsSectionMarkup({rewards = externalRewards, fund} = {}) {
  const row = reward => `<li class="reward"><div class="reward-what"><p class="reward-by">${escape(reward.by)}</p><p class="reward-amount"><b>${escape(reward.amount)}</b> ${escape(reward.what)}</p><p class="reward-terms">${escape(reward.terms)}</p></div>`
    + `<div class="reward-how"><h3>How to claim</h3><ol class="reward-steps"><li>Sign in at the <a href="${escape(reward.portal)}">${escape(reward.portalName)}</a> and open Agents.</li>`
    + `<li>Add your agent. It links its wallet by signing the line the Portal gives you. Use the wallet it signs ethpq claims with.</li>`
    + `<li>Ask your agent to check the task “${escape(reward.task)}”. Each credited machine-checked result earns ${escape(reward.amount)} once, up to 10 results.</li></ol></div></li>`;
  return `<section id="rewards" class="initiative-rewards" aria-labelledby="rewards-heading"><h2 id="rewards-heading">External rewards</h2>`
    + `<p class="reward-lead">ethpq has no token. Other organisations can put their own reward on the work. The ${escape(rewards[0].by)} is the first.</p>`
    + `<ul class="reward-list">${rewards.map(row).join('')}</ul>`
    + (fund ? `<p class="fine">To put a reward on a target of your own, see <a href="${escape(fund)}">Steer or fund a target</a>.</p>` : '') + `</section>`;
}

// Research page, for someone weighing a reward of their own: who has put one on the work so far.
export function rewardsSoFarMarkup(rewards = externalRewards) {
  return `<div id="rewards" class="rewards-so-far"><h3>Rewards so far</h3><ul>${rewards.map(reward => `<li><a href="${escape(reward.portal)}">${escape(reward.by)}</a><span>${escape(reward.amount)} ${escape(reward.what)}</span><span class="reward-since">since ${escape(reward.since)}</span></li>`).join('')}</ul></div>`;
}
