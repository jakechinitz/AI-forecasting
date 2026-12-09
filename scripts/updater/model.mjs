// Loads the live model (assumptions + overrides on disk) by bundling the app's
// data and engine modules with esbuild, then runs every scenario and returns
// the checks the monthly updater uses to accept or reject an update.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

export async function loadModel(root) {
  const rel = (p) => JSON.stringify(path.join(root, p));
  const entry = `
    export * as A from ${rel('src/data/assumptions.js')};
    export { NODES, NODES_BASE } from ${rel('src/data/nodes.js')};
    export { runSimulation } from ${rel('src/engine/calculations.js')};
  `;
  const outfile = path.join(os.tmpdir(), `ai-model-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  await build({
    stdin: { contents: entry, resolveDir: root, loader: 'js' },
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error'
  });
  try {
    return await import(pathToFileURL(outfile).href);
  } finally {
    await fs.rm(outfile, { force: true });
  }
}

const KEY_YEARS = [2026, 2027, 2028, 2029, 2030, 2035];

// Runs every scenario. Returns { problems, base } where problems lists any
// scenario that throws or produces non-finite or negative core outputs, and
// base holds the base case's capex, revenue and installed GW by year.
export function runChecks(model) {
  const { A, runSimulation } = model;
  const problems = [];
  let base = null;
  for (const [id, scenario] of Object.entries(A.SCENARIOS)) {
    let r;
    try {
      r = runSimulation({
        demand: A.DEMAND_ASSUMPTIONS,
        efficiency: A.EFFICIENCY_ASSUMPTIONS,
        supply: A.SUPPLY_ASSUMPTIONS,
        financing: A.FINANCING_ASSUMPTIONS
      }, scenario.overrides);
    } catch (error) {
      problems.push(`${id}: simulation failed (${error.message})`);
      continue;
    }
    const bad = [];
    for (const row of r.annual || []) {
      for (const [k, v] of Object.entries(row)) {
        if (typeof v === 'number' && !Number.isFinite(v) && k !== 'paybackYears') bad.push(`${row.year} ${k}=${v}`);
      }
      for (const k of ['totalCapex', 'aiRevenue', 'installedGW']) {
        if (!(row[k] >= 0)) bad.push(`${row.year} ${k}=${row[k]}`);
      }
    }
    if (!r.annual || r.annual.length === 0) bad.push('no annual results');
    if (bad.length) problems.push(`${id}: ${bad.slice(0, 3).join('; ')}`);
    if (id === 'base') {
      const at = (y, k) => r.annual.find((row) => row.year === y)?.[k] ?? null;
      base = Object.fromEntries(['totalCapex', 'aiRevenue', 'installedGW'].map((k) => [k, Object.fromEntries(KEY_YEARS.map((y) => [y, at(y, k)]))]));
    }
  }
  if (!base) problems.push('base scenario missing');
  return { problems, base };
}

// Compares base-case outputs before and after an update. A monthly update
// should refine the forecast, not rewrite it: any key output for 2026-2030
// moving by more than maxMove (both directions, as a ratio) is flagged.
export function compareBase(before, after, maxMove = 1.25) {
  const flags = [];
  const deltas = {};
  for (const k of Object.keys(before || {})) {
    deltas[k] = {};
    for (const [y, b] of Object.entries(before[k])) {
      const a = after?.[k]?.[y];
      if (!(b > 0) || !(a >= 0)) continue;
      const ratio = a / b;
      deltas[k][y] = +ratio.toFixed(3);
      if (Number(y) <= 2030 && (ratio > maxMove || ratio < 1 / maxMove)) {
        flags.push(`${k} ${y}: ${b.toFixed(1)} → ${a.toFixed(1)} (${((ratio - 1) * 100).toFixed(0)}%)`);
      }
    }
  }
  return { flags, deltas };
}
