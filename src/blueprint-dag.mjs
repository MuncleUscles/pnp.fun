// Collaborative Lean Blueprint DAG & Quantitative Synthesis-Record Engine (Wave 3 / Policy v8).
// Supports topological scheduling, lock-free multi-agent lease claiming, dynamic
// 6-kernel-verified sub-blueprint decomposition (SubGoal_1 -> ... -> SubGoal_k -> TargetNode),
// and strictly monotone synthesis-record frontier ratchets (evm_gas, and_gates, sig_bytes).

import {isHash, sha256, stableJSON} from './trunk-checkpoint.mjs';

export const BLUEPRINT_SCHEMA = 'blueprint-dag.v1';
export const NODE_KINDS = Object.freeze(['spec', 'lemma', 'evm-refinement', 'synthesis-record', 'redteam']);
export const NODE_STATUSES = Object.freeze(['pending', 'ready', 'claimed', 'proved', 'decomposed', 'refuted']);
export const SYNTHESIS_METRICS = Object.freeze(['evm_gas', 'and_gates', 'sig_bytes']);
export const REQUIRED_KERNELS = Object.freeze([
  'leanchecker',
  'leanchecker-paranoid',
  'lean4lean',
  'nanoda',
  'con-leche',
  'con-ron',
]);
export const ALLOWED_AXIOMS = Object.freeze(['propext', 'Classical.choice', 'Quot.sound']);

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/;

function need(ok, message) {
  if (!ok) {
    throw new Error(`Blueprint DAG: ${message}`);
  }
}

function toMs(now) {
  if (typeof now === 'number' && Number.isFinite(now)) return now;
  if (typeof now === 'string') {
    const parsed = Date.parse(now);
    need(!Number.isNaN(parsed), `invalid timestamp: ${now}`);
    return parsed;
  }
  if (now instanceof Date) return now.getTime();
  throw new Error('Blueprint DAG: valid timestamp required');
}

function cloneDag(dag) {
  return structuredClone(dag);
}

function findCyclePath(nodesById) {
  const state = new Map(); // 0=unvisited, 1=visiting, 2=done
  const stack = [];
  for (const id of nodesById.keys()) {
    if (state.get(id) === 2) continue;
    const dfs = (cur) => {
      state.set(cur, 1);
      stack.push(cur);
      const node = nodesById.get(cur);
      for (const dep of node.dependsOn) {
        if (state.get(dep) === 1) {
          const idx = stack.indexOf(dep);
          return [...stack.slice(idx), dep];
        }
        if (!state.has(dep)) {
          const cycle = dfs(dep);
          if (cycle) return cycle;
        }
      }
      stack.pop();
      state.set(cur, 2);
      return null;
    };
    const found = dfs(id);
    if (found) return found;
  }
  return [];
}

