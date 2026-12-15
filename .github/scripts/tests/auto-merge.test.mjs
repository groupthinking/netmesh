import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'yaml';

const workflow = name => parse(readFileSync(new URL(`../../workflows/${name}.yml`, import.meta.url), 'utf8'));
const ci = workflow('agent-ci');
const review = workflow('auto-merge');
const job = review.jobs['auto-merge'];
const step = job.steps[0];
const repo = 'groupthinking/netmesh';
const dependabot = 'dependabot[bot]';
const head = 'a'.repeat(40);
const base = 'b'.repeat(40);

test('only the passing PR build can call the isolated bot job', () => {
  assert.equal(review.on, 'workflow_call');
  assert.deepEqual(review.permissions, {});
  const caller = ci.jobs['copilot-review'];
  assert.equal(caller.needs, 'detect-and-build');
  assert.equal(caller.if, "github.event_name == 'pull_request'");
  assert.equal(caller.uses, './.github/workflows/auto-merge.yml');
  assert.deepEqual(ci.jobs['detect-and-build'].permissions, { contents: 'read' });
  assert.equal(job.steps.length, 1);
  assert.equal(step.uses, undefined);
  assert.equal(step['continue-on-error'], undefined);
  assert.equal(job.if, [
    "github.event_name == 'pull_request'",
    "github.repository == 'groupthinking/netmesh'",
    'github.event.pull_request.head.repo.full_name == github.repository',
    'github.event.pull_request.base.ref == github.event.repository.default_branch',
    '!github.event.pull_request.draft',
    'github.event.pull_request.user.login == github.actor',
    "(github.actor == 'dependabot[bot]' || github.actor == 'github-actions[bot]')",
  ].join(' && '));
});

// Execute the checked-in Bash, including real jq filters, with a local gh
// function. Never inherit credentials or dispatch a GitHub request.
function run({ actor = dependabot, change = {}, runs, reject = false } = {}) {
  const pr = {
    state: 'open', draft: false, user: { login: actor },
    base: { ref: 'main', sha: base }, head: { sha: head, repo: { full_name: repo } },
    ...change,
  };
  const script = `
    gh() {
      case "$*" in
        "api repos/$GITHUB_REPOSITORY/actions/workflows/dependency-review.yml/runs?event=pull_request&head_sha=$PR_HEAD") echo "$RUNS" ;;
        "api repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER") echo "$PR" ;;
        "api --method POST "*) echo "$*"; return "$REJECT" ;;
        "pr merge "*) echo "$*" ;;
        *) echo "Unexpected gh call: $*" >&2; return 2 ;;
      esac
    }
    ${step.run}`;
  const result = spawnSync('bash', ['-c', script], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH, GITHUB_ACTOR: actor, GITHUB_REPOSITORY: repo,
      PR_HEAD: head, PR_BASE: base, PR_NUMBER: '42', BASE_BRANCH: 'main',
      PR: JSON.stringify(pr), REJECT: reject ? '1' : '0',
      RUNS: JSON.stringify({ workflow_runs: runs ?? [check('success')] }),
    },
  });
  assert.ifError(result.error);
  return { ...result, writes: result.stdout.split('\n').filter(line => /^(api|pr) /.test(line)) };
}

function check(conclusion, number = 42, run = 1) {
  return { pull_requests: [{ number }], conclusion, run_number: run };
}

test('only Dependabot gets a squash request and both writes target the tested head', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.writes.length, 2);
  assert.match(result.writes[0], /^api --method POST repos\/groupthinking\/netmesh\/pulls\/42\/reviews /);
  assert.ok(result.writes[0].includes(`-f event=APPROVE -f commit_id=${head} `));
  assert.equal(result.writes[1], `pr merge 42 --repo ${repo} --auto --squash --match-head-commit ${head}`);
  const actions = run({ actor: 'github-actions[bot]', runs: [] });
  assert.equal(actions.status, 0, actions.stderr);
  assert.deepEqual(actions.writes, result.writes.slice(0, 1));
});

test('missing, pending, unrelated and superseded successful checks cannot authorize a merge', () => {
  for (const runs of [[], [check(null)], [check('success', 99)], [check('success'), check('failure', 42, 2)]]) {
    const result = run({ runs });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.writes, []);
  }
});

test('a stale head, moved base, fork, changed author, draft or closed PR blocks all writes', () => {
  for (const change of [
    { head: { sha: base, repo: { full_name: repo } } },
    { base: { sha: head, ref: 'main' } }, { base: { sha: base, ref: 'other' } },
    { head: { sha: head, repo: { full_name: 'fork/netmesh' } } },
    { user: { login: 'someone' } }, { draft: true }, { state: 'closed' },
  ]) {
    const result = run({ change });
    assert.notEqual(result.status, 0);
    assert.deepEqual(result.writes, []);
  }
});

test('a rejected review stops the merge and fails the job', () => {
  const result = run({ reject: true });
  assert.notEqual(result.status, 0);
  assert.equal(result.writes.length, 1);
  assert.match(result.writes[0], /^api --method POST /);
});
