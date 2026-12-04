#!/usr/bin/env node
// CLI for Collaborative Lean Blueprint DAG & .olean Trunk Checkpointing (Wave 3 / Policy v8).
import fs from 'node:fs';
import path from 'node:path';
import {
  claimNode,
  computeReadiness,
  decomposeNode,
  markNodeProved,
  releaseNode,
  submitSynthesisRecord,
  topologicalSchedule,
  validateBlueprintDag,
} from '../src/blueprint-dag.mjs';
import {buildTrunkCheckpoint, toContractCheckpointPayload} from '../src/trunk-checkpoint.mjs';

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (!token.startsWith('--')) {
      throw new Error(`Unexpected positional argument: ${token}`);
    }
    const key = token.slice(2);
    if (key === 'write' || key === 'contract-payload') {
      opts[key] = true;
    } else {
      const val = rest[++i];
      if (val === undefined) throw new Error(`Missing value for --${key}`);
      opts[key] = val;
    }
  }
  return {command, opts};
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(path.resolve(filePath), 'utf8'));
}

function writeJson(filePath, data) {
  fs.writeFileSync(path.resolve(filePath), `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function run(argv = process.argv.slice(2)) {
  const {command, opts} = parseArgs(argv);
  if (!command || command === '--help' || command === '-h') {
    console.log(
      [
        'Usage: blueprint-cli.mjs <command> [options]',
        'Commands:',
        '  validate   --manifest <dag.json>',
        '  schedule   --manifest <dag.json> [--now <iso>]',
        '  claim      --manifest <dag.json> --node <id> --agent <id> [--wallet <0x..>] [--lease <sec>] [--now <iso>] [--write]',
        '  release    --manifest <dag.json> --node <id> --agent <id> [--now <iso>] [--write]',
        '  prove      --manifest <dag.json> --node <id> --contribution <id> --bundle-hash <sha> [--artifact-hash <sha>] [--agent <id>] [--now <iso>] [--write]',
        '  decompose  --manifest <dag.json> --node <id> --proposal <proposal.json> [--now <iso>] [--write]',
        '  ratchet    --manifest <dag.json> --node <id> --value <num> --contribution <id> --bundle-hash <sha> [--author <id>] [--now <iso>] [--write]',
        '  checkpoint --bundles <bundles.json> --epoch <N> --out <dir> [--parent <trunk.json>] [--contract-payload] [--write]',
      ].join('\n'),
    );
    return 0;
  }

  const now = opts.now ?? Date.now();

  if (command === 'validate') {
    const dag = readJson(opts.manifest);
    const res = validateBlueprintDag(dag);
    console.log(JSON.stringify({ok: true, blueprintId: dag.id, ...res}, null, 2));
    return 0;
  }

  if (command === 'schedule') {
    const dag = readJson(opts.manifest);
    const sched = topologicalSchedule(dag);
    const readiness = computeReadiness(dag, {now});
    console.log(
      JSON.stringify(
        {
          blueprintId: dag.id,
          criticalPathLength: sched.criticalPathLength,
          maxParallelWidth: sched.maxParallelWidth,
          layers: sched.layers,
          ready: readiness.ready,
          claimed: readiness.claimed,
          blocked: readiness.blocked,
          proved: readiness.proved,
          decomposed: readiness.decomposed,
          frontierOpen: readiness.frontierOpen,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (command === 'claim') {
    const dag = readJson(opts.manifest);
    const leaseSeconds = opts.lease ? Number(opts.lease) : 3600;
    const res = claimNode(dag, {
      nodeId: opts.node,
      agentId: opts.agent,
      wallet: opts.wallet ?? null,
      leaseSeconds,
      now,
    });
    if (opts.write) writeJson(opts.manifest, res.dag);
    console.log(JSON.stringify({ok: true, nodeId: opts.node, claim: res.claim}, null, 2));
    return 0;
  }

  if (command === 'release') {
    const dag = readJson(opts.manifest);
    const res = releaseNode(dag, {nodeId: opts.node, agentId: opts.agent, now});
    if (opts.write) writeJson(opts.manifest, res.dag);
    console.log(JSON.stringify({ok: true, nodeId: opts.node, released: true}, null, 2));
    return 0;
  }

  if (command === 'prove') {
    const dag = readJson(opts.manifest);
    const res = markNodeProved(dag, {
      nodeId: opts.node,
      contributionId: opts.contribution,
      bundleHash: opts['bundle-hash'],
      artifactHash: opts['artifact-hash'] ?? null,
      agentId: opts.agent ?? null,
      now,
    });
    if (opts.write) writeJson(opts.manifest, res.dag);
    console.log(JSON.stringify({ok: true, nodeId: opts.node, promotedIds: res.promotedIds}, null, 2));
    return 0;
  }

  if (command === 'decompose') {
    const dag = readJson(opts.manifest);
    const proposal = readJson(opts.proposal);
    const res = decomposeNode(dag, {
      targetNodeId: opts.node,
      subNodes: proposal.subNodes,
      kernelVerification: proposal.kernelVerification,
      reason: proposal.reason ?? '',
      now,
    });
    if (opts.write) writeJson(opts.manifest, res.dag);
    console.log(
      JSON.stringify(
        {
          ok: true,
          targetNodeId: opts.node,
          readySubNodes: res.readySubNodes,
          decomposition: res.decomposition,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (command === 'ratchet') {
    const dag = readJson(opts.manifest);
    const res = submitSynthesisRecord(dag, {
      nodeId: opts.node,
      value: Number(opts.value),
      contributionId: opts.contribution,
      bundleHash: opts['bundle-hash'],
      author: opts.author ?? 'cli-agent',
      now,
    });
    if (opts.write) writeJson(opts.manifest, res.dag);
    console.log(
      JSON.stringify(
        {
          ok: true,
          nodeId: opts.node,
          thresholdMet: res.thresholdMet,
          currentBest: res.currentBest,
          promotedIds: res.promotedIds,
        },
        null,
        2,
      ),
    );
    return 0;
  }

  if (command === 'checkpoint') {
    const bundles = readJson(opts.bundles);
    const parentCheckpoint = opts.parent ? readJson(opts.parent) : null;
    const epoch = Number(opts.epoch);
    const policyVersion = opts['policy-version'] ? Number(opts['policy-version']) : undefined;
    const res = buildTrunkCheckpoint({
      epoch,
      bundles,
      parentCheckpoint,
      outDir: opts.out ?? null,
      writeFiles: Boolean(opts.write && opts.out),
      ...(policyVersion !== undefined ? {policyVersion} : {}),
    });
    const out = {
      ok: true,
      epoch: res.manifest.epoch,
      merkleRoot: res.merkleRoot,
      manifestHash: res.manifestHash,
      includedIds: res.manifest.includedIds,
      moduleCount: res.manifest.includedIds.length,
    };
    if (opts['contract-payload']) {
      out.contractPayload = toContractCheckpointPayload(res.manifest).payload;
    }
    console.log(JSON.stringify(out, null, 2));
    return 0;
  }

  throw new Error(`Unknown command: ${command}`);
}

try {
  process.exitCode = run();
} catch (error) {
  console.error(JSON.stringify({ok: false, error: error.message}));
  process.exitCode = 1;
}