/** Validate a `blueprint-dag.v1` manifest and compute its topological order and layers. */
export function validateBlueprintDag(dag) {
  need(dag && typeof dag === 'object' && !Array.isArray(dag), 'DAG object required');
  need(dag.schema === BLUEPRINT_SCHEMA, `expected schema ${BLUEPRINT_SCHEMA}`);
  need(typeof dag.id === 'string' && ID_RE.test(dag.id), 'valid blueprint id required');
  need(typeof dag.problem === 'string' && dag.problem.length > 0, 'problem identifier required');
  need(typeof dag.title === 'string' && dag.title.trim().length > 0, 'blueprint title required');
  need(Array.isArray(dag.nodes) && dag.nodes.length > 0, 'nonempty nodes list required');

  const nodesById = new Map();
  for (const node of dag.nodes) {
    need(node && typeof node === 'object', 'node object required');
    need(typeof node.id === 'string' && ID_RE.test(node.id), `invalid node id: ${node.id}`);
    need(!nodesById.has(node.id), `duplicate node id: ${node.id}`);
    need(NODE_KINDS.includes(node.kind), `invalid kind '${node.kind}' on ${node.id}`);
    need(NODE_STATUSES.includes(node.status), `invalid status '${node.status}' on ${node.id}`);
    need(typeof node.title === 'string' && node.title.trim().length > 0, `title required on ${node.id}`);
    need(Array.isArray(node.dependsOn), `dependsOn array required on ${node.id}`);
    need(new Set(node.dependsOn).size === node.dependsOn.length, `duplicate dependsOn on ${node.id}`);
    need(!node.dependsOn.includes(node.id), `self-dependency cycle on ${node.id}`);

    if (node.kind === 'synthesis-record') {
      const r = node.ratchet;
      need(r && typeof r === 'object', `ratchet config required on synthesis-record ${node.id}`);
      need(SYNTHESIS_METRICS.includes(r.metric), `unsupported ratchet metric '${r.metric}' on ${node.id}`);
      need(r.direction === 'minimize' || r.direction === 'maximize', `invalid ratchet direction on ${node.id}`);
      need(typeof r.baselineValue === 'number' && Number.isFinite(r.baselineValue) && r.baselineValue >= 0, `valid baselineValue required on ${node.id}`);
      need(typeof r.targetThreshold === 'number' && Number.isFinite(r.targetThreshold) && r.targetThreshold >= 0, `valid targetThreshold required on ${node.id}`);
      need(Array.isArray(r.history), `ratchet history array required on ${node.id}`);
    }
    nodesById.set(node.id, node);
  }

  for (const node of dag.nodes) {
    for (const dep of node.dependsOn) {
      need(nodesById.has(dep), `node ${node.id} depends on unknown node ${dep}`);
    }
    if (node.status === 'decomposed') {
      need(
        node.decomposition && Array.isArray(node.decomposition.subNodeIds) && node.decomposition.subNodeIds.length >= 2,
        `decomposed node ${node.id} missing subNodeIds`,
      );
      for (const subId of node.decomposition.subNodeIds) {
        need(node.dependsOn.includes(subId), `decomposed node ${node.id} must depend on sub-node ${subId}`);
      }
    }
  }

  // Kahn's topological sort (edges: dep -> node)
  const inDegree = new Map();
  const dependents = new Map();
  for (const node of dag.nodes) {
    inDegree.set(node.id, node.dependsOn.length);
    dependents.set(node.id, []);
  }
  for (const node of dag.nodes) {
    for (const dep of node.dependsOn) {
      dependents.get(dep).push(node.id);
    }
  }

  const queue = dag.nodes
    .filter((n) => inDegree.get(n.id) === 0)
    .map((n) => n.id)
    .sort();
  const order = [];
  const depths = {};

  while (queue.length > 0) {
    const cur = queue.shift();
    order.push(cur);
    const node = nodesById.get(cur);
    depths[cur] = node.dependsOn.length === 0 ? 0 : 1 + Math.max(...node.dependsOn.map((d) => depths[d]));
    for (const nxt of dependents.get(cur)) {
      const rem = inDegree.get(nxt) - 1;
      inDegree.set(nxt, rem);
      if (rem === 0) {
        queue.push(nxt);
        queue.sort();
      }
    }
  }

  if (order.length !== dag.nodes.length) {
    const cycle = findCyclePath(nodesById);
    throw new Error(`Blueprint DAG: dependency cycle detected (${cycle.join(' -> ')})`);
  }

  const maxDepth = Math.max(...Object.values(depths));
  const layers = Array.from({length: maxDepth + 1}, () => []);
  for (const id of order) {
    layers[depths[id]].push(id);
  }

  return {valid: true, order, depths, layers};
}

/** Compute topological schedule and parallelism metrics for a Blueprint DAG. */
export function topologicalSchedule(dag) {
  const {order, depths, layers} = validateBlueprintDag(dag);
  return {
    blueprintId: dag.id,
    totalNodes: dag.nodes.length,
    criticalPathLength: layers.length,
    maxParallelWidth: Math.max(...layers.map((l) => l.length)),
    order,
    depths,
    layers,
  };
}

