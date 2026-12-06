// Generate literal, reviewed cross-repository pins. Never select a PR ref.
import fs from 'node:fs';import path from 'node:path';import {isCommit} from '../src/problem.mjs';
const [directory,protocolCommit]=process.argv.slice(2);if(!directory||!isCommit(protocolCommit))throw Error('Usage: render-open-workflows.mjs PROBLEM_DIR PROTOCOL_SHA');
const descriptor=JSON.parse(fs.readFileSync(path.join(directory,'.open-math/open.json'),'utf8'));
if(descriptor.schemaVersion!==5||!['MuncleUscles/pnp.fun','MuncleUscles/open-mathematics'].includes(descriptor.protocol.repository)||descriptor.protocol.commit!==protocolCommit)throw Error('Workflow pin must equal the reviewed open descriptor');
const accountsFile=path.join(directory,'.open-math/github-accounts.json');
if(fs.existsSync(accountsFile)){
 const accounts=JSON.parse(fs.readFileSync(accountsFile,'utf8'));
 // Account synchronization uses the same protocol checkout as every other job.
 if(accounts?.implementationCommit!==protocolCommit)throw Error('GitHub account implementation pin must equal the workflow protocol commit');
}
const policy=JSON.parse(fs.readFileSync(path.join(directory,descriptor.policy.path),'utf8'));
// Policy v8 reuses the reviewed v7 Lean image and pins.
const v7=policy.version===7||policy.version===8;
const buildScript=v7?'github/build-full-lean-v7.sh':policy.version===6?'github/build-full-lean.sh':'github/build-verifier.sh';
const v7ImageRef=v7&&typeof policy.image==='string'?policy.image:null;
if(v7ImageRef!==null&&!/^([A-Za-z0-9][A-Za-z0-9./:_-]*@)?sha256:[a-f0-9]{64}$/.test(v7ImageRef))throw Error('Policy v7 image must be a sha256-pinned reference');
const buildEnv=v7?`\n        env:\n          FULL_LEAN_V7_IMAGE: ${v7ImageRef??'${{ vars.FULL_LEAN_V7_IMAGE || \'\' }}'}`:'';
// Policy v8 only: ratchet PRs build/pull the pinned ratchet checker image instead of Lean.
const v8=policy.version===8;
const ratchetEnv=`\n        env:\n          RATCHET_V1_IMAGE: \${{ vars.RATCHET_V1_IMAGE || '' }}`;
const ratchetBuild=v8?`      - name: Build pinned isolated ratchet checker
        if: steps.claim.outputs.comment_id != '' && steps.claim.outputs.needs_ratchet != 'false'
        run: bash github/build-ratchet-v1.sh${ratchetEnv}
`:'';
// actions: read lets the worker fetch signed preverify artifacts on every policy.
const researchPermissions=v7?`permissions:\n  contents: write\n  pull-requests: write\n  checks: write\n  actions: read\n  packages: read`:`permissions:\n  contents: write\n  pull-requests: write\n  checks: write\n  actions: read`;
const checkouts=`      - name: Read this exact reviewed problem configuration
        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          ref: \${{ github.sha }}
          path: problem
          persist-credentials: false
      - name: Read the pinned protocol implementation
        uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262
        with:
          repository: MuncleUscles/pnp.fun
          ref: ${protocolCommit}
          path: protocol
          persist-credentials: false
      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020
        with:
          node-version: 22.22.0
          cache: npm
          cache-dependency-path: protocol/package-lock.json
      - run: npm ci --ignore-scripts
`;
const executorConcurrency=`    concurrency:
      group: research-executor
      cancel-in-progress: false
      queue: max`;
