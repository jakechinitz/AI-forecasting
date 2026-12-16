import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { reviewWindow, reviewed, readSearchResponse, validateEvidence } from '../scripts/updater/review.mjs';
import { buildCatalog, checkChange } from '../scripts/updater/rules.mjs';
import { compareBase, compareRuns, loadModel } from '../scripts/updater/model.mjs';

const now = new Date('2027-01-01T06:00:00Z');
const window = reviewWindow(now, []);
const topics = ['demand', 'prices', 'supply', 'efficiency', 'finance'];
function example(date = '2026-12-28') {
  const sources = topics.map(topic => ({
    topic, date, url: 'https://' + topic + '.example/observation', note: 'Synthetic test observation for ' + topic
  }));
  return {
    report: { summary: 'Offline test', changes: [], sources, coverage: Object.fromEntries(topics.map(t => [t, 'Hold'])) },
    urls: sources.map(s => s.url)
  };
}

test('January covers December, missed reviews and retries without compounding a monthly move', () => {
  assert.equal(window.since, '2026-12-01');
  const history = [{ month: '2027-01', status: 'rejected' },
    { month: '2026-11', status: 'applied', review: { through: '2026-11-01' } }];
  assert.equal(reviewWindow(now, history).since, '2026-11-01');
  assert.equal(reviewed(history, '2027-01'), false);
  assert.equal(reviewed(history, '2026-11'), true);
  assert.equal(reviewed([{ month: '2027-01', status: 'no changes' }], '2027-01'), true);
});

test('a quiet month needs real search results, multiple hosts and current coverage', () => {
  const { report, urls } = example();
  const response = { status: 'completed', output: [
    { type: 'web_search_call', status: 'completed', action: { type: 'search', sources: urls.map(url => ({ url })) } },
    { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(report) }] }
  ] };
  validateEvidence(readSearchResponse(response), window, []);
  response.output.shift();
  assert.throws(() => readSearchResponse(response), /No completed web search/);
  assert.throws(() => validateEvidence(example('2026-11-30'), window, []), /Incomplete research/);
  assert.throws(() => validateEvidence(example('2027-01-02'), window, []), /future/);
  assert.throws(() => validateEvidence({ report, urls: urls.slice(1) }, window, []), /absent/);
  report.sources[0].note = 'No update – page not found';
  assert.throws(() => validateEvidence({ report, urls }, window, []), /demand/);
  const one = example();
  for (const s of one.report.sources) s.url = one.urls[0];
  assert.throws(() => validateEvidence(one, window, []), /second source/);
});

test('a change must cite new evidence for the particular parameter', () => {
  const r = example();
  const change = { path: 'demand.year2.inferenceGrowth.consumer', rationale: 'offline test', sourceUrl: '' };
  r.report.changes.push(change);
  assert.throws(() => validateEvidence(r, window, []), /Missing current evidence/);
  change.sourceUrl = r.urls[0];
  validateEvidence(r, window, []);
  assert.throws(() => validateEvidence(r, window, [{ status: 'applied', changes: [
    { target: 'demand.year2.inferenceGrowth', field: 'consumer', sourceUrl: r.urls[0], sourceDate: change.sourceDate }
  ] }]), /already applied/);
});

test('fixed year blocks stay aligned and financing ends in 2030', () => {
  const years = { year1: { inferenceGrowth: { consumer: 4 } }, year2: { inferenceGrowth: { consumer: 3 } } };
  const A = { GLOBAL_PARAMS: { startYear: 2026 }, DEMAND_ASSUMPTIONS: years,
    FINANCING_ASSUMPTIONS: { paths: { utilization: { 2027: 0.5, 2030: 0.6, 2031: 0.7 } } } };
  const keys = buildCatalog({ A }, now).map(p => p.path);
  assert.deepEqual(keys, ['demand.year2.inferenceGrowth.consumer', 'financing.paths.utilization.2027', 'financing.paths.utilization.2030']);
});

test('preserve past deliveries and reject duplicates, bad dates and no-op expansions', () => {
  const old = { date: '2026-11', capacityAdd: 1, type: 'committed' };
  const add = { ...old, date: '2027-02' };
  const p = { kind: 'expansions', startingCapacity: 10, current: [old] };
  for (const list of [[], [old], [add], [old, add, add], [old, { ...add, date: '2027-13' }]]) {
    assert.equal(checkChange(p, list, now).ok, false);
  }
  assert.ok(checkChange(p, JSON.stringify([old, add]), now).ok);
});

test('required capacity is guarded even when installed capacity is supply constrained', () => {
  const sample = n => ({ requiredGWYearEnd: { 2027: n }, installedGW: { 2027: 35 } });
  assert.equal(compareBase(sample(50), sample(65)).flags.length, 1);
});

test('a sudden training shift or a newly zero scenario triggers review independently of the base totals', () => {
  const run = (trainingShare, zeroCapex) => ({ base: {}, diagnostics: { 2030: { trainingShare } }, zeroCapex });
  const initial = run(0.48, []);
  assert.equal(compareRuns(initial, run(0.71, ['fast 2030'])).flags.length, 2);
  assert.deepEqual(compareRuns(initial, run(0.526, [])).flags, []);
});

test('offline CLI validates a candidate over all scenarios without touching either data file', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'forecast-review-'));
  const files = ['assumptionOverrides', 'nodesOverrides'].map(f => 'src/data/' + f + '.json');
  const snapshot = () => Promise.all(files.map(f => readFile(f, 'utf8')));
  const before = await snapshot();
  try {
    const mock = path.join(dir, 'response.json');
    const fixture = example(new Date().toISOString().slice(0, 10));
    const model = await loadModel(process.cwd());
    const parameter = buildCatalog(model).find(p => p.path === 'nodes.optical_transceivers.leadTimeDebottleneck');
    const step = parameter.current > parameter.base ? -1 : 1;
    fixture.report.changes.push({
      path: parameter.path, value: parameter.current + step, valueJson: null,
      sourceUrl: fixture.urls[2], rationale: 'Synthetic delivery time adjustment of 1 month'
    });
    await writeFile(mock, JSON.stringify(fixture));
    const { stdout } = await promisify(execFile)(process.execPath, ['scripts/update-assumptions.mjs'], {
      env: { ...process.env, OPENAI_API_KEY: '', DRY_RUN: '1', UPDATER_MOCK_RESPONSE: mock }
    });
    const entry = JSON.parse(stdout.slice(stdout.indexOf('{')));
    assert.equal(entry.status, 'applied');
    assert.equal(entry.changes.length, 1);
    assert.equal(entry.changes[0].previous, String(parameter.current));
    assert.ok(entry.modelCheck.deltas.requiredGWYearEnd);
    assert.deepEqual(await snapshot(), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