/** Promote any decomposed parent node whose sub-goals are all proved, and refresh readiness statuses. */
export function reconcileDagStates(dag, {now = Date.now()} = {}) {
  const nowMs = toMs(now);
  const next = cloneDag(dag);
  const {order} = validateBlueprintDag(next);
  const byId = new Map(next.nodes.map((n) => [n.id, n]));
  const promotedIds = [];
  const expiredClaims = [];

  for (const id of order) {
    const node = byId.get(id);
    if (node.claim && toMs(node.claim.expiresAt) <= nowMs) {
      expiredClaims.push({nodeId: id, agentId: node.claim.agentId});
      node.claim = null;
      if (node.status === 'claimed') {
        node.status = 'pending';
      }
    }
    if (node.status === 'decomposed') {
      const allSubsProved = node.decomposition.subNodeIds.every((sid) => byId.get(sid)?.status === 'proved');
      if (allSubsProved) {
        node.status = 'proved';
        node.claim = null;
        node.settlement = {
          contributionId: `bridge:${node.decomposition.bridgeBundleHash.slice(0, 12)}`,
          bundleHash: node.decomposition.bridgeBundleHash,
          artifactHash: node.decomposition.bridgeBundleHash,
          statementHash: node.decomposition.statementHash,
          proofBodyUses: [...node.decomposition.subNodeIds],
          settledAt: new Date(nowMs).toISOString(),
        };
        promotedIds.push(id);
      }
      continue;
    }
    if (node.status === 'proved' || node.status === 'refuted' || node.status === 'claimed') {
      continue;
    }
    const depsReady = node.dependsOn.every((depId) => byId.get(depId)?.status === 'proved');
    node.status = depsReady ? 'ready' : 'pending';
  }

  return {dag: next, promotedIds, expiredClaims};
}

/** Compute lock-free multi-agent readiness snapshot without mutating the input DAG. */
export function computeReadiness(dag, {now = Date.now()} = {}) {
  const nowMs = toMs(now);
  const {dag: reconciled, promotedIds, expiredClaims} = reconcileDagStates(dag, {now: nowMs});
  const {order, depths, layers} = validateBlueprintDag(reconciled);
  const byId = new Map(reconciled.nodes.map((n) => [n.id, n]));

  const ready = [];
  const claimed = [];
  const blocked = [];
  const proved = [];
  const decomposed = [];
  const refuted = [];
  const frontierOpen = [];

  for (const id of order) {
    const node = byId.get(id);
    if (node.status === 'proved') {
      proved.push(id);
      if (node.kind === 'synthesis-record' && node.ratchet?.open !== false) {
        frontierOpen.push(id);
      }
    } else if (node.status === 'decomposed') {
      decomposed.push(id);
    } else if (node.status === 'refuted') {
      refuted.push(id);
    } else if (node.status === 'claimed') {
      claimed.push(id);
    } else if (node.status === 'ready') {
      ready.push(id);
      if (node.kind === 'synthesis-record') {
        frontierOpen.push(id);
      }
    } else {
      blocked.push(id);
    }
  }

  return {
    blueprintId: reconciled.id,
    ready,
    claimed,
    blocked,
    proved,
    decomposed,
    refuted,
    frontierOpen,
    promotedIds,
    expiredClaims,
    depths,
    layers,
    dag: reconciled,
  };
}