const research=`name: Open research adjudication
on:
  issue_comment:
    types: [created]
  workflow_dispatch:
    inputs:
      comment_id:
        description: Original PR-author signed comment ID to process or resume
        required: false
        type: string
  schedule:
    - cron: '*/15 * * * *'
${researchPermissions}
jobs:
  process:
    if: >-
      github.ref == 'refs/heads/main' &&
      (github.event_name == 'schedule' || github.event_name == 'workflow_dispatch' ||
      (github.event.action == 'created' && github.event.issue.pull_request && (startsWith(github.event.comment.body, 'Open-Mathematics-Claim: ') || startsWith(github.event.comment.body, 'Open-Mathematics-Process: ') || startsWith(github.event.comment.body, 'Open-Mathematics-Retry: '))))
    environment: protocol
${executorConcurrency}
    runs-on: ubuntu-24.04
    timeout-minutes: 50
    defaults:
      run:
        working-directory: protocol
    env:
      OPEN_MATH_PROBLEM_DIR: \${{ github.workspace }}/problem
    steps:
${checkouts}      - name: Select a valid signed claim
        id: claim
        run: node github/open-select.mjs
        env:
          GITHUB_TOKEN: \${{ github.token }}
      - name: Build pinned isolated Lean
        if: steps.claim.outputs.comment_id != '' && steps.claim.outputs.needs_lean != 'false'
        run: bash ${buildScript}${buildEnv}
${ratchetBuild}      - name: Verify and implement GenLayer's final decision
        if: steps.claim.outputs.comment_id != ''
        run: node github/open-worker.mjs
        env:
          REVIEW_RETRY_HASH: \${{ steps.claim.outputs.retry_hash }}
          CLAIM_COMMENT_ID: \${{ steps.claim.outputs.comment_id }}
          GITHUB_TOKEN: \${{ github.token }}
          VERIFIER_SIGNING_KEY: \${{ secrets.VERIFIER_SIGNING_KEY }}
          EXECUTOR_SIGNING_KEY: \${{ secrets.EXECUTOR_SIGNING_KEY }}
  accounts:
    needs: process
    if: >-
      always() && !cancelled() && needs.process.result != 'skipped' &&
      github.ref == 'refs/heads/main'
    environment: protocol
${executorConcurrency}
    runs-on: ubuntu-24.04
    timeout-minutes: 20
    defaults:
      run:
        working-directory: protocol
    env:
      OPEN_MATH_PROBLEM_DIR: \${{ github.workspace }}/problem
    steps:
${checkouts}      - name: Reconcile native GitHub identity and points
        run: node github/sync-accounts.mjs ../problem
        env:
          GITHUB_TOKEN: \${{ github.token }}
          EXECUTOR_SIGNING_KEY: \${{ secrets.EXECUTOR_SIGNING_KEY }}
`;
const federation=`name: Research federation
on:
  workflow_dispatch:
    inputs:
      operation:
        description: Native federation operation
        required: true
        type: choice
        options: [register, attribution, reconcile-impact, verify-author, settle-author]
      payload:
        description: Exact native ID, or bounded source/author JSON request
        required: true
        type: string
permissions:
  contents: write
jobs:
  process:
    if: github.ref == 'refs/heads/main'
    environment: protocol
${executorConcurrency}
    runs-on: ubuntu-24.04
    timeout-minutes: 30
    defaults:
      run:
        working-directory: protocol
    env:
      OPEN_MATH_PROBLEM_DIR: \${{ github.workspace }}/problem
    steps:
${checkouts}      - name: Process exact federation evidence and native decision
        run: node github/run-federation.mjs
        env:
          FEDERATION_OPERATION: \${{ inputs.operation }}
          FEDERATION_PAYLOAD: \${{ inputs.payload }}
          GITHUB_TOKEN: \${{ github.token }}
          VERIFIER_SIGNING_KEY: \${{ secrets.VERIFIER_SIGNING_KEY }}
          EXECUTOR_SIGNING_KEY: \${{ secrets.EXECUTOR_SIGNING_KEY }}
      - name: Refresh registered native account identities
        if: always() && !cancelled()
        run: node github/sync-accounts.mjs ../problem
        env:
          GITHUB_TOKEN: \${{ github.token }}
          EXECUTOR_SIGNING_KEY: \${{ secrets.EXECUTOR_SIGNING_KEY }}
`;
// Policy v8 also renders the zero-gas preflight from the same protocol pin: formal PRs
// use the Lean image (needs_lean), ratchet PRs the ratchet image (needs_ratchet).
const preflight=`name: Open research preflight
run-name: \${{ github.event.issue.title && format('Preflight · {0}', github.event.issue.title) || 'Open research preflight' }}
on:
  issue_comment:
    types: [created]
  workflow_dispatch:
    inputs:
      pr_number:
        description: Open research PR number to preflight
        required: true
        type: string
permissions:
  contents: read
  pull-requests: write
  checks: write
  packages: read
jobs:
  preflight:
    if: >-
      github.ref == 'refs/heads/main' &&
      (github.event_name == 'workflow_dispatch' ||
      (github.event.action == 'created' && github.event.issue.pull_request && startsWith(github.event.comment.body, 'Open-Mathematics-Check')))
    concurrency:
      group: preflight-pr-\${{ github.event.issue.number || inputs.pr_number }}
      cancel-in-progress: true
    runs-on: ubuntu-24.04
    timeout-minutes: 35
    defaults:
      run:
        working-directory: protocol
    env:
      OPEN_MATH_PROBLEM_DIR: \${{ github.workspace }}/problem
      OPEN_MATH_VERIFIER_DIR: \${{ github.workspace }}/protocol
    steps:
${checkouts}      - name: Validate PR, rate limit, and artifact inputs before starting Docker
        id: prepare
        run: node github/open-preflight.mjs --prepare
        env:
          GITHUB_TOKEN: \${{ github.token }}
          PR_NUMBER: \${{ inputs.pr_number || '' }}
      - name: Build or pull pinned isolated Lean image
        if: steps.prepare.outputs.ready == 'true' && steps.prepare.outputs.needs_lean == 'true'
        run: bash ${buildScript}${buildEnv}
      - name: Build or pull pinned isolated ratchet checker image
        if: steps.prepare.outputs.ready == 'true' && steps.prepare.outputs.needs_ratchet == 'true'
        run: bash github/build-ratchet-v1.sh${ratchetEnv}
      - name: Run isolated Lean or ratchet preflight
        if: steps.prepare.outputs.ready == 'true' && (steps.prepare.outputs.needs_lean == 'true' || steps.prepare.outputs.needs_ratchet == 'true')
        run: node github/open-preflight.mjs --verify
        env:
          GITHUB_TOKEN: \${{ github.token }}
`;
const outputs={'research.yml':research,'federation.yml':federation,...(v8?{'preflight.yml':preflight}:{})};
fs.mkdirSync(path.join(directory,'.github/workflows'),{recursive:true});for(const [name,value]of Object.entries(outputs))fs.writeFileSync(path.join(directory,'.github/workflows',name),value);
console.log(JSON.stringify({protocolCommit,files:Object.keys(outputs)}));
