import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const script = fileURLToPath(new URL('../agent-inventory.sh', import.meta.url));

// Exercise the real GitHub CLI, including its Link-header pagination and jq
// formatting, against a local API fixture. No GitHub credentials are used.
async function runInventory(t, { pages = {}, fail, outputDirectory = false } = {}) {
  const workspace = await mkdtemp(path.join(tmpdir(), 'agent-inventory-'));
  t.after(() => rm(workspace, { recursive: true, force: true }));
  if (outputDirectory) await mkdir(path.join(workspace, '.agent-inventory.md'));
  const summary = path.join(workspace, 'summary.md');
  await writeFile(summary, 'Existing summary\n');
  const requests = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://fixture');
    const section = url.pathname.endsWith('/pulls') ? 'pulls'
      : url.pathname.endsWith('/issues') ? 'issues' : 'runs';
    const page = Number(url.searchParams.get('page') || 1);
    requests.push({ section, page, query: Object.fromEntries(url.searchParams) });
    response.setHeader('Content-Type', 'application/json');
    if (fail?.section === section && (fail.page || 1) === page) {
      response.writeHead(403);
      response.end(JSON.stringify({ message: 'Fixture access denied' }));
      return;
    }
    const sectionPages = pages[section] || [[]];
    if (page < sectionPages.length) {
      url.searchParams.set('page', String(page + 1));
      response.setHeader('Link', `<http://127.0.0.1:${server.address().port}${url.pathname}${url.search}>; rel="next"`);
    }
    response.end(JSON.stringify(section === 'runs'
      ? { workflow_runs: sectionPages[page - 1] }
      : sectionPages[page - 1]));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const env = {
    ...process.env,
    GH_TOKEN: 'fixture-token-not-a-secret',
    GITHUB_TOKEN: '',
    GH_CONFIG_DIR: workspace,
    GITHUB_REPOSITORY: 'fixture/repository',
    GITHUB_API_URL: `http://127.0.0.1:${server.address().port}`,
    GITHUB_WORKSPACE: workspace,
    GITHUB_STEP_SUMMARY: summary,
  };
  const child = spawn('bash', [script], { env });
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const code = await new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', resolve);
  });
  const inventory = outputDirectory ? '' : await readFile(path.join(workspace, '.agent-inventory.md'), 'utf8');
  return { code, stdout, stderr, inventory, requests, summary: await readFile(summary, 'utf8') };
}

test('includes older bot PRs and claims after the first 100 results', async t => {
  const humans = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: 'Human PR', user: { type: 'User', login: 'human' } }));
  const claims = Array.from({ length: 100 }, (_, i) => ({ number: i + 1, title: `Claim ${i + 1}` }));
  const result = await runInventory(t, { pages: {
    pulls: [humans, [
      { number: 101, title: 'Older bot PR', user: { type: 'Bot', login: 'automation[bot]' } },
      { number: 102, title: 'Older Copilot PR', user: { type: 'User', login: 'Copilot' } },
    ]],
    issues: [claims, [
      { number: 151, title: 'Older claim' },
      { number: 152, title: 'PR is not an issue', pull_request: { url: 'fixture' } },
    ]],
    runs: [[{ name: 'Tests' }, { name: 'Tests' }, { name: 'Lint' }]],
  } });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.inventory, /#101 automation\[bot\]: Older bot PR/, result.stderr);
  assert.match(result.inventory, /#102 Copilot: Older Copilot PR/);
  assert.match(result.inventory, /#151 Older claim/);
  assert.doesNotMatch(result.inventory, /Human PR|PR is not an issue/);
  assert.equal((result.inventory.match(/^- Tests$/gm) || []).length, 1);
  assert.deepEqual(result.requests.map(({ section, page }) => [section, page]), [
    ['pulls', 1], ['pulls', 2], ['issues', 1], ['issues', 2], ['runs', 1],
  ]);
  assert.equal(result.requests[0].query.state, 'open');
  assert.equal(result.requests[2].query.labels, 'agent:claimed');
  assert.equal(result.requests[4].query.per_page, '30');
  assert.equal(result.stdout, result.inventory);
  assert.equal(result.summary, `Existing summary\n${result.inventory}`);
});

test('reports successful empty queries explicitly', async t => {
  const result = await runInventory(t);
  assert.equal(result.code, 0, result.stderr);
  assert.equal((result.inventory.match(/- None found\./g) || []).length, 3, result.stderr);
  assert.doesNotMatch(result.inventory, /UNAVAILABLE/);
});

for (const section of ['pulls', 'issues', 'runs']) {
  test(`marks failed ${section} unavailable and continues the other queries`, async t => {
    const result = await runInventory(t, { fail: { section }, pages: {
      pulls: [[{ number: 9, title: 'Visible PR', user: { type: 'Bot', login: 'bot' } }]],
      issues: [[{ number: 8, title: 'Visible claim' }]],
      runs: [[{ name: 'Visible workflow' }]],
    } });
    assert.equal(result.code, 0, result.stderr);
    assert.equal((result.inventory.match(/UNAVAILABLE/g) || []).length, 1);
    assert.deepEqual(result.requests.map(r => r.section), ['pulls', 'issues', 'runs']);
    for (const [query, text] of [['pulls', 'Visible PR'], ['issues', 'Visible claim'], ['runs', 'Visible workflow']]) {
      assert.equal(result.inventory.includes(text), query !== section);
    }
  });
}

test('discards partial pages when a later page fails', async t => {
  const result = await runInventory(t, { fail: { section: 'pulls', page: 2 }, pages: {
    pulls: [[{ number: 1, title: 'Partial result', user: { type: 'Bot', login: 'bot' } }], []],
    issues: [[{ number: 2, title: 'Independent claim' }]],
  } });
  assert.equal(result.code, 0, result.stderr);
  assert.match(result.inventory, /UNAVAILABLE/);
  assert.doesNotMatch(result.inventory, /Partial result/);
  assert.match(result.inventory, /Independent claim/);
});

test('fails when the inventory cannot be written', async t => {
  const result = await runInventory(t, { outputDirectory: true });
  assert.notEqual(result.code, 0);
  assert.equal(result.summary, 'Existing summary\n');
});