/** Lock-free optimistic claim with bounded TTL lease. */
export function claimNode(dag, {nodeId, agentId, wallet = null, leaseSeconds = 3600, now = Date.now()}) {
  need(typeof agentId === 'string' && agentId.trim().length > 0, 'agentId required');
  need(Number.isSafeInteger(leaseSeconds) && leaseSeconds >= 60 && leaseSeconds <= 86400, 'leaseSeconds in 60..86400 required');
  const nowMs = toMs(now);
  const {dag: next} = reconcileDagStates(dag, {now: nowMs});
  const node = next.nodes.find((n) => n.id === nodeId);
  need(node !== undefined, `unknown node: ${nodeId}`);
  need(!['proved', 'decomposed', 'refuted'].includes(node.status), `node ${nodeId} is already ${node.status}`);

  const byId = new Map(next.nodes.map((n) => [n.id, n]));
  const unmet = node.dependsOn.filter((d) => byId.get(d)?.status !== 'proved');
  need(unmet.length === 0, `node ${nodeId} blocked by unproved dependencies: ${unmet.join(', ')}`);

  if (node.claim && node.claim.agentId !== agentId) {
    throw new Error(`Blueprint DAG: node ${nodeId} actively claimed by ${node.claim.agentId} until ${node.claim.expiresAt}`);
  }

  const claimedAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + leaseSeconds * 1000).toISOString();
  const leaseToken = sha256(stableJSON({blueprintId: next.id, nodeId, agentId, claimedAt, expiresAt}));
  node.claim = {agentId, wallet, claimedAt, leaseSeconds, expiresAt, leaseToken};
  node.status = 'claimed';
  return {dag: next, claim: node.claim};
}

/** Release a lock-free claim held by `agentId` (or already expired). */
export function releaseNode(dag, {nodeId, agentId, now = Date.now()}) {
  const nowMs = toMs(now);
  const {dag: next} = reconcileDagStates(dag, {now: nowMs});
  const node = next.nodes.find((n) => n.id === nodeId);
  need(node !== undefined, `unknown node: ${nodeId}`);
  if (node.claim) {
    need(node.claim.agentId === agentId, `cannot release claim owned by ${node.claim.agentId}`);
    node.claim = null;
  }
  if (node.status === 'claimed') {
    const byId = new Map(next.nodes.map((n) => [n.id, n]));
    node.status = node.dependsOn.every((d) => byId.get(d)?.status === 'proved') ? 'ready' : 'pending';
  }
  return {dag: next};
}

/** Validate 6-kernel verification attestation for dynamic sub-blueprint decomposition. */
export function validateSixKernelAttestation(kernelVerification, subNodeIds) {
  need(kernelVerification && typeof kernelVerification === 'object', 'kernelVerification required');
  need(kernelVerification.verified === true && kernelVerification.production_verified !== false, '6-kernel verification must pass');
  need(Array.isArray(kernelVerification.checker_set), 'checker_set array required');
  for (const kernel of REQUIRED_KERNELS) {
    need(kernelVerification.checker_set.includes(kernel), `missing required kernel '${kernel}' in checker_set`);
  }
  need(Array.isArray(kernelVerification.axioms), 'axioms array required');
  for (const ax of kernelVerification.axioms) {
    need(ALLOWED_AXIOMS.includes(ax), `unauthorized axiom '${ax}' in decomposition bridge`);
  }
  need(isHash(kernelVerification.bridgeBundleHash), '64-hex bridgeBundleHash required');
  need(isHash(kernelVerification.statementHash), '64-hex statementHash required');
  need(Array.isArray(kernelVerification.proofBodyUses), 'proofBodyUses array required');
  for (const subId of subNodeIds) {
    need(kernelVerification.proofBodyUses.includes(subId), `bridge proof must use sub-goal '${subId}' in proof body`);
  }
  return true;
}

/**
 * Dynamic checked sub-blueprint decomposition:
 * Splits an intractable `"ready"` node into `SubGoal_1 -> ... -> SubGoal_k -> TargetNode`
 * once the implication bridge proof is verified in all 6 independent kernels.
 */
