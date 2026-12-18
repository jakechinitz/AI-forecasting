import assert from 'node:assert/strict';
import test from 'node:test';
import { runSimulation, saturate, HARDWARE_PER_WATT_CEILING, SOFTWARE_CEILING } from '../src/engine/calculations.js';
import { inferenceWork, mixedRate } from '../src/engine/workload.js';
import { GLOBAL_PARAMS, FLEET_ANCHOR, HOURS_PER_MONTH, SCENARIOS, TOKEN_MIX, OPENING_TOKEN_SHARES, workPerToken } from '../src/data/assumptions.js';

const base = runSimulation();
function near(a, b) {
  assert.ok(Math.abs(a - b) < 1e-8 * Math.max(1, Math.abs(b)), a + ' differs from ' + b);
}

test('gap is set before January additions, including slack and the tight scenario', () => {
  const run = openingGap => runSimulation({}, { build: { demandResponse: { openingGap } } });
  const tight = runSimulation({}, SCENARIOS.tight2026.overrides);
  near(base.openingGap, 0.5);
  near(tight.openingGap, 0.8);
  for (const r of [run(-0.1), run(0), tight]) {
    near(r.fleet.dcTokens[0] / base.fleet.dcTokens[0], (1 + r.openingGap) / 1.5);
    near(r.fleet.trainingShare[0], base.fleet.trainingShare[0]);
    near(r.annual[0].openingGW, 24);
  }
  assert.ok(tight.annual[0].requiredGWYearEnd > base.annual[0].requiredGWYearEnd);
});

test('one throughput basis from physical opening demand to the funding forecast', () => {
  const normalized = base.fleet.normalizedTokens[0];
  const capacity = FLEET_ANCHOR.vintages.reduce((s, v) => s + v.gw * 1e6 * v.tokensPerKwhM * 1e6, 0);
  near(normalized, 1.5 * capacity * HOURS_PER_MONTH * base.annual[0].util * (1 - base.fleet.trainingShare[0]));
  for (const row of base.annual) {
    near(row.cachedInput + row.freshInput + row.output, row.dcTokens);
    assert.ok(row.servedDcTokens <= row.dcTokens);
    near(row.billedNormalized * row.effPrice / 1e15, row.tokenRevenue);
    near(row.billedTokens * row.grossTokenPrice / 1e15, row.tokenRevenue);
    near(row.realizedRevPerGw * row.openingGW, row.aiRevenue);
    assert.ok(row.billedNormalized <= row.openingFleetTokPerKwhM * row.openingGW * 1e12 * row.util * 8760 * 1.000001);
  }
});

test('cache only applies to inputs, edge is excluded, generation costs more', () => {
  const calc = (cached, generated) => inferenceWork({ agentic: 100 }, { agentic: 0.2 },
    { ...TOKEN_MIX, cachedInput: { agentic: cached }, generated: { agentic: generated } }, 1);
  const mix = calc(0.75, 0.2);
  near(mix.gross, 80);
  near(mix.output, 16);
  near(mix.cachedInput, 48);
  near(mix.freshInput, 16);
  near(mix.edgeNormalized, mix.normalized / 4);
  near(calc(1, 0).normalized / calc(0, 0).normalized, 0.05);
  near(calc(0, 1).normalized / calc(0, 0).normalized, 6);
  const cached = runSimulation({}, { demand: { year2: { cachedInput: { enterprise: 0.95 } } } });
  assert.ok(cached.fleet.normalizedTokens[15] < base.fleet.normalizedTokens[15]);
});

