// The parameters the monthly updater may change, with hard bounds, a maximum
// move per month, and a maximum drift from the hand-calibrated base. Anything
// not listed here (financing tiers and channels, the demand-response and
// value-per-token structure, scenarios, post-2030 blocks, physical pools) is
// structural: the updater can recommend changes in its log but not make them.

const NEAR_BLOCKS = ['year1', 'year2', 'year3', 'year4', 'year5'];
const val = (x) => (x && typeof x === 'object' && 'value' in x ? x.value : x);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

// Step rules: how far one month's update may move a value.
//   growth:  (1 + new) / (1 + current) within [1/1.25, 1.25]
//   ratio:   new / current within [0.7, 1/0.7]
//   abs:     |new − current| ≤ step
const STEP = {
  growth: { maxFactor: 1.25, maxDriftFactor: 2.0 },
  ratio: { maxFactor: 1 / 0.7, maxDriftFactor: 2.5 }
};

// Nodes whose inputIntensity the engine reads directly
const INTENSITY_NODES = new Set(['abf_substrate', 'liquid_cooling', 'osat_test', 'rack_pdu', 'cpu_server', 'dpu_nic', 'switch_asics', 'optical_transceivers', 'infiniband_cables']);

export function buildCatalog(model, now = new Date()) {
  const { A, NODES, NODES_BASE } = model;
  const params = [];
  const add = (p) => { if (num(p.current) !== null) params.push(p); };

  // Token and training growth, 2026-2030 blocks
  for (const b of NEAR_BLOCKS) {
    for (const [grp, segs, max] of [['inferenceGrowth', ['consumer', 'enterprise', 'agentic'], 25], ['trainingGrowth', ['frontier', 'midtier'], 10]]) {
      for (const s of segs) {
        add({
          path: `demand.${b}.${grp}.${s}`, kind: 'growth', min: 0, max,
          current: num(val(A.DEMAND_ASSUMPTIONS?.[b]?.[grp]?.[s])),
          base: num(val(A.DEMAND_ASSUMPTIONS_BASE?.[b]?.[grp]?.[s]))
        });
      }
    }
  }
  // Efficiency rates, 2026-2030 blocks
  const effFields = [
    ['modelEfficiency', 'm_inference', 0, 0.85], ['modelEfficiency', 'm_training', 0, 0.85],
    ['systemsEfficiency', 's_inference', 0, 1], ['systemsEfficiency', 's_training', 0, 1],
    ['hardwareEfficiency', 'h', 0, 1], ['hardwareEfficiency', 'h_memory', 0, 1]
  ];
  for (const b of NEAR_BLOCKS) {
    for (const [grp, f, min, max] of effFields) {
      add({
        path: `efficiency.${b}.${grp}.${f}`, kind: 'abs', step: 0.1, maxDrift: 0.3, min, max,
        current: num(val(A.EFFICIENCY_ASSUMPTIONS?.[b]?.[grp]?.[f])),
        base: num(val(A.EFFICIENCY_ASSUMPTIONS_BASE?.[b]?.[grp]?.[f]))
      });
    }
  }
  // Unit costs: January price and 2026-2030 annual change
  const baseCosts = new Map((A.COST_ASSUMPTIONS_BASE?.inputs || []).map((i) => [i.id, i]));
  for (const input of A.COST_ASSUMPTIONS?.inputs || []) {
    const b = baseCosts.get(input.id) || {};
    if (num(input.price) !== null && input.price > 0) {
      add({ path: `costs.${input.id}.price`, kind: 'ratio', min: 0, max: Infinity, current: input.price, base: num(b.price), unit: input.unit });
    }
    for (const blk of NEAR_BLOCKS) {
      add({ path: `costs.${input.id}.change.${blk}`, kind: 'abs', step: 0.3, maxDrift: 0.8, min: -0.6, max: 3, current: num(input.change?.[blk]), base: num(b.change?.[blk]) });
    }
  }
  // Financing: token price path and utilization for this year and the next four
  const year = now.getUTCFullYear();
  const fin = A.FINANCING_ASSUMPTIONS || {};
  const finBase = A.FINANCING_ASSUMPTIONS_BASE || {};
  for (let y = year; y <= year + 4; y++) {
    add({ path: `financing.paths.priceChange.${y}`, kind: 'abs', step: 0.15, maxDrift: 0.3, min: -0.6, max: 0.3, current: num(fin.paths?.priceChange?.[y]), base: num(finBase.paths?.priceChange?.[y]) });
    add({ path: `financing.paths.utilization.${y}`, kind: 'abs', step: 0.1, maxDrift: 0.25, min: 0.3, max: 0.95, current: num(fin.paths?.utilization?.[y]), base: num(finBase.paths?.utilization?.[y]) });
  }
  add({ path: 'financing.scalars.electricityPricePerKwh', kind: 'ratio', min: 0.03, max: 0.3, current: num(fin.scalars?.electricityPricePerKwh), base: num(finBase.scalars?.electricityPricePerKwh) });

  // Supply-chain nodes
  const baseNodes = new Map((NODES_BASE || []).map((n) => [n.id, n]));
  for (const n of NODES || []) {
    if (n.group === 'A') continue; // demand workloads, not supply
    const b = baseNodes.get(n.id) || {};
    add({ path: `nodes.${n.id}.startingCapacity`, kind: 'ratio', min: 0, max: Infinity, current: num(n.startingCapacity), base: num(b.startingCapacity), unit: n.unit });
    add({ path: `nodes.${n.id}.maxCapacityUtilization`, kind: 'abs', step: 0.1, maxDrift: 0.25, min: 0.5, max: 1, current: num(n.maxCapacityUtilization), base: num(b.maxCapacityUtilization) });
    add({ path: `nodes.${n.id}.yieldSimpleLoss`, kind: 'abs', step: 0.1, maxDrift: 0.25, min: 0, max: 0.5, current: num(n.yieldSimpleLoss), base: num(b.yieldSimpleLoss) });
    add({ path: `nodes.${n.id}.leadTimeDebottleneck`, kind: 'ratio', min: 1, max: 60, current: num(n.leadTimeDebottleneck), base: num(b.leadTimeDebottleneck) });
    add({ path: `nodes.${n.id}.elasticityLong`, kind: 'abs', step: 0.3, maxDrift: 0.8, min: 0, max: 2, current: num(n.elasticityLong), base: num(b.elasticityLong) });
    if (INTENSITY_NODES.has(n.id)) {
      add({ path: `nodes.${n.id}.inputIntensity`, kind: 'ratio', min: 0, max: Infinity, current: num(n.inputIntensity), base: num(b.inputIntensity) });
    }
    if (num(n.startingCapacity) > 0) {
      params.push({ path: `nodes.${n.id}.committedExpansions`, kind: 'expansions', current: n.committedExpansions || [], base: b.committedExpansions || [], startingCapacity: n.startingCapacity });
    }
  }
  return params;
}