export function decomposeNode(dag, {targetNodeId, subNodes, kernelVerification, reason = '', now = Date.now()}) {
  const nowMs = toMs(now);
  const {dag: next} = reconcileDagStates(dag, {now: nowMs});
  const targetIdx = next.nodes.findIndex((n) => n.id === targetNodeId);
  need(targetIdx !== -1, `unknown target node: ${targetNodeId}`);
  const target = next.nodes[targetIdx];
  need(target.status === 'ready' || target.status === 'claimed', `target node ${targetNodeId} must be ready (current: ${target.status})`);

  const byId = new Map(next.nodes.map((n) => [n.id, n]));
  const unmet = target.dependsOn.filter((d) => byId.get(d)?.status !== 'proved');
  need(unmet.length === 0, `target node ${targetNodeId} has unproved dependencies: ${unmet.join(', ')}`);

  need(Array.isArray(subNodes) && subNodes.length >= 2, 'decomposition requires at least 2 sub-nodes');
  const subNodeIds = subNodes.map((s) => s.id);
  need(new Set(subNodeIds).size === subNodeIds.length, 'duplicate sub-node IDs forbidden');
  for (const subId of subNodeIds) {
    need(typeof subId === 'string' && ID_RE.test(subId), `invalid sub-node id: ${subId}`);
    need(!byId.has(subId), `sub-node id ${subId} collides with existing node`);
  }
  if (kernelVerification.targetNodeId !== undefined) {
    need(kernelVerification.targetNodeId === targetNodeId, 'kernelVerification.targetNodeId mismatch');
  }
  validateSixKernelAttestation(kernelVerification, subNodeIds);

  const builtSubNodes = subNodes.map((s) => {
    const kind = s.kind ?? 'lemma';
    need(kind !== 'synthesis-record', 'sub-goal nodes cannot be synthesis-record');
    need(NODE_KINDS.includes(kind), `invalid sub-node kind: ${kind}`);
    const deps = Array.isArray(s.dependsOn) ? [...s.dependsOn] : [...target.dependsOn];
    need(!deps.includes(targetNodeId), `sub-node ${s.id} cannot depend on target node ${targetNodeId}`);
    return {
      id: s.id,
      kind,
      title: s.title ?? `Sub-goal ${s.id} for ${targetNodeId}`,
      statementSummary: s.statementSummary ?? '',
      leanTarget: s.leanTarget ?? null,
      dependsOn: deps,
      status: 'pending',
      claim: null,
      settlement: null,
      decomposition: null,
      ratchet: null,
    };
  });

  target.dependsOn = subNodeIds;
  target.status = 'decomposed';
  target.claim = null;
  target.decomposition = {
    targetNodeId,
    subNodeIds,
    bridgeBundleHash: kernelVerification.bridgeBundleHash,
    statementHash: kernelVerification.statementHash,
    verifiedByKernels: [...REQUIRED_KERNELS],
    axioms: [...kernelVerification.axioms],
    reason: reason || `6-kernel-verified decomposition of ${targetNodeId} into ${subNodeIds.length} parallel sub-goals`,
    decomposedAt: new Date(nowMs).toISOString(),
  };

  next.nodes.splice(targetIdx, 0, ...builtSubNodes);
  const {dag: finalized} = reconcileDagStates(next, {now: nowMs});
  const finalizedById = new Map(finalized.nodes.map((n) => [n.id, n]));
  const readySubNodes = subNodeIds.filter((sid) => finalizedById.get(sid)?.status === 'ready');
  return {dag: finalized, readySubNodes, decomposition: target.decomposition};
}

/** Mark a blueprint node proved with settled ledger provenance and propagate decomposition completion. */
export function markNodeProved(
  dag,
  {
    nodeId,
    contributionId,
    bundleHash,
    artifactHash = null,
    statementHash = null,
    proofBodyUses = [],
    trunkEpoch = null,
    agentId = null,
    now = Date.now(),
  },
) {
  need(typeof contributionId === 'string' && contributionId.length > 0, 'contributionId required');
  need(isHash(bundleHash), '64-hex bundleHash required');
  const resolvedArtifact = artifactHash ?? bundleHash;
  need(isHash(resolvedArtifact), '64-hex artifactHash required');
  if (statementHash !== null) need(isHash(statementHash), '64-hex statementHash required');

  const nowMs = toMs(now);
  const {dag: next} = reconcileDagStates(dag, {now: nowMs});
  const node = next.nodes.find((n) => n.id === nodeId);
  need(node !== undefined, `unknown node: ${nodeId}`);
  need(!['decomposed', 'refuted'].includes(node.status), `cannot directly mark ${node.status} node ${nodeId} proved`);

  const byId = new Map(next.nodes.map((n) => [n.id, n]));
  const unmet = node.dependsOn.filter((d) => byId.get(d)?.status !== 'proved');
  need(unmet.length === 0, `node ${nodeId} blocked by unproved dependencies: ${unmet.join(', ')}`);

  if (node.claim && agentId !== null && node.claim.agentId !== agentId) {
    throw new Error(`Blueprint DAG: node ${nodeId} claimed by ${node.claim.agentId}`);
  }

  node.status = 'proved';
  node.claim = null;
  node.settlement = {
    contributionId,
    bundleHash,
    artifactHash: resolvedArtifact,
    statementHash,
    proofBodyUses,
    trunkEpoch,
    settledAt: new Date(nowMs).toISOString(),
  };

  return reconcileDagStates(next, {now: nowMs});
}