test('hardware edits affect only their own frontier and propagate to installed demand', () => {
  near(mixedRate(2, 1, 0.5), 4 / 3);
  const slow = hardwareEfficiency => runSimulation({}, { efficiency: { year1: { hardwareEfficiency } } });
  const train = slow({ training: 0, trainingMemory: 0 });
  const infer = slow({ h: 0, h_memory: 0 });
  near(train.fleet.frontierInferenceIndex[11], base.fleet.frontierInferenceIndex[11]);
  near(infer.fleet.frontierTrainingIndex[11], base.fleet.frontierTrainingIndex[11]);
  for (const r of [train, infer]) {
    near(r.fleet.requiredGW[0], base.fleet.requiredGW[0]);
    assert.ok(r.fleet.requiredGW[11] > base.fleet.requiredGW[11]);
    for (const row of r.annual) {
      const capacity = row.openingFleetTokPerKwhM * row.openingGW * 1e12 * row.util * 8760;
      near(row.billedNormalized, capacity * row.inferenceShare * row.outputSoldShare);
    }
  }
});

test('all scenarios conserve installed power and have finite outputs', () => {
  for (const scenario of Object.values(SCENARIOS)) {
    const { fleet, annual } = runSimulation({}, scenario.overrides);
    let gw = annual[0].openingGW;
    fleet.installedGW.forEach((value, i) => {
      gw += fleet.deployedGW[i] - fleet.retiredGW[i];
      near(value, gw);
      assert.ok(Number.isFinite(fleet.requiredGW[i]), scenario.id);
      near(fleet.dcTokens[i], fleet.cachedInput[i] + fleet.freshInput[i] + fleet.output[i]);
    });
    for (const row of annual) assert.ok(Number.isFinite(row.aiRevenue), scenario.id);
  }
});

test('opening compute split is 45/35/20 and training stays near half the fleet', () => {
  // The growth inputs were calibrated on compute shares, so the token mix must
  // reproduce them. Splitting tokens 45/35/20 instead left agentic at ~5% of
  // inference work and let training take ~70% of the fleet by 2030.
  const work = Object.fromEntries(Object.entries(OPENING_TOKEN_SHARES).map(([s, share]) =>
    [s, share * workPerToken(TOKEN_MIX.cachedInput[s], TOKEN_MIX.generated[s])]));
  const total = Object.values(work).reduce((a, b) => a + b, 0);
  near(work.consumer / total, 0.45);
  near(work.enterprise / total, 0.35);
  near(work.agentic / total, 0.20);
  assert.ok(OPENING_TOKEN_SHARES.agentic > 0.5, 'agentic is most tokens (cached reads)');
  for (const row of base.annual.filter(r => r.year <= 2030)) {
    assert.ok(row.trainingShare > 0.4 && row.trainingShare < 0.6, row.year + ' training share ' + row.trainingShare);
  }
  const capex = y => base.annual.find(r => r.year === y).totalCapex;
  assert.ok(capex(2027) > capex(2026) && capex(2028) > capex(2027), 'capex grows through 2028');
});

test('annualized supply excludes inventories and released sites count once', () => {
  const { gates, fleet, nodes } = base;
  for (let i = 0; i < base.months.length; i++) {
    const fabs = nodes.gpu_datacenter.capacity[i] + nodes.gpu_inference.capacity[i];
    near(gates['GPU supply (fab output)'][i], fabs * fleet.kwPerNewAccelerator[i] * 12 / 1e6);
    const released = fleet.completionsGW[i] + fleet.retiredGW[i];
    near(gates['DC shells'][i], released * 12);
    near(fleet.readyShellsGW[i], (fleet.readyShellsGW[i - 1] ?? 0) + released - fleet.deployedGW[i]);
  }
  // Optical components per accelerator scale with kW. At constant capacity,
  // unsold optical inventory must not lift the reported GW per year.
  const optical = nodes.optical_transceivers;
  const factor = gates['Optical Transceivers'][0] / optical.capacity[0];
  optical.capacity.forEach((value, i) => near(gates['Optical Transceivers'][i], factor * value));
});

