import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const text = readFileSync(new URL('../github/jury-canary.yml',import.meta.url),'utf8');

test('only an explicit dispatch on the reviewed Verified Ethereum branch can take the shared executor',() => {
  assert.match(text,/^on:\n  workflow_dispatch:\npermissions:\n  contents: write\n  pull-requests: write\n  checks: write\n  actions: read\njobs:\n/m);
  assert.deepEqual([...text.split('\njobs:\n')[1].matchAll(/^  (\w+):$/gm)].map(m=>m[1]),['canary']);
  assert.match(text,/^  canary:\n    if: >-\n      github.event_name == 'workflow_dispatch' &&\n      github.repository == 'MuncleUscles\/verified-ethereum' &&\n      github.ref == 'refs\/heads\/main'\n    environment: protocol\n    concurrency:\n      group: research-executor\n      cancel-in-progress: false\n      queue: max\n/m);
  assert.doesNotMatch(text,/\b(?:inputs|schedule|cron|pull_request|issue_comment|workflow_call|workflow_run|matrix|vars)\b/);
});

test('both checkouts use immutable identities and only the pinned implementation runs',() => {
  assert.match(text,/^    defaults:\n      run:\n        working-directory: protocol\n/m);
  assert.ok(text.includes('OPEN_MATH_PROBLEM_DIR: ${{ github.workspace }}/problem\n'));
  assert.ok(text.includes('          ref: ${{ github.sha }}\n          path: problem\n          persist-credentials: false\n'));
  assert.match(text,/^          repository: MuncleUscles\/pnp\.fun\n          ref: 93453dc4681cf70f8fb83032771a85e4643129d1\n          path: protocol\n          persist-credentials: false\n/m);
  assert.deepEqual([...text.matchAll(/uses: (\S+)/g)].map(m=>m[1]),[
    'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
    'actions/checkout@11d5960a326750d5838078e36cf38b85af677262',
    'actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020',
  ]);
  assert.deepEqual([...text.matchAll(/run: (.+)/g)].map(m=>m[1]),[
    'npm ci --ignore-scripts','node github/jury-canary.mjs',
  ]);
});

test('only the canary step receives the existing worker credentials',() => {
  const [before,env] = text.split('run: node github/jury-canary.mjs\n        env:\n');
  assert.doesNotMatch(before,/secrets\.|github\.token|SIGNING_KEY|STUDIO_API_KEY|GITHUB_TOKEN/);
  assert.equal(env,[
    '          GITHUB_TOKEN: ${{ github.token }}',
    '          VERIFIER_SIGNING_KEY: ${{ secrets.VERIFIER_SIGNING_KEY }}',
    '          EXECUTOR_SIGNING_KEY: ${{ secrets.EXECUTOR_SIGNING_KEY }}',
    '          STUDIO_API_KEY: ${{ secrets.STUDIO_API_KEY }}',
    '',
  ].join('\n'));
});