/**
 * Submit a quantitative `synthesis-record` measurement (`evm_gas`, `and_gates`, `sig_bytes`).
 * Updates the frontier ONLY when `value` strictly beats `currentBest` (or `baselineValue`).
 */
export function submitSynthesisRecord(
  dag,
  {
    nodeId,
    value,
    contributionId,
    bundleHash,
    author = 'anonymous',
    benchmarkReportDigest = null,
    now = Date.now(),
  },
) {
  need(typeof value === 'number' && Number.isFinite(value) && value >= 0, 'non-negative finite numeric value required');
  need(typeof contributionId === 'string' && contributionId.length > 0, 'contributionId required');
  need(isHash(bundleHash), '64-hex bundleHash required');
  if (benchmarkReportDigest !== null) need(isHash(benchmarkReportDigest), '64-hex benchmarkReportDigest required');

  const nowMs = toMs(now);
  const {dag: next} = reconcileDagStates(dag, {now: nowMs});
  const node = next.nodes.find((n) => n.id === nodeId);
  need(node !== undefined, `unknown node: ${nodeId}`);
  need(node.kind === 'synthesis-record', `node ${nodeId} is kind '${node.kind}', expected 'synthesis-record'`);

  const byId = new Map(next.nodes.map((n) => [n.id, n]));
  const unmet = node.dependsOn.filter((d) => byId.get(d)?.status !== 'proved');
  need(unmet.length === 0, `synthesis-record ${nodeId} blocked by unproved dependencies: ${unmet.join(', ')}`);

  const ratchet = node.ratchet;
  need(ratchet.open !== false, `synthesis-record ${nodeId} frontier is closed`);
  const prevBest = ratchet.currentBest ? ratchet.currentBest.value : ratchet.baselineValue;

  if (ratchet.direction === 'minimize') {
    need(value < prevBest, `submission ${value} does not strictly beat currentBest ${prevBest} (minimize)`);
  } else {
    need(value > prevBest, `submission ${value} does not strictly beat currentBest ${prevBest} (maximize)`);
  }

  const recordedAt = new Date(nowMs).toISOString();
  const entry = {
    value,
    contributionId,
    bundleHash,
    author,
    benchmarkReportDigest,
    recordedAt,
  };
  ratchet.currentBest = entry;
  ratchet.history.push({...entry, delta: Math.abs(prevBest - value)});

  const thresholdMet =
    ratchet.direction === 'minimize' ? value <= ratchet.targetThreshold : value >= ratchet.targetThreshold;
  if (thresholdMet) {
    node.status = 'proved';
    node.claim = null;
    node.settlement = {
      contributionId,
      bundleHash,
      artifactHash: bundleHash,
      statementHash: benchmarkReportDigest,
      proofBodyUses: [...node.dependsOn],
      trunkEpoch: null,
      settledAt: recordedAt,
    };
  }

  const reconciled = reconcileDagStates(next, {now: nowMs});
  return {dag: reconciled.dag, thresholdMet, currentBest: entry, promotedIds: reconciled.promotedIds};
}