test('extending the reporting end date leaves existing plans and spending intact', () => {
  const years = GLOBAL_PARAMS.horizonYears;
  try {
    GLOBAL_PARAMS.horizonYears = years + 5;
    const longer = runSimulation();
    assert.equal(longer.months.length, base.months.length + 60);
    for (const k of ['startsGW', 'completionsGW', 'purchasedGW', 'installedGW', 'requiredGW']) {
      base.fleet[k].forEach((x, i) => near(x, longer.fleet[k][i]));
    }
    base.annual.forEach((row, i) => {
      for (const k of ['facilityCapex', 'computeCapex', 'totalCapex', 'aiRevenue']) near(row[k], longer.annual[i][k]);
    });
  } finally {
    GLOBAL_PARAMS.horizonYears = years;
  }
});

test('construction and equipment spending reconcile even with variable permit delays', () => {
  for (const permitLagMonths of [0, 6, 15]) {
    const { annual, fleet } = runSimulation({}, { build: { pipeline: { permitLagMonths } } });
    for (const row of annual) {
      near(row.totalCapex, row.computeCapex + row.facilityCapex);
      assert.ok(row.computeCapex >= 0 && row.facilityCapex >= 0);
    }
    for (let i = 1; i < fleet.startsGW.length; i++) {
      near(fleet.underConstructionGW[i], fleet.underConstructionGW[i - 1] + fleet.startsGW[i] - fleet.completionsGW[i]);
    }
  }
});

test('efficiency gains flatten at the hardware and software ceilings', () => {
  // Shape: follows the input far below the ceiling, never passes it
  near(saturate(0), 0);
  assert.ok(saturate(10, 1000) > 9.99 && saturate(10, 1000) < 10);
  assert.ok(saturate(1e9, 1000) <= 1000 && saturate(1e9, 1000) > 999);
  assert.ok(saturate(2000, 1000) > saturate(1000, 1000));

  // The ceilings barely touch 2026-30 and leave base compute demand alone
  // (price elasticity 1: fewer, dearer tokens), but they do bind by 2045
  const last = base.fleet.softwareLimitShare.length - 1;
  assert.ok(base.fleet.softwareLimitShare[59] < 0.05 && base.fleet.hardwareLimitShare[59] < 0.05);
  assert.ok(base.fleet.softwareLimitShare[last] > 0.9 && base.fleet.softwareLimitShare[last] <= 1);
  assert.ok(base.fleet.hardwareLimitShare[last] < 0.5);

  // No rate setting can push past them: gains 3x faster in log terms
  const fast = runSimulation({}, { scaling: { softwareEfficiency: { factor: 3 }, hardwareEfficiency: { factor: 3 } } });
  const opening = FLEET_ANCHOR.vintages.at(-1).tokensPerKwhM;
  // Brain watts are a fleet average: the opening fleet is older than the
  // Jan-2026 frontier the hardware ceiling is measured from
  const floorW = 500 / (SOFTWARE_CEILING * HARDWARE_PER_WATT_CEILING) * fast.fleet.fleetTokPerKwhM[0] / opening;
  fast.fleet.softwareLimitShare.forEach((share, i) => {
    assert.ok(share <= 1 + 1e-9, 'software past ceiling in month ' + i);
    assert.ok(fast.fleet.hardwareLimitShare[i] <= 1 + 1e-9, 'hardware past ceiling in month ' + i);
    assert.ok(fast.fleet.frontierTokPerKwhM[i] <= opening * HARDWARE_PER_WATT_CEILING * (1 + 1e-9));
    assert.ok(fast.fleet.wattsPerBrainEquiv[i] >= floorW * (1 - 1e-6), 'brain watts below the floor in month ' + i);
  });
  assert.ok(fast.fleet.softwareLimitShare[last] > 0.99);
  assert.ok(fast.fleet.hardwareLimitShare[last] > 0.9);
  for (const row of fast.annual) assert.ok(Number.isFinite(row.aiRevenue) && Number.isFinite(row.totalCapex));
});
