// Compare the actual PR merge result against its base using the same checks
// as the monthly job. This workflow has read-only permissions and no API key.
import { appendFile } from 'node:fs/promises';
import path from 'node:path';
import { compareRuns, loadModel, runChecks } from './model.mjs';

if (!process.argv[2]) throw new Error('Pass the path to a checkout of the base revision');
const before = runChecks(await loadModel(path.resolve(process.argv[2])));
const after = runChecks(await loadModel(process.cwd()));
const { flags } = compareRuns(before, after);
const issues = [...before.problems, ...after.problems, ...flags];
const lines = [
  '## Base case, before → after',
  '| Year | Capex ($B) | Revenue ($B) | Installed GW | Required GW | Training share | ROIC |',
  '| --- | ---: | ---: | ---: | ---: | ---: | ---: |'
];
const fmt = (n, pct) => Number.isFinite(n) ? (pct ? (100*n).toFixed(1) + '%' : n.toFixed(1)) : '–';
for (const year of Object.keys(before.diagnostics)) {
  const cells = ['totalCapex', 'aiRevenue', 'installedGW', 'requiredGWYearEnd', 'trainingShare', 'roic'].map(k =>
    [before, after].map(run => fmt(run.base?.[k]?.[year] ?? run.diagnostics[year]?.[k], ['trainingShare','roic'].includes(k))).join(' → '));
  lines.push('| ' + [year, ...cells].join(' | ') + ' |');
}
lines.push('', ...issues.map(issue => '- ' + issue));
const report = lines.join('\n') + '\n';
console.log(report);
if (process.env.GITHUB_STEP_SUMMARY) await appendFile(process.env.GITHUB_STEP_SUMMARY, report);
if (issues.length) process.exitCode = 1;