const fmt = (x) => (x == null ? '' : Math.abs(x) >= 1000 ? x.toExponential(3) : +x.toFixed(4));

// Compact table for the prompt: path | current | allowed range | max move
export function describeCatalog(params) {
  return params.map((p) => {
    if (p.kind === 'expansions') return `${p.path} | ${JSON.stringify(p.current)} | list of {date:"YYYY-MM", capacityAdd, type}; each add ≤ 2× startingCapacity (${fmt(p.startingCapacity)}); dates from this month to 2035`;
    const range = `[${fmt(p.min)}, ${p.max === Infinity ? '∞' : fmt(p.max)}]`;
    const move = p.kind === 'growth' ? '(1+g) ×/÷ 1.25'
      : p.kind === 'ratio' ? '×/÷ 1.43'
        : `± ${p.step}`;
    return `${p.path} | ${fmt(p.current)}${p.unit ? ` (${p.unit})` : ''} | ${range} | ${move}`;
  }).join('\n');
}

// Checks one proposed change. Returns { ok, value, reason }.
export function checkChange(param, proposed, now = new Date()) {
  if (param.kind === 'expansions') {
    let list = proposed;
    if (typeof list === 'string') {
      try { list = JSON.parse(list); } catch { return { ok: false, reason: 'valueJson is not valid JSON' }; }
    }
    if (!Array.isArray(list) || list.length > 8) return { ok: false, reason: 'must be a list of at most 8 expansions' };
    const thisMonth = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    let total = 0;
    const clean = [];
    for (const e of list) {
      const date = typeof e?.date === 'string' ? e.date.slice(0, 7) : '';
      const add = num(Number(e?.capacityAdd));
      if (!/^\d{4}-\d{2}$/.test(date) || date < '2026-01' || date > '2035-12') return { ok: false, reason: `bad date ${e?.date}` };
      if (!(add > 0) || add > 2 * param.startingCapacity) return { ok: false, reason: `capacityAdd ${e?.capacityAdd} outside (0, 2× startingCapacity]` };
      // Past-dated entries may only be kept from the current list, not added
      const existed = (param.current || []).some((c) => c.date === e.date && Number(c.capacityAdd) === add);
      if (date < thisMonth && !existed) return { ok: false, reason: `new expansion dated in the past (${date})` };
      total += add;
      clean.push({ date, capacityAdd: add, type: typeof e?.type === 'string' ? e.type.slice(0, 20) : 'committed' });
    }
    if (total > 3 * param.startingCapacity) return { ok: false, reason: 'total expansions exceed 3× startingCapacity' };
    return { ok: true, value: clean };
  }
  const v = num(typeof proposed === 'string' ? Number(proposed) : proposed);
  if (v === null) return { ok: false, reason: 'value is not a number' };
  if (v < param.min || v > param.max) return { ok: false, reason: `outside allowed range [${param.min}, ${param.max}]` };
  const cur = param.current;
  const base = param.base ?? cur;
  if (param.kind === 'growth') {
    const f = (1 + v) / (1 + cur);
    if (f > STEP.growth.maxFactor || f < 1 / STEP.growth.maxFactor) return { ok: false, reason: `moves growth multiple by ${f.toFixed(2)}x (max 1.25x per month)` };
    const d = (1 + v) / (1 + base);
    if (d > STEP.growth.maxDriftFactor || d < 1 / STEP.growth.maxDriftFactor) return { ok: false, reason: 'more than 2x away from the calibrated base' };
  } else if (param.kind === 'ratio') {
    if (!(cur > 0)) return { ok: false, reason: 'current value is not positive' };
    const f = v / cur;
    if (f > STEP.ratio.maxFactor || f < 1 / STEP.ratio.maxFactor) return { ok: false, reason: `changes value by ${f.toFixed(2)}x (max 1.43x per month)` };
    if (base > 0) {
      const d = v / base;
      if (d > STEP.ratio.maxDriftFactor || d < 1 / STEP.ratio.maxDriftFactor) return { ok: false, reason: 'more than 2.5x away from the calibrated base' };
    }
  } else if (param.kind === 'abs') {
    if (Math.abs(v - cur) > param.step + 1e-9) return { ok: false, reason: `moves by ${(v - cur).toFixed(3)} (max ±${param.step} per month)` };
    if (Math.abs(v - base) > param.maxDrift + 1e-9) return { ok: false, reason: `more than ±${param.maxDrift} away from the calibrated base` };
  }
  if (Math.abs(v - cur) < 1e-12) return { ok: false, reason: 'same as current value' };
  return { ok: true, value: v };
}

// Writes an accepted change into the override files (in memory).
export function applyChange(assumptionOverrides, nodeOverrides, path, value) {
  const parts = path.split('.');
  let target;
  let keys;
  if (parts[0] === 'nodes') {
    nodeOverrides.nodes = nodeOverrides.nodes || {};
    target = nodeOverrides.nodes;
    keys = parts.slice(1);
  } else {
    target = assumptionOverrides;
    keys = parts;
  }
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i];
    if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
    target = target[k];
  }
  target[keys[keys.length - 1]] = value;
}
