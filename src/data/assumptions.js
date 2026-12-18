/**
 * AI Infrastructure Supply Chain - Assumptions & Base Rates
 *
 * Purpose:
 * - Single source of truth for all user-adjustable assumptions.
 * - Guarantees every time block has required baselines (no "drop to 0" after Year 5).
 * - Normalizes scenario overrides so numbers like { consumer: 0.55 } are treated as { consumer: { value: 0.55 } }.
 *
 * Efficiency conventions used by calculations.js (monthly compounding within
 * each time block):
 * - Model efficiency M_t = (1 - m)^(t/12)   (compute per token falls)
 * - Systems throughput S_t = (1 + s)^(t/12) (throughput rises)
 * - Hardware H_t = (1 + h)^(t/12), memory H_mem,t = (1 + h_memory)^(t/12)
 * - IT kW per new accelerator KW_t = (1 + kw_growth)^(t/12)
 * Software (1/M × S) applies to the whole fleet. Hardware (H × H_mem) applies
 * only to accelerators installed that month (vintage tracking), and kw_growth
 * raises the IT power of each new accelerator.
 */

import assumptionOverrides from './assumptionOverrides.json';

// ============================================
// GLOBAL MODEL PARAMETERS
// ============================================

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad2 = (value) => String(value).padStart(2, '0');
const formatMonthYear = (date) => `${MONTH_NAMES[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
const formatAsOfDate = (year, month) => `${year}-${pad2(month)}-01`;
const addMonths = (date, months) => new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));

// ============================================
// FLEET ANCHOR (opening balances)
// ============================================
/**
 * The model starts in January of the year after the fleet anchor, so the
 * opening fleet, cash, and debt are all year-end actuals (the Excel funding
 * model's convention: 2025 is the base year). Roll this forward once a new
 * year-end is known and the whole model moves with it.
 *
 * GW are IT (critical) load. PUE is applied separately for facility power.
 * Tokens/kWh at install per vintage come from the AI Capex Funding Model
 * (~7M tok/kWh for early Blackwell, Elastix; Hopper-era vintages lower).
 */
export const FLEET_ANCHOR = {
  asOfYearEnd: 2025,
  vintages: [
    { year: 2023, gw: 4, tokensPerKwhM: 3.0 },
    { year: 2024, gw: 8, tokensPerKwhM: 4.5 },
    { year: 2025, gw: 12, tokensPerKwhM: 7.0 }
  ],
  // Frontier (newest-vintage) serving efficiency at the model start
  frontierTokensPerKwhM: 7.0,
  // IT kW per accelerator for the opening fleet. GB200 NVL72 ≈ 120 kW / 72 GPUs
  // ≈ 1.7 kW; HGX H100 ≈ 10.2 kW / 8 ≈ 1.3 kW; TPU/Trainium lower. Fleet blend ≈ 1.4.
  kwPerAccelerator: 1.4,
  // Scope: global ex-China, matching the Excel (its builder tiers and chip caps
  // exclude China). Physical supply nodes are calibrated to ex-China supply.
  source: 'AI Capex Funding Model (Sept 2026): opening AI fleet ≈ 24 GW end-2025, ex-China'
};

const MODEL_START_YEAR = FLEET_ANCHOR.asOfYearEnd + 1;
const START_DATE = new Date(Date.UTC(MODEL_START_YEAR, 0, 1));
const DEFAULT_AS_OF_DATE = formatAsOfDate(MODEL_START_YEAR, 1);

export const GLOBAL_PARAMS = {
  // Simulation horizon
  horizonYears: 20,
  startYear: MODEL_START_YEAR,
  startMonth: 1,

  // Price index shape parameters (global, not per-node)
  priceIndex: {
    a: 2.0,
    b: 1.5,
    minPrice: 0.5,
    maxPrice: 5.0
  },

  // Glut thresholds: tightness below soft = glut, below hard = hard glut
  glutThresholds: {
    soft: 0.95,
    hard: 0.80
  },

  // Brain power equivalency parameters
  brainEquivalency: {
    humanBrainWatts: 20,               // ~20% of ~100 W resting metabolism
    // AI watts (incl. servers, network, cooling) per brain-equivalent of
    // cognitive work, 2026 fleet average. Compute view: brain ≈ 1e15 FLOP/s
    // (Carlsmith); at ~35% inference utilization H100 ≈ 2 kW, B300 (15 PF
    // FP4, 1.4 kW) ≈ 450 W, Rubin (50 PF FP4) ≈ 200 W per brain; the 2026
    // fleet is turning over to Blackwell Ultra/Rubin. Output view: ~0.3 Wh per
    // 500-token response (Epoch) ≈ 2 J/token, i.e. ~20-200 W to match a
    // person's text output incl. reasoning tokens.
    // Hardware and software gains both approach the ceilings in
    // efficiencyLimits below.
    startingWattsPerBrainEquiv: 500
  },

  // Ceilings on cumulative efficiency gains vs Jan 2026. Gains follow the input
  // rates while far below a ceiling and flatten as they approach it:
  //   gain = raw / (1 + (raw / ceiling)^k)^(1/k), k = sharpness
  // so no rate setting or scenario can push efficiency past these limits.
  efficiencyLimits: {
    // Operations per joule on new hardware (the "electron" limit). A logic
    // switch plus its wiring stores ~1e-16 J today (~0.3 fF at 0.7 V), about
    // 20,000 kT. Charge-based logic at room temperature cannot go much below
    // ~0.3 V (leakage: 60 mV/decade) or shrink wire capacitance more than a
    // few times, which leaves ~15-25x at the device. Specialised chips,
    // computing in or next to memory and optical links (most inference energy
    // moves weights, not arithmetic) add perhaps another ~5-10x. Range
    // 50-1,000x; beyond that needs new physics (reversible or cryogenic logic).
    // The earlier 1,400x "knee" kept growing past the knee and was never
    // reached (base hardware gains ~47x by 2045).
    hardwarePerWatt: 200,
    // Compute per token of the served mix ("loss maxing out"). A model of a
    // given capability cannot be shrunk without limit: weights are already
    // heading to ~4 bits (floor ~1-2), a network stores only a few bits per
    // parameter, and batching/caching gains are one-off. Roughly 3x precision
    // x 5x sparsity x 20-30x distillation x 3x serving. Range 100-10,000x;
    // this is the least certain number here. Uncapped, the input rates
    // compound to ~6,400x by 2045.
    software: 1000,
    sharpness: 2
  }
};

// ============================================
// ASSUMPTION TIME SEGMENTS
// ============================================

const SEGMENT_DEFS = [
  { key: 'year1', label: 'Year 1', startMonth: 0, endMonth: 11 },
  { key: 'year2', label: 'Year 2', startMonth: 12, endMonth: 23 },
  { key: 'year3', label: 'Year 3', startMonth: 24, endMonth: 35 },
  { key: 'year4', label: 'Year 4', startMonth: 36, endMonth: 47 },
  { key: 'year5', label: 'Year 5', startMonth: 48, endMonth: 59 },
  { key: 'years6_10', label: 'Years 6-10', startMonth: 60, endMonth: 119 },
  { key: 'years11_15', label: 'Years 11-15', startMonth: 120, endMonth: 179 },
  { key: 'years16_20', label: 'Years 16-20', startMonth: 180, endMonth: 239 }
];

export const ASSUMPTION_SEGMENTS = SEGMENT_DEFS.map((segment) => {
  const startDate = addMonths(START_DATE, segment.startMonth);
  const endDate = addMonths(START_DATE, segment.endMonth);
  return {
    ...segment,
    years: `${formatMonthYear(startDate)}-${formatMonthYear(endDate)}`
  };
});

export const FIRST_FIVE_YEAR_KEYS = ASSUMPTION_SEGMENTS.slice(0, 5).map(segment => segment.key);

const SEGMENT_LABELS = ASSUMPTION_SEGMENTS.reduce((acc, segment) => {
  acc[segment.key] = `${segment.label} (${segment.years})`;
  return acc;
}, {});

// ============================================
// CORE HELPERS
// ============================================

const cloneBlock = (block) => JSON.parse(JSON.stringify(block));
const isPlainObject = (value) => value && typeof value === 'object' && !Array.isArray(value);

const deepMerge = (base, overrides) => {
  if (!isPlainObject(overrides)) return base;
  const merged = { ...base };
  Object.entries(overrides).forEach(([key, value]) => {
    if (isPlainObject(value) && isPlainObject(base?.[key])) {
      merged[key] = deepMerge(base[key], value);
    } else {
      merged[key] = value;
    }
  });
  return merged;
};

/**
 * Normalize overrides against a template so that:
 * - If template expects { value: number, ... } and override provides a number,
 *   we convert it to { ...template, value: overrideNumber }.
 * - Works recursively.
 */
const normalizeOverridesToTemplate = (template, overrides) => {
  if (!isPlainObject(overrides) || !isPlainObject(template)) return overrides;

  const out = { ...overrides };

  Object.entries(overrides).forEach(([key, val]) => {
    const t = template[key];

    if (val === null || val === undefined) return;

    // If template is a value-object and override is a number, wrap it.
    if (typeof val === 'number' && isPlainObject(t) && Object.prototype.hasOwnProperty.call(t, 'value')) {
      out[key] = { ...cloneBlock(t), value: val };
      return;
    }

    // Recurse if both are plain objects.
    if (isPlainObject(val) && isPlainObject(t)) {
      out[key] = normalizeOverridesToTemplate(t, val);
    }
  });

  return out;
};

const applyBlockLabel = (block, segmentKey, includeAsOfDate) => {
  const segment = ASSUMPTION_SEGMENTS.find(s => s.key === segmentKey);
  const labeled = { ...block, label: `${segment.label} (${segment.years})` };
  if (includeAsOfDate) labeled.asOfDate = DEFAULT_AS_OF_DATE;
  return labeled;
};

// ============================================
// DEMAND ASSUMPTIONS
// ============================================

/**
 * Workload baselines MUST exist for every block.
 * The UI can still display block-specific baselines, but calculations.js
 * should never see missing workloadBase.
 */
// Re-express the opening workload in gross tokens at the fleet's own rated
// throughput. Preserve the original balance of inference vs research hours.
// This is a calibration prior, not an observation of global traffic.
export const HOURS_PER_MONTH = 8760 / 12;
// Migration of the old 500T demand index (78M units per accelerator-month):
// 500T / 78M × 7M tokens/kWh × 1.4 kW × 730 hours × 50% utilization.
const OPENING_GROSS_TOKENS = 22.92948717948718e15;
export const TOKEN_MIX = {
  cachedInput: { consumer: 0.25, enterprise: 0.50, agentic: 0.90 },
  generated: { consumer: 0.10, enterprise: 0.06, agentic: 0.015 },
  cachedWork: 0.05,
  generatedWork: 6
};
// Compute per gross token, relative to an uncached input token. Cache shares
// apply to input only; generated tokens are a share of all tokens.
export const workPerToken = (cached, generated, mix = TOKEN_MIX) =>
  (1 - generated) * ((1 - cached) + cached * mix.cachedWork) + generated * mix.generatedWork;
// Opening split of inference COMPUTE by segment. The growth inputs and the
// 2026 calibration were set on compute (all tokens cost the same in the
// earlier engine), so this is the split to preserve. With the token mix above
// an agentic token needs ~1/5 the work of a consumer token (mostly cached
// reads), so the same compute split is ~22/25/53 in tokens, in line with
// OpenRouter (programming >50% of tokens). Splitting TOKENS 45/35/20 instead
// left agentic at ~5% of inference work and let training take over the fleet.
const OPENING_WORK_SHARES = { consumer: 0.45, enterprise: 0.35, agentic: 0.20 };
export const OPENING_TOKEN_SHARES = (() => {
  const raw = Object.fromEntries(Object.entries(OPENING_WORK_SHARES).map(([s, share]) =>
    [s, share / workPerToken(TOKEN_MIX.cachedInput[s], TOKEN_MIX.generated[s])]));
  const total = Object.values(raw).reduce((a, b) => a + b, 0);
  return Object.fromEntries(Object.entries(raw).map(([s, v]) => [s, v / total]));
})();
const WORKLOAD_BASE_DEFAULT = {
  // Mix reflects 2026: coding/agent workloads are now the largest API consumers
  // (OpenRouter: programming >50% of tokens; Anthropic run-rate driven by
  // Claude Code/API), while consumer surfaces (Google 3.2Q tokens/mo incl. AI
  // Overviews, Gemini app 950M MAU, ChatGPT) remain the largest single block
  // of compute. Tokens below; compute is 45/35/20 (OPENING_WORK_SHARES).
  inferenceTokensPerMonth: {
    consumer: OPENING_GROSS_TOKENS * OPENING_TOKEN_SHARES.consumer,
    enterprise: OPENING_GROSS_TOKENS * OPENING_TOKEN_SHARES.enterprise,
    agentic: OPENING_GROSS_TOKENS * OPENING_TOKEN_SHARES.agentic
  },
  trainingRunsPerMonth: {
    frontier: 3,          // frontier-class runs completing per month, ex-China labs
    midtier: 300          // post-training, RL, fine-tuning, research runs
  },
  // Accelerator-hours per run (not tokens), covering training, research and
  // labs' internal model use. Sized so this R&D block is ~50% of the fleet at
  // the start. Anthropic's S-1 (Oct-26): R&D (model development, research,
  // internal usage) was $9.7B vs $2.4B cost of revenue in H1-26, i.e. ~3/4 of
  // its compute, up from ~60% in 2025; xAI and Meta are mostly training,
  // Google and Microsoft mostly serving. Calibration scales training and
  // inference together. The initial gap is independently adjustable.
  trainingComputePerRun: {
    frontier: 900e6,
    midtier: 4.1e6
  }
};

const DEMAND_TEMPLATE_YEAR1 = {
  label: SEGMENT_LABELS.year1,
  asOfDate: DEFAULT_AS_OF_DATE,

  workloadBase: cloneBlock(WORKLOAD_BASE_DEFAULT),
  ...Object.fromEntries(['cachedInput', 'generated'].map(key => [
    key, Object.fromEntries(Object.entries(TOKEN_MIX[key]).map(([segment, value]) =>
      [segment, { value, confidence: 'low', source: 'Illustrative workload mix' }]))
  ])),

  // Growth rates as annual fractions: 1.00 = 100% = 2x, 2.50 = 250% = 3.5x
  // Evidence (Sept 2026 research):
  //   Google surface tokens: 9.7T/mo (May-24) → 480T (May-25, ~50x) → 3.2Q (May-26, ~7x).
  //     Still 3.2Q at the Jul-26 earnings call → current annualized pace ~3-4x.
  //   Google API: 16B → 22B tokens/min in one quarter (~3.6x annualized).
  //   OpenAI API: 6B tokens/min (Oct-25) → 15B (Mar-26), then flat into GPT-5.4.
  //   Revenue cross-check: Anthropic $9B → $65B run-rate (Dec-25 → Jul-26);
  //     OpenAI ~2x YoY to $40B (Aug-26). With blended $/token falling 30-50%/yr,
  //     revenue growth implies token growth of ~5-7x trailing, decelerating.
  // Google's historical ~7x is a provider comparison. The model's opening
  // token weights imply ~10.1x gross growth before blending and feedback.
  // Net compute demand = token growth ÷ software efficiency (model + systems);
  // hardware gains apply only to newly installed accelerators (vintage-tracked).
  // Token counts and efficiency are both far above older estimates; their
  // ratio (net compute) is pinned by what is being built (GW, capex) and
  // the persisting shortage, so both are set from evidence together.
  inferenceGrowth: {
    consumer: { value: 4.50, confidence: 'medium', source: 'Google surfaces 7x YoY to May-26 (I/O 2026: 3.2 quadrillion tokens/month); Gemini app 950M MAU; cheap Flash-class models dominate volume', historicalRange: [2.00, 8.00] },
    enterprise: { value: 6.70, confidence: 'medium', source: 'Google API ~19B tokens/min; MSFT Foundry 1T-token customers 4x YoY; enterprise agents ramping', historicalRange: [3.00, 10.00] },
    agentic: { value: 12.2, confidence: 'low', source: 'Coding agents: Anthropic run-rate 7x in 7 months; OpenRouter weekly tokens ~146T (Sep-26), up many-fold in 2026', historicalRange: [5.00, 25.00] }
  },

  trainingGrowth: {
    frontier: { value: 2.00, confidence: 'medium', source: 'More frontier labs + bigger clusters; GPT-5/Gemini 2/Claude 4 class runs', historicalRange: [0.50, 4.00] },
    midtier: { value: 1.50, confidence: 'low', source: 'Post-training/RL and fine-tuning now a large compute block; growth slower than frontier', historicalRange: [0.75, 3.00] }
  },

  allocation: {
    dcInferenceShare: { value: 0.60, confidence: 'medium', source: 'Share of inference served from the general datacenter pool; the rest runs on the inference-optimized pool. Training always uses the datacenter pool' }
  },

  // Edge offload: fraction of inference tokens served outside hyperscale
  // datacenters: phones and laptops, Macs, self-hosted small servers, and edge
  // boxes (distributed compute). Edge tokens skip datacenter GPUs, CoWoS, HBM,
  // DC power and cooling, but still draw wafer and DRAM supply and use energy
  // (0.6× datacenter energy per token). The total edge share is capped by
  // TRANSLATION_INTENSITIES.edge.maxShareOfInference; the installed edge fleet
  // ramps toward each block's share over a few months.
  edgeOffload: {
    consumer: { value: 0.02, confidence: 'low', source: 'Apple Intelligence, on-device Gemini Nano; ~2% of consumer tokens on-device in 2026', historicalRange: [0.00, 0.10] },
    enterprise: { value: 0.00, confidence: 'medium', source: 'Enterprise inference is overwhelmingly cloud/on-prem datacenter today', historicalRange: [0.00, 0.05] },
    agentic: { value: 0.00, confidence: 'medium', source: 'Agentic workloads require large context + tool access; edge infeasible near-term', historicalRange: [0.00, 0.03] }
  },

  // Extra tokens-per-request growth on top of inferenceGrowth. Zero for Years
  // 1-5: those growth rates come from MEASURED token counts (Google, OpenAI,
  // OpenRouter), which already include longer reasoning and agent chains.
  // Years 6-20 keep the per-request growth + intensity structure, with intensity
  // raised (Jevons effect: as cost per token falls, agents run longer, more
  // often, with larger contexts), so compute demand keeps outgrowing efficiency
  // and outrunning what the supply chain can build.
  intensityGrowth: {
    value: 0,
    confidence: 'medium',
    source: 'Already embedded in measured token growth (reasoning models, agent loops, tool use)',
    historicalRange: [0, 0.60]
  },

};

/**
 * Build demand blocks for all segments:
 * - Year 1 defines full structure (template).
 * - Year 2-5 clone and tweak growth rates.
 * - Years 6-20 ALSO clone the full structure so workloadBase never disappears.
 */
const buildDemandBlocks = () => {
  const blocks = {};

  // Start from full template for every segment (prevents "0 after Year 5").
  ASSUMPTION_SEGMENTS.forEach((seg, idx) => {
    const base = cloneBlock(DEMAND_TEMPLATE_YEAR1);
    delete base.asOfDate; // only include it for year1 display
    blocks[seg.key] = applyBlockLabel(base, seg.key, idx === 0);
  });

  // Targeted tweaks (only the values that should change by period)
  // The realized gross growth rate depends on token shares as well as
  // segment growth, monthly block blending and the demand response.
  // Each year's software efficiency is raised by the same factor as tokens
  // (2.2, 1.77, 1.5, 1.33, 1.2 vs earlier estimates), so net compute demand
  // to 2030 stays where the build-out evidence puts it. The blend runs above
  // the consumer rate as the share of agentic tokens rises.
  // Better models raise tokens per task (agents, reasoning), so volume keeps
  // compounding even as user growth saturates.
  // Year 2
  blocks.year2.inferenceGrowth.consumer.value = 2.54;
  blocks.year2.inferenceGrowth.enterprise.value = 3.43;
  blocks.year2.inferenceGrowth.agentic.value = 6.08;
  // Training + R&D grow about as fast as net inference compute through 2030,
  // holding ~half the fleet (S-1: Anthropic's R&D compute grew ~5x y/y in
  // H1-26 and rose to ~3/4 of its compute; Epoch: frontier training compute
  // ~4-5x/yr). After 2030 inference takes a growing share.
  blocks.year2.trainingGrowth.frontier.value = 1.83;
  blocks.year2.trainingGrowth.midtier.value = 1.49;
  // Edge offload Year 2: Apple Intelligence / Gemini Nano adoption growing
  blocks.year2.edgeOffload.consumer.value = 0.05;
  blocks.year2.edgeOffload.enterprise.value = 0.01;
  blocks.year2.edgeOffload.agentic.value = 0.0;

  // Year 3
  blocks.year3.inferenceGrowth.consumer.value = 1.85;
  blocks.year3.inferenceGrowth.enterprise.value = 2.45;
  blocks.year3.inferenceGrowth.agentic.value = 3.95;
  blocks.year3.trainingGrowth.frontier.value = 1.60;
  blocks.year3.trainingGrowth.midtier.value = 1.49;
  // Edge offload Year 3: distilled models becoming mainstream on flagships
  blocks.year3.edgeOffload.consumer.value = 0.12;
  blocks.year3.edgeOffload.enterprise.value = 0.03;
  blocks.year3.edgeOffload.agentic.value = 0.01;

  // Year 4
  blocks.year4.inferenceGrowth.consumer.value = 1.26;
  blocks.year4.inferenceGrowth.enterprise.value = 1.79;
  blocks.year4.inferenceGrowth.agentic.value = 2.86;
  blocks.year4.trainingGrowth.frontier.value = 1.26;
  blocks.year4.trainingGrowth.midtier.value = 1.15;
  // Edge offload Year 4: mid-range phones get capable NPUs; enterprise edge pilots
  blocks.year4.edgeOffload.consumer.value = 0.22;
  blocks.year4.edgeOffload.enterprise.value = 0.08;
  blocks.year4.edgeOffload.agentic.value = 0.02;

  // Year 5
  blocks.year5.inferenceGrowth.consumer.value = 0.92;
  blocks.year5.inferenceGrowth.enterprise.value = 1.4;
  blocks.year5.inferenceGrowth.agentic.value = 2.12;
  blocks.year5.trainingGrowth.frontier.value = 1.22;
  blocks.year5.trainingGrowth.midtier.value = 1.10;
  // Edge offload Year 5: most consumer queries handled locally for simple tasks
  blocks.year5.edgeOffload.consumer.value = 0.35;
  blocks.year5.edgeOffload.enterprise.value = 0.15;
  blocks.year5.edgeOffload.agentic.value = 0.05;

  // Years 6-20: demand keeps responding to cheaper compute as it did in
  // 2027-30. There, each 1% fall in cost per token (software × hardware
  // efficiency) came with ~1.45% more tokens; each 1% fall in training cost
  // with ~1.46% more frontier and ~1.33% more mid-tier training. Holding
  // those elasticities, with algorithmic efficiency staying strong (no
  // physical floor), token growth ≈ 2.3x/yr (Y6-10), 2.0x (Y11-15), 1.8x
  // (Y16-20) and net compute demand ≈ +30%, +24%, +20%/yr. Segment rates
  // keep the segment mix; "Demand matures" uses a lower elasticity (~1.2).
  // Years 6-10
  blocks.years6_10.inferenceGrowth.consumer.value = 0.52;
  blocks.years6_10.inferenceGrowth.enterprise.value = 0.65;
  blocks.years6_10.inferenceGrowth.agentic.value = 0.9;
  blocks.years6_10.trainingGrowth.frontier.value = 0.62;
  blocks.years6_10.trainingGrowth.midtier.value = 0.55;
  blocks.years6_10.intensityGrowth.value = 0.25;
  // Edge offload Years 6-10: mature ecosystem, on-device becomes default for simple inference
  blocks.years6_10.edgeOffload.consumer.value = 0.5;
  blocks.years6_10.edgeOffload.enterprise.value = 0.25;
  blocks.years6_10.edgeOffload.agentic.value = 0.1;

  // Years 11-15
  blocks.years11_15.inferenceGrowth.consumer.value = 0.45;
  blocks.years11_15.inferenceGrowth.enterprise.value = 0.52;
  blocks.years11_15.inferenceGrowth.agentic.value = 0.61;
  blocks.years11_15.trainingGrowth.frontier.value = 0.385;
  blocks.years11_15.trainingGrowth.midtier.value = 0.345;
  blocks.years11_15.intensityGrowth.value = 0.26;
  // Edge offload Years 11-15: edge AI pervasive; cloud reserved for frontier/long-context
  blocks.years11_15.edgeOffload.consumer.value = 0.6;
  blocks.years11_15.edgeOffload.enterprise.value = 0.35;
  blocks.years11_15.edgeOffload.agentic.value = 0.15;

  // Years 16-20
  blocks.years16_20.inferenceGrowth.consumer.value = 0.35;
  blocks.years16_20.inferenceGrowth.enterprise.value = 0.37;
  blocks.years16_20.inferenceGrowth.agentic.value = 0.43;
  blocks.years16_20.trainingGrowth.frontier.value = 0.26;
  blocks.years16_20.trainingGrowth.midtier.value = 0.23;
  blocks.years16_20.intensityGrowth.value = 0.26;
  // Edge offload Years 16-20: steady state — cloud for frontier, edge for everything else
  blocks.years16_20.edgeOffload.consumer.value = 0.65;
  blocks.years16_20.edgeOffload.enterprise.value = 0.4;
  blocks.years16_20.edgeOffload.agentic.value = 0.2;
  return blocks;
};

export const DEMAND_ASSUMPTIONS_BASE = buildDemandBlocks();

// ============================================
// EFFICIENCY ASSUMPTIONS
// ============================================

// Efficiency calibration.
// SOFTWARE gains (model + systems) raise tokens per GPU-hour for the WHOLE fleet:
//   softwareGain = (1 / (1 - m)) * (1 + s)
// HARDWARE gains (h, h_memory) apply only to newly installed accelerators; the
// engine tracks the fleet by vintage, so old GPUs keep their install-year
// throughput. kw_growth is the rise in IT power per new accelerator, so
// tokens/kWh of a new vintage grows at (1 + h)(1 + h_memory) / (1 + kw_growth).
//
// Software efficiency ≈ token growth ÷ growth in hardware-adjusted compute
// (H100-equivalents). Net effective-compute demand (tokens ÷ software gain)
// grows ~2.1x in Year 1 and ~2x/yr through Year 5.
// Year 1 assumes ~3.75x software gains. The
// workload mix, edge offload and utilization further affect net demand.
//   (Previous 5.25x total efficiency implied demand falling once token growth
//   slowed from ~50x to ~4x, which contradicts every hyperscaler being
//   capacity-constrained through 2026.)
// New-vintage tokens/kWh: 1.75 / 1.20 ≈ 1.46x in Year 1, matching the Excel
//   funding model's frontier path (7 → 11 → 16M tok/kWh, ~1.45-1.57x/yr).
const EFFICIENCY_TEMPLATE_YEAR1 = {
  label: SEGMENT_LABELS.year1,

  modelEfficiency: {
    m_inference: { value: 0.68, confidence: 'medium', source: 'Compute per token of the served mix: distillation, MoE, FP4, speculative decoding, small Flash-class models taking volume. Epoch: price at constant capability falls ~10x/yr (5-10x for frontier); the served mix falls less as users move up to frontier/reasoning models', historicalRange: [0.40, 0.85] },
    m_training: { value: 0.25, confidence: 'low', source: 'Optimizer + architecture gains, partly reinvested in bigger runs', historicalRange: [0.10, 0.40] }
  },

  systemsEfficiency: {
    s_inference: { value: 0.20, confidence: 'medium', source: 'Serving stacks (vLLM/TRT-LLM), batching, KV-cache reuse, disaggregated prefill/decode', historicalRange: [0.10, 0.40] },
    s_training: { value: 0.10, confidence: 'medium', source: 'Distributed training, better data pipelines, compiler optimizations', historicalRange: [0.05, 0.25] }
  },

  hardwareEfficiency: {
    h: { value: 0.40, confidence: 'high', source: 'H200/B100/B200 deployment; ~2-4x gen-over-gen for inference', historicalRange: [0.20, 0.50] },
    h_memory: { value: 0.25, confidence: 'medium', source: 'HBM3E, larger capacity stacks', historicalRange: [0.12, 0.35] },
    kw_growth: { value: 0.20, confidence: 'medium', source: 'All-in IT kW per accelerator: HGX H100 1.3-1.4, GB200 1.8-2.0, GB300 2.0-2.2, VR200 2.8-3.4; TPU ~1.1-1.3 and Trainium ~0.9 moderate the blend (2026 ≈ 1.6 kW)', historicalRange: [0.00, 0.35] }
  }
};

const buildEfficiencyBlocks = () => {
  const blocks = {};
  ASSUMPTION_SEGMENTS.forEach((seg) => {
    blocks[seg.key] = applyBlockLabel(cloneBlock(EFFICIENCY_TEMPLATE_YEAR1), seg.key, false);
  });

  // Per-block gains (software = (1/(1-m))(1+s) on the whole fleet; new-vintage
  // tokens/kWh = (1+h)(1+h_memory)/(1+kw_growth)):
  //   Y1 3.76x / 1.46x, Y2 2.48x / 1.40x, Y3 1.94x / 1.34x, Y4 1.64x / 1.31x,
  //   Y5 1.43x / 1.32x, Y6-10 1.45x / 1.23x, Y11-15 1.40x / 1.16x, Y16-20 1.35x / 1.11x
  // Algorithmic (software) gains stay strong after
  // 2030; hardware gains per watt slow toward physical limits (the engine
  // applies its efficiency knee to hardware only).
  // Year 2: still strong, decelerating
  blocks.year2.modelEfficiency.m_inference.value = 0.548;
  blocks.year2.modelEfficiency.m_training.value = 0.22;
  blocks.year2.systemsEfficiency.s_inference.value = 0.12;
  blocks.year2.systemsEfficiency.s_training.value = 0.08;
  blocks.year2.hardwareEfficiency.h.value = 0.32;
  blocks.year2.hardwareEfficiency.h_memory.value = 0.22;
  blocks.year2.hardwareEfficiency.kw_growth.value = 0.15;

  // Year 3
  blocks.year3.modelEfficiency.m_inference.value = 0.433;
  blocks.year3.modelEfficiency.m_training.value = 0.15;
  blocks.year3.systemsEfficiency.s_inference.value = 0.1;
  blocks.year3.systemsEfficiency.s_training.value = 0.06;
  blocks.year3.hardwareEfficiency.h.value = 0.25;
  blocks.year3.hardwareEfficiency.h_memory.value = 0.18;
  blocks.year3.hardwareEfficiency.kw_growth.value = 0.10;

  // Year 4: moderating
  blocks.year4.modelEfficiency.m_inference.value = 0.338;
  blocks.year4.modelEfficiency.m_training.value = 0.12;
  blocks.year4.systemsEfficiency.s_inference.value = 0.08;
  blocks.year4.systemsEfficiency.s_training.value = 0.05;
  blocks.year4.hardwareEfficiency.h.value = 0.20;
  blocks.year4.hardwareEfficiency.h_memory.value = 0.15;
  blocks.year4.hardwareEfficiency.kw_growth.value = 0.05;

  // Year 5: settling; kW per accelerator stops rising
  blocks.year5.modelEfficiency.m_inference.value = 0.25;
  blocks.year5.modelEfficiency.m_training.value = 0.1;
  blocks.year5.systemsEfficiency.s_inference.value = 0.07;
  blocks.year5.systemsEfficiency.s_training.value = 0.05;
  blocks.year5.hardwareEfficiency.h.value = 0.18;
  blocks.year5.hardwareEfficiency.h_memory.value = 0.12;
  blocks.year5.hardwareEfficiency.kw_growth.value = 0;

  // Years 6-10: diminishing hardware returns
  blocks.years6_10.modelEfficiency.m_inference.value = 0.255;
  blocks.years6_10.modelEfficiency.m_training.value = 0.08;
  blocks.years6_10.systemsEfficiency.s_inference.value = 0.08;
  blocks.years6_10.systemsEfficiency.s_training.value = 0.04;
  blocks.years6_10.hardwareEfficiency.h.value = 0.12;
  blocks.years6_10.hardwareEfficiency.h_memory.value = 0.10;
  blocks.years6_10.hardwareEfficiency.kw_growth.value = 0;

  // Years 11-15: mature
  blocks.years11_15.modelEfficiency.m_inference.value = 0.228;
  blocks.years11_15.modelEfficiency.m_training.value = 0.05;
  blocks.years11_15.systemsEfficiency.s_inference.value = 0.08;
  blocks.years11_15.systemsEfficiency.s_training.value = 0.03;
  blocks.years11_15.hardwareEfficiency.h.value = 0.08;
  blocks.years11_15.hardwareEfficiency.h_memory.value = 0.07;
  blocks.years11_15.hardwareEfficiency.kw_growth.value = 0;

  // Years 16-20: near-mature
  blocks.years16_20.modelEfficiency.m_inference.value = 0.222;
  blocks.years16_20.modelEfficiency.m_training.value = 0.03;
  blocks.years16_20.systemsEfficiency.s_inference.value = 0.05;
  blocks.years16_20.systemsEfficiency.s_training.value = 0.02;
  blocks.years16_20.hardwareEfficiency.h.value = 0.06;
  blocks.years16_20.hardwareEfficiency.h_memory.value = 0.05;
  blocks.years16_20.hardwareEfficiency.kw_growth.value = 0;

  // Independent rates. Initialize to parity to preserve the prior hardware
  // path through block blending, including at block boundaries.
  for (const block of Object.values(blocks)) {
    const hw = block.hardwareEfficiency;
    hw.training = { value: hw.h.value, confidence: 'low', source: 'Initial parity with inference' };
    hw.trainingMemory = { value: hw.h_memory.value, confidence: 'low', source: 'Initial parity with inference' };
  }
  return blocks;
};

export const EFFICIENCY_ASSUMPTIONS_BASE = buildEfficiencyBlocks();

// ============================================
// SUPPLY ASSUMPTIONS
// ============================================

// Baseline expansion that happens regardless of AI demand. Zero by default:
// capacity grows only when demand signals it (shortages and demand forecasts),
// within lead times, the shared physical pools (EUV wafers, DRAM, and industry
// output of grid connections, turbines, transformers and construction labor),
// the two physical ramp limits (EUV tools, power generation), and the
// builders' capital (funding gate). Any non-zero rate here adds exogenous
// growth on top of the demand-driven expansion.
const BASELINE_SOURCE = 'Baseline non-demand expansion; 0 = growth is demand-driven';
const SUPPLY_TEMPLATE_YEAR1 = {
  label: SEGMENT_LABELS.year1,
  expansionRates: {
    packaging: { value: 0, confidence: 'high', source: BASELINE_SOURCE },
    foundry: { value: 0, confidence: 'high', source: BASELINE_SOURCE },
    memory: { value: 0, confidence: 'high', source: BASELINE_SOURCE },
    datacenter: { value: 0, confidence: 'high', source: BASELINE_SOURCE },
    power: { value: 0, confidence: 'high', source: BASELINE_SOURCE }
  }
};

const buildSupplyBlocks = () => {
  const blocks = {};
  ASSUMPTION_SEGMENTS.forEach((seg) => {
    blocks[seg.key] = applyBlockLabel(cloneBlock(SUPPLY_TEMPLATE_YEAR1), seg.key, false);
  });

  // Zero in every period by default (see SUPPLY_TEMPLATE_YEAR1).

  return blocks;
};

export const SUPPLY_ASSUMPTIONS_BASE = buildSupplyBlocks();

// ============================================
// APPLY JSON OVERRIDES (with normalization)
// ============================================

/**
 * Overrides must be block-keyed ({ year1: {...}, years6_10: {...}, ... }) to
 * match the structures the engine reads. Each block's contents are normalized
 * against that block's base template so numeric shorthand becomes { value }
 * objects. Keys that aren't valid block keys would merge into paths nothing
 * reads, so they are skipped with a warning instead.
 */
const normalizeBlockedOverrides = (baseBlocks, overrides, label) => {
  if (!isPlainObject(overrides)) return {};
  const out = {};
  Object.entries(overrides).forEach(([blockKey, blockOverride]) => {
    if (isPlainObject(baseBlocks[blockKey])) {
      out[blockKey] = normalizeOverridesToTemplate(baseBlocks[blockKey], blockOverride);
    } else {
      console.warn(`Ignoring ${label} override key "${blockKey}": not a valid time block (expected one of ${Object.keys(baseBlocks).join(', ')}).`);
    }
  });
  return out;
};

const DEMAND_OVERRIDES_NORM = normalizeBlockedOverrides(DEMAND_ASSUMPTIONS_BASE, assumptionOverrides?.demand || {}, 'demand');
const EFF_OVERRIDES_NORM = normalizeBlockedOverrides(EFFICIENCY_ASSUMPTIONS_BASE, assumptionOverrides?.efficiency || {}, 'efficiency');
const SUPPLY_OVERRIDES_NORM = normalizeBlockedOverrides(SUPPLY_ASSUMPTIONS_BASE, assumptionOverrides?.supply || {}, 'supply');

export const DEMAND_ASSUMPTIONS = deepMerge(DEMAND_ASSUMPTIONS_BASE, DEMAND_OVERRIDES_NORM);
export const EFFICIENCY_ASSUMPTIONS = deepMerge(EFFICIENCY_ASSUMPTIONS_BASE, EFF_OVERRIDES_NORM);
export const SUPPLY_ASSUMPTIONS = deepMerge(SUPPLY_ASSUMPTIONS_BASE, SUPPLY_OVERRIDES_NORM);

// ============================================
// TRANSLATION INTENSITIES (Physical conversion factors)
// ============================================

export const TRANSLATION_INTENSITIES = {
  // Workloads → Accelerators
  compute: {
    // Inference uses frontierTokensPerKwhM × kW × hours × utilization.
    gpuUtilization: {
      training: 0.85
    }
  },

  // Accelerators → Components
  gpuToComponents: {
    hbmStacksPerGpu: { value: 7, confidence: 'medium', source: 'GB300/Rubin/TPU v7: 8 stacks; MI455X: 12; Trainium/others fewer → blended ~7' },
    cowosWaferEquivPerGpu: { value: 0.075, confidence: 'medium', source: '~12 effective B300/Rubin packages per CoWoS-L wafer (0.083); smaller ASIC interposers fit more → blended ~0.075' },

    hybridBondingPerGpu: { value: 0.35, confidence: 'low', source: 'Hybrid bonding roadmap estimates' },
    hybridBondingAdoption: { initial: 0.02, target: 0.25, halflifeMonths: 36, confidence: 'low', source: 'Adoption curve (share of GPUs using hybrid bonding over time)' },

    advancedWafersPerGpu: { value: 0.06, confidence: 'medium', source: 'B300: two ~800mm² dies, ~22-24 accelerators per wafer (0.045); + Grace/Vera, NVSwitch, NICs ≈ 0.06 (Epoch B200 cost breakdown)' },
    serverDramGbPerGpu: { value: 256, confidence: 'medium', source: 'Grace 480 GB per 2 GPUs; x86 HGX ~2 TB per 8 GPUs; Vera up to 750 GB per GPU' },
    ssdTbPerGpu: { value: 2, confidence: 'medium', source: 'Datacenter NVMe storage per GPU' },
    // Memory per accelerator keeps rising (annual growth per time block). HBM
    // grows through bigger stacks (12-hi 36 GB → 16-hi 48-64 GB), so the stack
    // count per accelerator stays at hbmStacksPerGpu while GB per stack rises;
    // both feed the DRAM wafer ceiling (SHARED_SUPPLY_POOLS.memory).
    memoryContentGrowth: {
      hbmGb: { year1: 0.10, year2: 0.20, year3: 0.20, year4: 0.15, year5: 0.15, years6_10: 0.10, years11_15: 0.07, years16_20: 0.05 },
      hostDramGb: { year1: 0.10, year2: 0.35, year3: 0.20, year4: 0.10, year5: 0.10, years6_10: 0.06, years11_15: 0.04, years16_20: 0.03 },
      // Host CPUs per accelerator: 1 per 2 GPUs (Grace/Vera) rising toward
      // ~1:1 by 2028 as agentic AI adds CPU servers (TrendForce; AMD doubled
      // its server-CPU TAM to $120B)
      cpuPerGpu: { year1: 0.10, year2: 0.30, year3: 0.35, year4: 0.05, year5: 0.05, years6_10: 0, years11_15: 0, years16_20: 0 },
      // Flash per accelerator: KV-cache offload and checkpoints (Vera Rubin
      // NVL72 racks ship with ~$1M of NAND); ~2 TB → ~6 TB by 2030
      ssdTb: { year1: 0.10, year2: 0.60, year3: 0.40, year4: 0.20, year5: 0.10, years6_10: 0.05, years11_15: 0.03, years16_20: 0.02 },
      source: 'HBM per accelerator: B300/Rubin 288 GB, MI455X 432 GB, TPU v7 192 GB; Rubin Ultra planned 1 TB but mainline SKU may drop to 192 GB on HBM supply (TrendForce, Aug 2026). Host memory: Vera 1.5 TB per CPU (~750 GB per GPU) vs Grace ~240 GB; CSPs adding RDIMM for agentic AI'
    }
  },

  // Servers → Infrastructure
  serverToInfra: {
    gpusPerServer: { value: 8, confidence: 'high' },
    // Opening-fleet IT kW per accelerator. New vintages grow via hardwareEfficiency.kw_growth.
    kwPerGpu: { value: FLEET_ANCHOR.kwPerAccelerator, confidence: 'medium', source: 'Fleet blend: HGX H100 ~1.3 kW, GB200 NVL72 ~1.7 kW per GPU incl. CPU/network; TPU/Trainium lower' },
    pue: { value: 1.3, confidence: 'high', source: 'Hyperscaler PUE' },
    workerMonthsPerMw: { value: 100, confidence: 'medium', source: '~80-150k worker-months per GW IT (Abilene ~6.4k workers, 1.2 GW facility, ~2 yrs; ~12k MEP field hours/MW)' },
    ftesPerMw: { value: 0.3, confidence: 'medium', source: 'Permanent ops staff: Meta Hyperion ~500 operational jobs for 2+ GW (~0.25/MW); large AI campuses ~0.2-0.5 per MW' },
  },

  powerChain: {
    transformersPerMw: { value: 0.025, confidence: 'medium', source: '~2-3 large power transformers per 100 MW facility with N+1 (CloudHQ 225 MW used 4×100 MVA; ~1.8 MVA/MW)' },
    redundancyFactor: { value: 1.5, confidence: 'high' }
  },

  // Edge inference (phones, PCs, Macs, self-hosted servers). Tokens moved to the
  // edge leave the datacenter (no GPUs, CoWoS, HBM, DC power, cooling,
  // networking) but still need silicon from the SAME wafer and DRAM supply, and
  // still use energy.
  // Edge work is sized in datacenter-equivalent compute units, then:
  //  - wafers/DRAM per unit relative to a datacenter accelerator doing the same
  //    work. ~1x: phone NPUs sit idle ~95% of the time (≈10x more silicon per
  //    token than a DC GPU at ~50% utilization) but run models ~10x smaller.
  //  - phone and PC makers hold long-term wafer/DRAM contracts, so edge demand
  //    is served first, up to maxShareOfSharedSupply (35%) of a shared node's
  //    monthly supply. EUV is not claimed separately: edge wafers already sit
  //    under the EUV-based wafer ceiling.
  //  - energy per token vs the average datacenter token (all-in, incl. cooling):
  //    the SAME model is ~3x less efficient at the edge than batched server
  //    inference (arXiv 2603.23640), ≈2.3x after datacenter PUE. Edge models are
  //    smaller: ~10x for phones (≈0.23x), ~2-3x for Macs and self-hosted
  //    servers (≈0.8-1.1x). Blended ≈0.6x.
  //  - maxShareOfInference caps the total edge share of inference tokens.
  edge: {
    waferIntensityVsDatacenter: { value: 1.0, confidence: 'low', source: 'Low NPU duty cycle offset by much smaller on-device models' },
    dramIntensityVsDatacenter: { value: 1.0, confidence: 'low', source: 'Phone DRAM 8-12 GB → 16-24 GB for on-device models; shares DRAM fabs with servers' },
    energyPerTokenVsDatacenter: { value: 0.6, confidence: 'low', source: 'Same model ~2.3x less efficient at the edge after PUE; edge models smaller (phones ~10x, Macs/self-hosted ~2-3x) → blended ≈0.6x' },
    maxShareOfSharedSupply: { value: 0.35, confidence: 'low', source: 'Edge buyers compete for wafers/DRAM; they can take at most ~35% of the AI-available supply in a month' },
    maxShareOfInference: { value: 0.20, confidence: 'low', source: 'Cap on edge share of all inference tokens: frontier, reasoning and agentic work stays in datacenters' },
    deviceLifeMonths: { value: 36, confidence: 'medium', source: 'Smartphone/PC replacement cycle ~3 years' }
  }
};

// ============================================
// SHARED PHYSICAL SUPPLY POOLS
// ============================================
/**
 * Physical ceilings shared between AI and everything else. Nodes inside a pool
 * (AI wafers, HBM, AI host DRAM) grow with demand; the pool caps them.
 *  - Leading-edge logic: EUV installed base × wafer starts per tool. ASML
 *    deliveries (euv_tools node, ASML's capacity plan) add to the base.
 *    AI may take up to aiMaxShare; phones/PCs/other keep the rest.
 *  - Memory: total DRAM capacity follows the announced fab schedule as a
 *    floor, plus fabs committed when AI memory demand outruns it (fab lead
 *    time, max bit growth). HBM uses ~3x the wafer area per bit of DRAM.
 */
export const SHARED_SUPPLY_POOLS = {
  leadingEdge: {
    euvInstalledStart: 320,         // end-2025, summed ASML shipments; TSMC >56%
    logicShareOfEuv: 0.65,          // remainder mostly DRAM
    waferStartsPerToolMonth: 2000,  // N3 ≈ 5-6 tools per 10k wafers/month; N2 ≈ 6-7
    toolProductivityGrowth: 0.05,   // per-tool throughput upgrades, ~5-10%/yr
    aiMaxShare: 0.8,                // AI took ~60% of N3 in 2026, ~86% planned 2027
    source: 'ASML shipments (44 in 2025, ~65 in 2026); TSMC N3/N2 capacity (TrendForce); SemiAnalysis AI share of N3'
  },
  memory: {
    dramGbPerMonthStart: 3.1e9,     // ~37 EB/yr run-rate end-2025 (~40 EB in 2026, TrendForce)
    growthSchedule: [
      { until: 2026, growth: 0.20 },  // Micron ~20% bit growth 2026
      { until: 2027, growth: 0.24 },  // TrendForce: 2027 DRAM bit growth ~24%
      { until: 2030, growth: 0.20 },  // new fabs: SK hynix Yongin/M15X 2027, Micron ID1 2027, ID2 2028, Samsung P5 ~2028, Micron NY ~2030
      { until: 2045, growth: 0.15 }   // Micron: long-term DRAM bit growth mid-teens CAGR
    ],
    // Demand response: fabs committed when forecast AI memory demand
    // outruns the schedule above (the floor). New fabs take 3-5 years from
    // decision to volume (18+ months to build, then ramp); bit growth over
    // any 12 months is capped (history: >70%/yr in the 1990s, ~50% in
    // 2010-11; slower density scaling now). SK hynix sees demand above
    // supply beyond 2030.
    fabLeadMonths: 30,
    maxBitGrowth: 0.30,
    // A burst is possible near term; sustained growth reverts toward the
    // long-run ~20%/yr (Micron: mid-teens)
    maxBitGrowthSchedule: [{ until: 2030, growth: 0.30 }, { until: 2035, growth: 0.20 }, { until: 2045, growth: 0.15 }],
    gbPerHbmStack: 36,
    hbmWaferAreaMultiplier: 3,
    aiMaxShare: 0.6,                // AI ≈ 32-36% of DRAM wafer-equivalents in 2026
    source: 'TrendForce DRAM/HBM bit output; memory-maker fab schedules'
  },

  /**
   * Industry pools for power and construction. Each is the WHOLE industry's
   * output (in the AI node's units per month, after `conversion`). The growth
   * schedule is a floor; when AI demand outruns AI's share, the industry adds
   * capacity that arrives after leadMonths, with output growth over any 12
   * months capped at maxGrowth (factory, utility and training limits). AI's
   * node grows with demand and can claim up to aiMaxShare of the output.
   */
  industry: {
    grid_interconnect: {
      label: 'Grid connection capacity for new large loads',
      industryStart: 2667,            // MW facility/month ≈ 32 GW/yr ex-China (US ~20 GW/yr new large-load/firm capacity; Europe, Gulf, Asia ex-China ~12)
      growthSchedule: [{ until: 2032, growth: 0.12 }, { until: 2045, growth: 0.07 }],
      aiMaxShare: 0.7,                // DCs ≈ 55% of forecast US load growth (Grid Strategies)
      conversion: 1,
      leadMonths: 48,                 // substations, transmission, generation: 3-5 years
      maxGrowth: 0.15,                // utility capex +17%/yr; China grew capacity 16% in 2025 (543 GW)
      // Bursts fade: US electricity sustained ~7%/yr for two decades (1950-73)
      maxGrowthSchedule: [{ until: 2032, growth: 0.15 }, { until: 2038, growth: 0.10 }, { until: 2045, growth: 0.07 }],
      source: 'FERC, Grid Strategies, utility capex +17%/yr (EEI); 2-4 yr transmission/transformer lead times'
    },
    off_grid_power: {
      label: 'Gas turbine, engine and fuel-cell output',
      industryStart: 6667,            // MW nameplate/month ≈ 80 GW/yr (turbines 60-70 + recips/fuel cells ~10)
      growthSchedule: [{ until: 2030, growth: 0.10 }, { until: 2045, growth: 0.05 }],
      aiMaxShare: 0.4,                // DCs compete with utilities and industry for slots
      conversion: 0.7,                // ~1.4 MW nameplate per MW of firm load (N+1 redundancy)
      leadMonths: 36,                 // new casting/hot-section capacity takes 3-5 years to qualify
      maxGrowth: 0.25,                // OEMs lifting output 25-35%/yr from 2026; BNEF +50% by 2030
      maxGrowthSchedule: [{ until: 2030, growth: 0.25 }, { until: 2035, growth: 0.12 }, { until: 2045, growth: 0.07 }],
      source: 'GE Vernova 20→30 GW/yr by 2030; Siemens ~15-16 GW, sold out to FY2028; MHI doubling; BNEF ~102 GW/yr by 2030; Caterpillar 3x recips'
    },
    transformers_lpt: {
      label: 'Large power transformer output',
      industryStart: 333,             // units/month ≈ 4,000/yr globally (US ~900/yr demand, ~20% domestic)
      growthSchedule: [{ until: 2030, growth: 0.10 }, { until: 2045, growth: 0.06 }],
      aiMaxShare: 0.4,                // utilities and other industry need most transformers
      conversion: 1,
      leadMonths: 36,                 // new plants ~2-3 years (Siemens Charlotte 2027, Hitachi South Boston 2028)
      maxGrowth: 0.20,                // Hitachi doubling capacity 2024-27; ~$2B committed industry-wide
      maxGrowthSchedule: [{ until: 2030, growth: 0.20 }, { until: 2045, growth: 0.10 }],
      source: 'DOE LPT report; Wood Mackenzie 30% deficit; Hitachi/Siemens plant expansions 2027-28'
    },
    dc_construction: {
      label: 'Skilled construction trades in datacenter regions',
      industryStart: 3.0e6,           // workers (worker-months/month): electricians, pipefitters, HVAC in US/Europe/Gulf/Asia ex-China DC regions
      growthSchedule: [{ until: 2032, growth: 0.07 }, { until: 2045, growth: 0.04 }],  // headcount +1-2%/yr plus modular productivity
      aiMaxShare: 0.3,                // ~30% of electricians is the practical limit (SemiAnalysis/BLS arithmetic)
      conversion: 1,
      leadMonths: 48,                 // apprenticeships: 8,000 hours over 4-5 years
      maxGrowth: 0.08,                // headcount ~+2-3%/yr (applications +70% 2022-24) plus modular productivity
      maxGrowthSchedule: [{ until: 2032, growth: 0.08 }, { until: 2045, growth: 0.05 }],
      source: 'BLS: 819k US electricians, +1%/yr; ~12k MEP field hours/MW; modular builds cut field hours 2-3x'
    }
  }
};

// ============================================
// BUILD PIPELINE: FACILITIES, CHIP PROCUREMENT, DEMAND RESPONSE
// ============================================
/**
 * Datacenter facilities are built through an explicit construction pipeline:
 * projects start, are paid for and staffed during construction, and complete
 * on schedule or late. Completed shells wait for power and for chips.
 *
 * Buyers order accelerators for the capacity they are SCHEDULED to energize.
 * When shells or power arrive late, the chips wait in inventory (stranded:
 * bought, not plugged in), and buyers cut new orders until the stock clears.
 *
 * MW here are facility MW (IT × PUE), global ex-China.
 */
const FACILITY_PIPELINE = {
  constructionMonths: 18,           // Goldman: DCs take 18-24 months to build; AI campuses are fast-tracked
  // Share of capacity that completes on schedule (by calendar year of the
  // scheduled completion). The rest slips, on average slipMonthsMean months.
  onTimeShareSchedule: [
    { until: 2028, share: 0.50 },   // Goldman: only ~half of AI capacity scheduled through 2028 on time (50-60% for the next 1-2 years)
    { until: 2045, share: 0.72 }    // Goldman: historical on-time rate ~72%
  ],
  slipMonthsMean: 12,               // delays of 6-24 months are typical (power, equipment, labor, permits)
  // Opening pipeline (under construction at end-2025), scheduled completions.
  // Sized so ACTUAL 2026 completions ≈ 23-25 GW facility (US 16-18 GW gross
  // energizable per Jefferies satellite count ÷ ~0.72 US share) with only
  // half arriving on schedule.
  openingScheduledMW: { firstYear: 34000, nextHalfYear: 20000 },
  openingSlippedMW: 6000,           // 2025-scheduled capacity still unfinished at the start
  openingReadyShellsMW: 0,          // Nadella: short of warm shells, not chips
  // New starts: developers start projects to cover the capacity they expect to
  // need at completion; permitting and site work add a decision lag, and the
  // gap is closed over several months rather than all at once.
  permitLagMonths: 6,
  startSmoothingMonths: 12,
  openingStartsMWPerMonth: 3000,    // starts already decided for the first permitLagMonths (~2025 start pace)
  // Builders size new starts to the budget they expect next year: at least
  // this growth over this year's fundable capex (or last year's realized
  // growth if higher). 2027 consensus: Big-4 capex +30% (Bloomberg avg ~$950B),
  // Street ~$1.1T incl. Oracle, Goldman $1.2T (+50%); AWS and Microsoft plan
  // to roughly double capacity by 2027-28. 0.15 keeps committed construction
  // in step with the funding model; 0.25 over-commits and starves chip buying
  // in 2029-30 without adding 2027-28 spend (energization is power-bound).
  plannedBudgetGrowth: 0.15,
  // Builders never plan more shells than chips can fill (chip supply capacity
  // at its trailing rate and growth); this is the empty-shell slack they
  // accept on top, in months of chip supply.
  maxVacancyMonths: 6,
  source: 'Goldman Sachs (on-time rates, 18-24 mo builds); Jefferies/Alphaville satellite count (US 16-18 GW gross energizable in 2026, low twenties in 2027); SemiAnalysis (22 GW US under vertical construction)'
};

const PROCUREMENT = {
  // Buyers take delivery this many months ahead of scheduled energization
  procurementLeadMonths: 3,
  // Extra stock buyers want in hand (precautionary buying / hoarding), in
  // months of expected energization
  hoardMonths: 2,
  // Months over which buyers work excess (or missing) inventory back to target
  inventoryAdjustMonths: 6,
  // Accelerators bought but not energized at the start (IT GW, 2025 vintage)
  openingStrandedGW: 2.0,
  source: 'Nadella (Nov 2025): chips sitting in inventory without warm shells; Morgan Stanley (Aug 2026): 33 GW US power shortfall = 34% of chip demand through 2028'
};

/**
 * How token demand responds when compute stays scarce. Growth rates are
 * calibrated on tokens actually SERVED at the opening shortage; these rules
 * only act when scarcity is worse than that baseline.
 *  - priceElasticity: demand falls as the scarcity price premium rises
 *    (demand ∝ premium^-elasticity, relative to the opening premium).
 *  - unservedHalfLifeMonths: unserved demand beyond the opening shortage
 *    decays with this half-life (users give up or go elsewhere).
 *  - capabilityFeedback: 0 in the base case. Above 0, a build shortfall also
 *    slows demand GROWTH (less compute → slower model progress → weaker
 *    adoption); growth is scaled by (served share vs baseline)^feedback.
 */
const DEMAND_RESPONSE = {
  openingGap: 0.50,
  cachedWork: TOKEN_MIX.cachedWork,
  generatedWork: TOKEN_MIX.generatedWork,
  // Short-run rationing: demand expressed falls with the scarcity premium
  priceElasticity: 0.5,
  // Token demand responds to the price per token relative to its VALUE to the
  // user: tokens ∝ (price ÷ value per token)^−ε (see calculations.js).
  // Pure price elasticity ε ≈ 1.0: Fradkin (Dec 2025, OpenRouter/Azure) finds
  // ~0.55-1.1 short run; Ramp month to Oct 11, 2026: spend +23%, volume +52%
  // (≈2 on actual prices, incl. new uses). The growth inputs embed a combined
  // 1.45 vs cost per token (2027: ~4.5x tokens on ~2.9x cheaper tokens); with
  // ε = 1.0 the rest is value per token rising (~+60%/yr in 2027).
  tokenPriceElasticity: 1.0,
  calibrationPriceElasticity: 1.0,
  baseTokenPriceElasticity: 1.45,
  elasticityStartYear: 2027,
  // Value per token: implied by measured growth through 2030, then its own
  // path as capability compounds instead of tracking cost declines (tied to
  // cost, value would have grown ~31%/yr in 2031-35, ~24% in 2036-40, ~20% in
  // 2041-45; here never slower than that). Evidence: METR task
  // horizons doubling every ~3.5-4.5 months in 2024-26; frontier per-token
  // prices rising, e.g. $10/$50 per M for GPT-6 Astra and Claude Fable 5.1;
  // S-1: models <6 months old were >80% of Q3-26 revenue).
  valueGrowthSchedule: [
    { until: 2030, growth: 'implied' },
    { until: 2035, growth: 0.40 },
    { until: 2040, growth: 0.30 },
    { until: 2045, growth: 0.20 }
  ],
  unservedHalfLifeMonths: 6,
  capabilityFeedback: 0,
  source: 'Model design: growth rates are measured on served tokens (see DEMAND_ASSUMPTIONS year 1)'
};

// ============================================
// UNIT COSTS (dollars per input)
// ============================================
/**
 * Prices for every supply-chain input, so spend by input = physical volume ×
 * unit price. Volumes come from the engine (accelerators bought, components
 * per accelerator, facility MW under construction). Prices are January 2026
 * levels (global ex-China, contract not spot), then change at the annual rate
 * for each time block. passThrough: share of the node's scarcity price index
 * (tightness) that shows up in the price actually paid; contracted inputs
 * pass little through.
 *
 * group: compute | network | facility | power (capex), embedded (value inside
 * accelerator prices, or inside the input named by `within`; not added to
 * totals), opex.
 * basis: perKw (× kW per accelerator bought), perUnit (× node intensity per
 * accelerator bought), perMwFacility (× facility MW paid for during
 * construction), plus special quantity rules noted per input.
 */
const pc = (year1, year2, year3, year4, year5, years6_10, years11_15, years16_20) =>
  ({ year1, year2, year3, year4, year5, years6_10, years11_15, years16_20 });

export const COST_ASSUMPTIONS_BASE = {
  inputs: [
    // --- Compute & servers (paid when accelerators are bought) ---
    {
      id: 'accelerators', label: 'Accelerators ex-HBM (logic, packaging, vendor margin)', group: 'compute', basis: 'perKw',
      unit: '$ per kW', price: 15800, node: 'gpu_datacenter', passThrough: 0.15,
      // 2027: Rubin racks (~$5-7M, ~190-230 kW) price ~10-15% more per kW than
      // GB300 (~$3.7-4M at ~137 kW); Nvidia guides +70% for FY28 on
      // supply-constrained volume, i.e. higher prices per unit and per kW.
      // Later years: $ per kW has held at ~$30-40k for flagship parts since
      // 2017 (V100 → A100 → H100 → B200 → GB300/Rubin racks): each generation
      // prices 20-30% higher per GPU as power per GPU rises about as fast.
      // Small declines allow for custom-ASIC competition and margin pressure.
      change: pc(0, 0.12, 0.03, -0.03, -0.02, -0.01, -0.01, 0),
      source: 'Nvidia DC compute ~$300B CY26 + AMD ~$15B + custom ASICs ~$50-65B over ~15.5M ex-China units (JPM 16.3M global) ≈ $25-27k/unit ≈ $18k per kW including HBM; less ~$2.2k/kW of HBM at January prices. $/kW roughly flat per generation (Rubin prices rise with power)'
    },
    {
      id: 'hbm', label: 'HBM memory', group: 'compute', basis: 'perUnit', node: 'hbm_stacks', qtyKey: 'hbm_gb',
      unit: '$ per GB', price: 12, passThrough: 0,
      change: pc(0.40, 0.90, -0.05, -0.25, -0.20, -0.10, -0.07, -0.05),
      source: 'Passed through at market price. HBM3E ~$11-13/GB early 2026 with ~20% 2026 contract increases; HBM4 ~$550 per 36 GB stack (~$15/GB). 2027: SK hynix HBM4 reportedly presold at ~$32/GB (Nvidia) to ~$40/GB (AMD); UBS +79%; Nvidia raising server prices ~15% for memory. Here 2027 averages ~$24/GB (blend with HBM3E), ~$32 by year-end, easing once new fabs ramp (2028+)'
    },
    { id: 'host_cpu', label: 'Host CPUs', group: 'compute', basis: 'perUnit', node: 'cpu_server', unit: '$ per CPU', price: 3000, passThrough: 0.1, change: pc(0.15, 0.05, -0.02, -0.03, -0.03, -0.03, -0.03, -0.02), source: 'Grace ~$3k; x86 server CPUs $3-8k; blended per AI server CPU. 2026: Intel list +~10%, open-market server CPUs +~20% since March, EPYC sold out (Tom\'s Hardware, BuySellRam)' },
    { id: 'host_dram', label: 'Server DRAM', group: 'compute', basis: 'perUnit', node: 'dram_server', unit: '$ per GB', price: 14, passThrough: 0, change: pc(0.80, 0.15, -0.20, -0.40, -0.30, -0.12, -0.10, -0.08), source: '64 GB DDR5 RDIMM contract ~$255 (Q3-25) → ~$873 (Q1-26, ~$14/GB) → +58-63% Q2 → +13-18% Q3 (~$25/GB); TrendForce: server DRAM +~270% in 2026; SemiAnalysis: double-digit ASP rise again in 2027; new fab output from 2028 (pre-shortage ~$4/GB)' },
    { id: 'ssd', label: 'Datacenter SSDs', group: 'compute', basis: 'perUnit', node: 'ssd_datacenter', unit: '$ per TB', price: 180, passThrough: 0, change: pc(1.50, 0, -0.30, -0.25, -0.15, -0.10, -0.08, -0.06), source: 'TrendForce: enterprise SSD contract +53-58% Q1-26, +48-53% Q2, +~235% for 2026; enterprise NVMe now ~$300-1,100/TB (30 TB drive ~$22.6k); no new fab supply before 2027' },
    { id: 'nics', label: 'NICs / DPUs', group: 'network', basis: 'perUnit', node: 'dpu_nic', unit: '$ per NIC', price: 1500, passThrough: 0.1, change: pc(0, -0.05, -0.05, -0.05, -0.05, -0.05, -0.04, -0.03), source: 'ConnectX-8 SuperNIC / BlueField ~$1.5-3k; one per accelerator' },
    { id: 'server_assembly', label: 'Server assembly (ODM)', group: 'compute', basis: 'perUnit', node: 'server_assembly', unit: '$ per 8-accelerator server', price: 15000, passThrough: 0.2, change: pc(0, 0, -0.02, -0.02, -0.02, -0.02, -0.02, -0.02), source: 'ODM value-add (boards, chassis, power supplies, integration, margin) ~$30B on ~2M server-equivalents' },
    { id: 'racks', label: 'Racks, PDUs & in-rack power', group: 'compute', basis: 'perUnit', node: 'rack_pdu', unit: '$ per rack', price: 40000, passThrough: 0.2, change: pc(0.05, 0.03, 0, 0, 0, -0.01, -0.01, -0.01), source: 'Rack, busbar, power shelves and PDUs for 40 accelerators' },
    // --- Networking ---
    { id: 'switches', label: 'Switch systems (scale-up & scale-out)', group: 'network', basis: 'perUnit', node: 'switch_asics', unit: '$ per switch ASIC', price: 22000, passThrough: 0.1, change: pc(0, -0.03, -0.05, -0.05, -0.05, -0.05, -0.04, -0.03), source: 'Nvidia networking ~$60B CY26 run-rate + Arista/Celestica/whitebox; NVLink and Ethernet/InfiniBand switch systems' },
    { id: 'optics', label: 'Optical transceivers', group: 'network', basis: 'perUnit', node: 'optical_transceivers', unit: '$ per accelerator-set', price: 1500, passThrough: 0.2, change: pc(0, 0, 0, -0.03, -0.05, -0.05, -0.04, -0.03), source: "Dell'Oro: AI cluster optics ~$26B in 2026; ~$0.5/Gbps (AOI): 800G ~$400-900, 1.6T ~$700-1,300; 2-3 modules per accelerator" },
    { id: 'cables', label: 'Copper cables & AECs', group: 'network', basis: 'perUnit', node: 'infiniband_cables', unit: '$ per cable', price: 100, passThrough: 0.1, change: pc(0, -0.03, -0.05, -0.05, -0.05, -0.05, -0.04, -0.03), source: 'DAC/AEC per link' },
    // --- Facility (paid over construction) ---
    { id: 'shell_mep', label: 'Shell, MEP & fit-out (incl. field labor)', group: 'facility', basis: 'perMwFacility', node: 'dc_construction', unit: '$ per MW facility', price: 8.5e6, passThrough: 0.2, change: pc(0.06, 0.05, 0.04, 0.03, 0.03, 0.02, 0.02, 0.02), source: 'JLL 2026: shell & core $11.3M/MW (+6%); Cushman & Wakefield 2026: $17.6M/MW fully equipped (+21% since Q4-24); here per MW facility, excluding items priced separately below' },
    { id: 'liquid_cooling', label: 'Liquid cooling (CDUs, cold plates)', group: 'facility', basis: 'coolingPerMwFacility', node: 'liquid_cooling', unit: '$ per CDU-unit (20 accelerators)', price: 14000, passThrough: 0.2, change: pc(0.05, 0.05, 0, -0.02, -0.02, -0.02, -0.02, -0.02), source: 'Tom\'s Hardware: ~$50k cooling per NVL72 rack (~$700 per accelerator), rising to ~$56k for NVL144' },
    // --- Power (paid over construction) ---
    { id: 'transformers', label: 'Large power transformers', group: 'power', basis: 'transformersPerMwFacility', node: 'transformers_lpt', unit: '$ per transformer', price: 4.0e6, passThrough: 0.2, change: pc(0.15, 0.08, 0, -0.02, -0.03, -0.03, -0.02, -0.02), source: 'Substation units $0.15-2M+; LPTs (100+ MVA) several $M; finished-unit costs +30-60% in 2026 (GOES, copper); 128-144 wk lead times' },
    { id: 'backup_power', label: 'Backup power (gensets, UPS, batteries)', group: 'power', basis: 'backupPerMwFacility', node: 'backup_power', unit: '$ per MW backup', price: 0.8e6, passThrough: 0.2, change: pc(0.08, 0.05, 0.02, 0, 0, -0.01, -0.01, -0.01), source: 'Diesel gensets ~$0.5-0.7M/MW plus UPS and batteries; 1.5 MW of backup per MW facility' },
    { id: 'onsite_generation', label: 'On-site generation (turbines, engines)', group: 'power', basis: 'onsitePerMwFacility', node: 'off_grid_power', unit: '$ per MW firm load', price: 3.0e6, passThrough: 0.2, change: pc(0.12, 0.08, 0.03, 0, -0.02, -0.03, -0.02, -0.02), source: 'New gas orders ~$2,000-2,500/kW installed (GE Vernova pricing +10-20 pts in H1-26; WoodMac turbines ~$600/kW by 2027 equipment only); ~1.4 MW nameplate per MW firm' },
    { id: 'grid_connection', label: 'Grid connection (developer-paid)', group: 'power', basis: 'gridPerMwFacility', node: 'grid_interconnect', unit: '$ per MW grid', price: 0.25e6, passThrough: 0.2, change: pc(0.05, 0.05, 0.05, 0.03, 0.03, 0.02, 0.02, 0.02), source: 'Substations and network upgrades ~$100-500/kW where the developer pays (most PJM upgrades are socialized)' },
    // --- Supplier value inside the ex-HBM accelerator price (not added to totals) ---
    { id: 'emb_wafers', label: 'Leading-edge logic wafers', group: 'embedded', basis: 'perUnit', node: 'advanced_wafers', unit: '$ per wafer', price: 20000, passThrough: 0, change: pc(0.05, 0.12, 0.08, 0.05, 0.03, 0.02, 0.02, 0.02), source: 'TSMC N3 ~$20k/wafer (Aug 2026), N2 ~$30k; mix shifts to N2/A16 from 2027' },
    { id: 'emb_cowos', label: 'CoWoS advanced packaging', group: 'embedded', basis: 'perUnit', node: 'cowos_capacity', unit: '$ per wafer-equivalent', price: 10000, passThrough: 0, change: pc(0.05, 0.03, 0, -0.03, -0.03, -0.03, -0.03, -0.02), source: 'TrendForce (Apr 2026): CoWoS wafer ASP nearing 7nm-class levels' },
    { id: 'emb_substrate', label: 'ABF substrates', group: 'embedded', basis: 'perUnit', node: 'abf_substrate', unit: '$ per sqm', price: 15000, passThrough: 0, change: pc(0.05, 0, -0.03, -0.03, -0.03, -0.03, -0.02, -0.02), source: '~$300 of substrate per large accelerator package' },
    { id: 'emb_test', label: 'Final test & assembly (OSAT)', group: 'embedded', basis: 'perUnit', node: 'osat_test', unit: '$ per accelerator', price: 150, passThrough: 0, change: pc(0, 0, -0.02, -0.02, -0.02, -0.02, -0.02, -0.02), source: 'OSAT test/burn-in per accelerator' },
    // --- Supplier value inside the optical transceiver price (not added to totals) ---
    { id: 'emb_lasers', label: 'InP laser chips (EML, CW)', group: 'embedded', within: 'optics', basis: 'perUnit', node: 'optical_lasers', unit: '$ per accelerator-set', price: 250, passThrough: 0.5, change: pc(0, 0, -0.03, -0.05, -0.05, -0.04, -0.03, -0.03), source: '~$10-40 per laser (100G/200G EML, CW for silicon photonics), 4-8 per module, 2-3 modules per accelerator: ~20% of transceiver value at pre-shortage prices. Scarcity passes through strongly (LTAs; double-digit 200G EML price rises in 2026)' },
    // --- Operating spend (not capex) ---
    { id: 'electricity', label: 'Datacenter electricity', group: 'opex', basis: 'electricity', unit: '$ per kWh', price: null, passThrough: 0, change: pc(0, 0, 0, 0, 0, 0, 0, 0), source: 'Uses FINANCING_ASSUMPTIONS.scalars.electricityPricePerKwh growing at electricityPriceGrowth, and average power draw (idle + utilization)' },
    { id: 'ops_staff', label: 'Datacenter operations staff', group: 'opex', basis: 'staff', unit: '$ per FTE-year', price: 180000, passThrough: 0.1, change: pc(0.04, 0.04, 0.03, 0.03, 0.03, 0.03, 0.03, 0.03), source: 'Loaded cost of DC technicians and engineers; ~1 FTE per MW (serverToInfra.ftesPerMw)' }
  ],
  source: 'See each input. Accelerator prices are blended across Nvidia, AMD and custom ASICs; facility prices are global ex-China averages.'
};

// ============================================
// CAPITAL FINANCING (ported from AI_Capex_Funding_Model.xlsx, Sept 2026)
// ============================================
/**
 * Economics + funding layer. The physical engine decides what CAN be built;
 * this layer decides what can be PAID FOR. When applyFundingConstraint is on,
 * each year's fundable capex (by builder tier) is a monthly budget shared by
 * chip purchases and construction payments (rationed proportionally when short).
 *
 * Linked from the physical engine (not inputs here): installed / required /
 * deployed GW, fleet tokens/kWh by vintage, training share, scarcity ratio.
 *
 * Annual paths: the Excel's explicit years (2026-2032) are kept as given;
 * later years extend with the stated rules. When FLEET_ANCHOR rolls forward,
 * update the explicit years to match.
 */
const FIN_YEARS = Array.from({ length: GLOBAL_PARAMS.horizonYears }, (_, i) => MODEL_START_YEAR + i);
// Hardware throughput per watt rises by this factor over a calendar year
// (new-vintage: (1+h)(1+h_memory)/(1+kw_growth), blended across block edges)
const hardwareGainForYear = (year) => {
  const v = (x) => (x && typeof x === 'object' && 'value' in x ? x.value : (x ?? 0));
  const E = EFFICIENCY_ASSUMPTIONS_BASE;
  let gain = 1;
  for (let k = 0; k < 12; k++) {
    const m = Math.max(1, (year - GLOBAL_PARAMS.startYear) * 12 + k);
    const r = (pick) => blendBlockValue(m, (key) => v(pick(E[key])));
    gain *= Math.pow((1 + r((b) => b.hardwareEfficiency.h)) * (1 + r((b) => b.hardwareEfficiency.h_memory)) / (1 + r((b) => b.hardwareEfficiency.kw_growth)), 1 / 12);
  }
  return gain;
};
// The financing model counts tokens per kWh of hardware (software gains
// show up as more demand served, not more revenue per GW). After 2030 the
// price per such token falls with hardware cost per token, so revenue per GW
// holds roughly flat, like GPU rental rates and capex per kW.
const TOKEN_PRICE_PASS_THROUGH = 1.0;
// Price per unit of compute holds up while demand outruns supply (Anthropic
// S-1: revenue per $ of compute up ~3.7x y/y; cost per task cut 25-40% per
// release "while preserving our margins"). Once supply catches up, part of
// the premium over the cost-based path fades; rising value per token (frontier
// tiers priced up) keeps the rest, ending ~45% above the cost-only path.
const PRICE_NORMALIZATION = { fromYear: 2031, toYear: 2033, extraChange: -0.06 };

const buildPath = (explicit, extend) => {
  const out = {};
  let prev = null;
  FIN_YEARS.forEach((year) => {
    const value = explicit[year] !== undefined ? explicit[year] : extend(year, prev);
    out[year] = value;
    prev = value;
  });
  return out;
};

export const FINANCING_ASSUMPTIONS_BASE = {
  applyFundingConstraint: true,

  // Base year (end of FLEET_ANCHOR year) anchors
  baseYear: {
    // $/M tokens. Re-anchored Oct-26 so 2026 AI revenue is ~$200B with ~half of
    // compute on training and R&D (Anthropic S-1: ~$55B of 2026 revenue,
    // roughly a quarter to a third of the total)
    blendedPricePerMTokens: 0.68
  },

  // Capex is built bottom-up from COST_ASSUMPTIONS: chips are paid when
  // bought, facilities while under construction. Capex per GW and the compute
  // share of capex are therefore outputs, not inputs.
  scalars: {
    computeLifeYears: 6,           // depreciation life, compute
    facilityLifeYears: 20,         // depreciation life, facility & power
    cashTaxRate: 0.20,
    variableCostPctOfRevenue: 0.30, // lab margin / pass-through, model R&D, SG&A
    otherOpexPerGwYr: 1.2,         // $B per GW-yr: staff, maintenance, network, software
    electricityPricePerKwh: 0.09,   // US industrial ~8.9¢ (EIA, YTD Jun-26); PJM wholesale +76% in Q1-26
    electricityPriceGrowth: 0.025,  // nominal $/kWh growth per year (grid capex, load growth)
    idlePowerShare: 0.50,          // power draw at zero utilization, share of peak
    scarcityElasticity: 0.50,      // price premium per unit of unmet-demand ratio (prior year)
    maxScarcityPremium: 2.0,
    otherRevenuePerGwYr: 0,        // $B, GPU rental / fine-tuning not captured as tokens
    legacyCapexPerGw: 32,          // $B per GW IT for the pre-2026 fleet (2023-25 AI capex ≈ $770B for ~24 GW; sets opening D&A and invested capital)
    // How far a builder with funding room expands beyond its share to pick up
    // a constrained builder's projects (×share). Oct-26: hyperscalers came in
    // below on capex while neocloud debt dried up, so take-over is partial.
    spillAbsorption: 0.15
  },

  // Multipliers on all capital-markets channel capacity (scenario levers)
  marketCapacityMultiplier: { debt: 1.0, equity: 1.0 },

  paths: {
    // Blended $/M token price change (base path, before scarcity premium).
    // 2026-30 from observed pricing and the S-1 (price per unit of compute
    // falls slowly while capacity is short); after that, tied to hardware cost
    // per token at TOKEN_PRICE_PASS_THROUGH (≈ −19%/yr in the early 2030s,
    // −14% late 2030s, −10% in the 2040s), plus PRICE_NORMALIZATION in
    // 2031-33 as the shortage premium fades.
    priceChange: buildPath(
      // 2026: effective token cost down only ~6-20% YTD (YipitData, OpenRouter,
      // frontier index) with H100 rental up. 2027-29: committed compute keeps
      // capacity short (S-1: demand "outstrips supply for the foreseeable
      // future"), so price per unit of compute falls ~10%/yr; 2030 steeper.
      { 2026: -0.20, 2027: -0.10, 2028: -0.10, 2029: -0.10, 2030: -0.15 },
      (year) => {
        const costBased = Math.pow(hardwareGainForYear(year), -TOKEN_PRICE_PASS_THROUGH);
        const fade = year >= PRICE_NORMALIZATION.fromYear && year <= PRICE_NORMALIZATION.toYear
          ? 1 + PRICE_NORMALIZATION.extraChange : 1;
        return +(costBased * fade - 1).toFixed(3);
      }
    ),
    // Effective utilization of the ENERGIZED fleet (MFU, idle, hoarded
    // capacity). Chips bought but not yet energized are tracked separately.
    utilization: buildPath(
      { 2026: 0.50, 2027: 0.53, 2028: 0.56, 2029: 0.58, 2030: 0.60, 2031: 0.62, 2032: 0.65 },
      (year, prev) => Math.min(0.70, +(prev + 0.01).toFixed(2))
    )
  },

  // Builder tiers. share = base allocation of each year's build (normalized to sum to 1)
  tiers: [
    {
      // Calibrated to Q2-2026 guidance: 2026 capex ~$730B (AMZN ~$220B, GOOGL
      // $195-205B, MSFT ~$175B CY26, META $130-145B), ~90% AI; operating cash
      // flow ~$640B growing ~12-15%/yr on cloud; buybacks + dividends ~$150B.
      // ~1/3 of 2026 capex funded externally (bonds, SPVs, Alphabet's equity
      // raise); 2027 consensus ($950B Bloomberg avg, $1.1T Street incl. Oracle,
      // Goldman $1.2T) implies ~40-45%, so the ceiling is 50%.
      id: 'A', name: 'Big-4 hyperscalers', note: 'MSFT, GOOGL, AMZN, META',
      share: 0.72, legacyOcf: 520, legacyOcfGrowth: 0.12, shareholderReturns: 150,
      cash: 380, minCash: 150, debt: 260, legacyEbitda: 700, legacyEbitdaGrowth: 0.12,
      maxExternalShareOfCapex: 0.50, costOfDebt: 0.05, maxDebtToEbitda: 1.5
    },
    {
      // Oracle (~$50B), CoreWeave (~$30-35B), xAI (~$30B), other neoclouds and
      // third-party developers of leased AI shells; ~85-90% externally financed
      // in 2025-26 (DDTLs, project finance, ABS). Oct-26: debt markets have
      // largely shut for neoclouds without non-AI revenue (CoreWeave CDS at
      // distress levels) and Oracle capped new capital-markets funding at $20B
      // for FY27-30, aiming to self-fund from FY29.
      id: 'B', name: 'Leveraged builders', note: 'Oracle, CoreWeave/Nebius/neoclouds, xAI, DC developers',
      share: 0.22, legacyOcf: 25, legacyOcfGrowth: 0.05, shareholderReturns: 5,
      cash: 40, minCash: 15, debt: 170, legacyEbitda: 40, legacyEbitdaGrowth: 0.05,
      // Contracted-offtake project finance supports ~6x (CoreWeave runs above
      // 6x); outside money now capped at ~3/4 of capex, at wider spreads
      maxExternalShareOfCapex: 0.75, costOfDebt: 0.10, maxDebtToEbitda: 6.0,
      // 2026 was already financed at ~88% outside money; tighter from 2027
      maxExternalShareSchedule: { 2026: 0.88, 2027: 0.75 }
    },
    {
      // Stargate UAE, Humain (PIF), G42, SoftBank, EU/Asia sovereign AI
      // (~$50B in 2026), mostly equity-funded.
      id: 'C', name: 'Sovereign & other', note: 'Gulf, SoftBank/Stargate equity, other',
      share: 0.06, legacyOcf: 0, legacyOcfGrowth: 0, shareholderReturns: 0,
      cash: 20, minCash: 5, debt: 10, legacyEbitda: 0, legacyEbitdaGrowth: 0,
      maxExternalShareOfCapex: 0.92, costOfDebt: 0.085, maxDebtToEbitda: 4.0
    }
  ],

  // Capital-markets absorption capacity (AI-available, $B/yr). capacity = first
  // model year; compounds at growth thereafter. alloc = share to tiers A/B/C.
  channels: [
    { id: 'us_ig', name: 'US investment-grade bonds', type: 'debt', capacity: 220, growth: 0.08, alloc: [0.8, 0.1, 0], note: 'Big-5 issued $121B in 2025; order-book coverage fell 5x → <2x Feb→Jul 2026' },
    { id: 'exus_ig', name: 'Ex-US IG bonds (EUR/JPY/CHF)', type: 'debt', capacity: 50, growth: 0.10, alloc: [0.7, 0.15, 0], note: 'Reverse Yankee / Samurai' },
    { id: 'private_credit', name: 'Private credit / direct lending', type: 'debt', capacity: 200, growth: 0.08, alloc: [0.3, 0.36, 0.1], note: 'Morgan Stanley: ~$800B of $1.5T gap through 2028; leveraged-builder access cut ~40% (Oct-26 neocloud credit stress)' },
    { id: 'abs', name: 'Data-center ABS / CMBS', type: 'debt', capacity: 25, growth: 0.10, alloc: [0.2, 0.7, 0.1], note: 'JPM $30-40B/yr' },
    { id: 'hy', name: 'Leveraged loans / high yield', type: 'debt', capacity: 15, growth: 0.10, alloc: [0, 0.9, 0.1], note: '9-12.5% coupons; CoreWeave CDS at distress levels (Oct-26)' },
    { id: 'converts', name: 'Convertibles', type: 'debt', capacity: 12, growth: 0.05, alloc: [0, 0.9, 0.1], note: 'CRWV converts at 1.75%' },
    { id: 'bank', name: 'Bank loans / project finance', type: 'debt', capacity: 80, growth: 0.06, alloc: [0.3, 0.4, 0.2], note: 'AMZN $17.5B loan; DDTL facilities. Neocloud builds for Anthropic (Nscale $44.6B, Lambda $41.3B) depend on this financing' },
    { id: 'spv', name: 'SPV / JV / lease financing', type: 'debt', capacity: 120, growth: 0.10, alloc: [0.6, 0.3, 0.1], note: 'Meta Hyperion-style off-balance-sheet' },
    { id: 'public_equity', name: 'Public equity follow-ons / ATM', type: 'equity', capacity: 100, growth: -1.0, alloc: [0.8, 0.2, 0], note: 'Hyperscalers done issuing after 2026 (Alphabet $84.75B Jun-2026)' },
    { id: 'ipo_private', name: 'IPOs & private rounds', type: 'equity', capacity: 200, growth: -0.30, alloc: [0, 0.7, 0.3], note: 'Lab, neocloud and IPO equity: Anthropic alone raised $110B of preferred in H1-26 (S-1) and is listing; fades as labs self-fund' },
    { id: 'sovereign', name: 'Sovereign wealth', type: 'equity', capacity: 80, growth: -0.50, alloc: [0.1, 0.3, 0.6], note: 'MGX, PIF, QIA, Mubadala; tapering' },
    { id: 'vendor', name: 'Strategic / vendor equity', type: 'equity', capacity: 80, growth: -0.15, alloc: [0.1, 0.6, 0.3], note: 'Circular financing flag (BIS). S-1: Broadcom $42B, Google $20B, Amazon $15B note facilities and AMD $5B equity for one lab, tied to compute deliveries' }
  ],

  source: 'AI_Capex_Funding_Model.xlsx (Sept 2026 calibration anchors)'
};

// Monthly-updater overrides (assumptionOverrides.json → "financing"). Arrays
// (tiers, channels) are replaced wholesale; objects merge key by key.
export const FINANCING_ASSUMPTIONS = deepMerge(FINANCING_ASSUMPTIONS_BASE, assumptionOverrides?.financing || {});

// Build pipeline, procurement and demand response (assumptionOverrides.json → "build")
export const BUILD_ASSUMPTIONS_BASE = {
  pipeline: FACILITY_PIPELINE,
  procurement: PROCUREMENT,
  demandResponse: DEMAND_RESPONSE
};
export const BUILD_ASSUMPTIONS = deepMerge(BUILD_ASSUMPTIONS_BASE, assumptionOverrides?.build || {});

// Unit costs (assumptionOverrides.json → "costs": { <inputId>: { price, change: { year2: ... } } })
export const COST_ASSUMPTIONS = {
  ...COST_ASSUMPTIONS_BASE,
  inputs: COST_ASSUMPTIONS_BASE.inputs.map((input) => deepMerge(input, assumptionOverrides?.costs?.[input.id] || {}))
};

// ============================================
// MACRO SANITY CHECK (Outputs and Assumptions tabs)
// ============================================
// Puts AI revenue and capex next to GDP and the white-collar wage bill for the
// same scope as the model (world ex-China), in REAL 2025 US$. Output only:
// nothing here feeds back into demand, build or funding.
//   GDP = trend GDP without AI + AI uplift (all in 2025 $)
//   trend: 2025 GDP less the 2025 AI uplift, grown at the 1990-2025 real rate
//   AI uplift = (AI revenue × outputPerRevenue + AI capex × capexAdditionality)
//               ÷ GDP deflator (the model's $ are nominal)
// Growth contributions are exact: ΔTrend / GDP(t-1) + ΔAI uplift / GDP(t-1).
// Shares of GDP and of the wage bill are the same in real or nominal terms.
export const MACRO_ASSUMPTIONS = {
  scope: 'World ex-China, real 2025 US$',
  baseYear: 2025,
  gdpBaseYearT: 97.5,
  // Real GDP growth at market exchange rates, 1990-2025: world ≈ 2.8-2.9%/yr
  // (World Bank WDI), less China's ~0.6-0.7 pp contribution ≈ 2.4%/yr ex-China
  trendGrowth: 0.024,
  // Nominal US$ growth over the same period: ($22.6T world − $0.4T China in
  // 1990) → ($117T − $19.6T in 2025) = (97.5 / 22.2)^(1/35) − 1 ≈ 4.3%/yr.
  // The gap is the deflator used to turn the model's nominal $ into 2025 $:
  // 1.043 / 1.024 − 1 ≈ 1.9%/yr. (A hedonic AI price index would deflate AI
  // output far more and show a larger real AI contribution.)
  nominalTrendGrowth: 0.043,
  // Pay of white-collar (office, professional, managerial) workers as a share
  // of GDP. US: ~$7-9T of ~$12T wages on ~$30T GDP (~27%); lower in emerging
  // economies, so ~18% across the ex-China world (~$17.5T in 2025)
  whiteCollarShareOfGdp: 0.18,
  // Measured GDP per $1 of AI revenue. Buyers keep most of the value (labs
  // capture maybe 25-30% of it), but only part shows up in measured GDP:
  // consumer surplus is not counted and displaced workers are only partly
  // re-employed. 1 = output rises by what AI costs; 3-4 = all value, fully
  // re-employed labor.
  outputPerRevenue: 1.5,
  // Share of AI capex that adds to demand rather than displacing other
  // investment or consumption (1 = fully additional, as headline
  // "capex added X pp to GDP" figures assume)
  capexAdditionality: 0.5,
  // 2025 starting points (the model's first simulated year is 2026)
  base2025: { aiRevenueB: 90, aiCapexB: 550 },
  source: 'World Bank WDI (world GDP 1990, current US$), IMF WEO 2025 (world ≈ $117T, China ≈ $19.6T); BEA/BLS for US wage split; 2025 AI revenue and capex are rough estimates (labs + clouds; hyperscaler + neocloud AI capex)'
};

// ============================================
// SCENARIOS
// ============================================

export const SCENARIOS = {
  base: {
    id: 'base',
    name: 'Base Case',
    description: 'Segment growth implies roughly 10× gross tokens in Year 1 before feedback. Inference software improves throughput by about 3.8×. After 2030 demand keeps responding to cheaper compute as in 2027-30 and algorithmic gains stay strong. Training and R&D hold ~half of compute through 2030 and price per unit of compute falls ~10%/yr in 2027-29 while capacity is short (Anthropic S-1). Sourced physical pools that respond to demand within physical limits, and the Excel funding model.',
    summary: { demand: 'Base', efficiency: 'Base', supply: 'Base' },
    overrides: {}
  },

  // Demand and efficiency scenarios scale the current base (see
  // applyScenarioScaling in calculations.js), so they stay relative to it.
  highDemandSlowEfficiency: {
    id: 'highDemandSlowEfficiency',
    name: 'High Demand / Slow Efficiency',
    description: 'Token growth multiples 25% above base for five years; software efficiency compounds at 0.6× and hardware at 0.8× the base pace (log terms).',
    summary: { demand: 'Base × 1.25 per year (Years 1-5)', efficiency: 'Software gains 0.6× as fast, hardware 0.8× (log terms)', supply: 'Base' },
    overrides: {
      scaling: {
        tokenGrowth: { factor: 1.25, blocks: FIRST_FIVE_YEAR_KEYS },
        trainingGrowth: { factor: 1.15, blocks: FIRST_FIVE_YEAR_KEYS },
        softwareEfficiency: { factor: 0.6 },
        hardwareEfficiency: { factor: 0.8 }
      }
    }
  },

  highDemandFastEfficiency: {
    id: 'highDemandFastEfficiency',
    name: 'Efficiency Outruns Demand',
    description: 'Token growth multiples 25% above base for five years, but software efficiency compounds 1.5× and hardware 1.15× as fast as base, so cost per token falls faster than usage grows: compute demand shrinks and capacity overhangs. The bear case for the build-out.',
    summary: { demand: 'Base × 1.25 per year (Years 1-5)', efficiency: 'Software gains 1.5× faster, hardware 1.15× (log terms)', supply: 'Base' },
    overrides: {
      scaling: {
        tokenGrowth: { factor: 1.25, blocks: FIRST_FIVE_YEAR_KEYS },
        trainingGrowth: { factor: 1.15, blocks: FIRST_FIVE_YEAR_KEYS },
        softwareEfficiency: { factor: 1.5 },
        hardwareEfficiency: { factor: 1.15 }
      }
    }
  },

  demandMatures: {
    id: 'demandMatures',
    name: 'Demand Matures After 2030',
    description: 'Same as base through 2030, then demand responds less to cheaper compute (elasticity ~1.2 instead of ~1.45): token growth ~2.0x/yr (2031-35), ~1.8x (2036-40), ~1.6x (2041-45), net compute demand ~+8-12%/yr, and training compute grows slower than training efficiency.',
    summary: { demand: 'Base to 2030; slower after (elasticity ~1.2)', efficiency: 'Base', supply: 'Base' },
    overrides: {
      demand: {
        years6_10: { inferenceGrowth: { consumer: 0.32, enterprise: 0.43, agentic: 0.65 }, trainingGrowth: { frontier: 0.25, midtier: 0.30 } },
        years11_15: { inferenceGrowth: { consumer: 0.28, enterprise: 0.35, agentic: 0.43 }, trainingGrowth: { frontier: 0.15, midtier: 0.20 } },
        years16_20: { inferenceGrowth: { consumer: 0.22, enterprise: 0.24, agentic: 0.30 }, trainingGrowth: { frontier: 0.10, midtier: 0.12 } }
      }
    }
  },

  demandSlowdown: {
    id: 'demandSlowdown',
    name: 'Demand Slowdown (Capex Hangover)',
    // Relative to base, so it stays meaningful as base token and efficiency
    // rates change: absolute token rates set when efficiency improved ~2x/yr
    // made compute demand collapse once efficiency was calibrated to ~5x/yr.
    description: 'Adoption disappoints for five years: token growth multiples 25% below base (training 20% below), so compute demand grows ~+20%/yr instead of +40-55%. The opening shortage is mostly built out, capex falls ~25%/yr in 2027-28 (a telecom-2001-style hangover), then base growth resumes from the lower level.',
    summary: { demand: 'Base × 0.75 per year (Years 1-5)', efficiency: 'Base', supply: 'Base' },
    overrides: {
      scaling: {
        tokenGrowth: { factor: 0.75, blocks: FIRST_FIVE_YEAR_KEYS },
        trainingGrowth: { factor: 0.8, blocks: FIRST_FIVE_YEAR_KEYS }
      }
    }
  },

  geopoliticalShock: {
    id: 'geopoliticalShock',
    name: 'Geopolitical Shock',
    description: 'Regional disruption in Year 3 halves CoWoS, advanced-wafer and HBM capacity, recovering over three years.',
    summary: { demand: 'Base', efficiency: 'Base', supply: 'CoWoS, wafers, HBM −50% in 2028, 3-yr recovery' },
    overrides: {
      supply: {
        shockMonth: 24,
        affectedNodes: ['cowos_capacity', 'advanced_wafers', 'hbm_stacks'],
        capacityReduction: 0.50,
        recoveryMonths: 36
      }
    }
  },

  creditCrunch: {
    id: 'creditCrunch',
    name: 'Credit Crunch',
    description: 'AI-available debt absorption falls 60% and new equity dries up; hyperscalers become market-limited instead of self-limited.',
    summary: { demand: 'Base', efficiency: 'Base', supply: 'Debt capacity −60%, equity −80%' },
    overrides: {
      financing: {
        marketCapacityMultiplier: { debt: 0.4, equity: 0.2 }
      }
    }
  },

  buildDelays: {
    id: 'buildDelays',
    name: 'Build Delays Slow AI Progress',
    description: 'Only 40% of capacity completes on time through 2030, with slips averaging 15 months; the compute shortfall also slows demand growth (less compute → slower model progress → weaker adoption).',
    summary: { demand: 'Growth slows with the build shortfall (feedback 0.5)', efficiency: 'Base', supply: '40% on time to 2030, 15-month slips' },
    overrides: {
      build: {
        pipeline: { onTimeShareSchedule: [{ until: 2030, share: 0.40 }, { until: 2045, share: 0.72 }], slipMonthsMean: 15 },
        demandResponse: { capabilityFeedback: 0.5 }
      }
    }
  },

  hyperscalerPullback: {
    id: 'hyperscalerPullback',
    name: 'Hyperscaler Pullback',
    description: 'The Big-4 choose to slow the arms race: external funding capped at 20% of capex and shareholder returns raised 50%.',
    summary: { demand: 'Base', efficiency: 'Base', supply: 'Big-4 fundable capex cut (external ≤20%, returns +50%)' },
    overrides: {
      financing: {
        tiers: FINANCING_ASSUMPTIONS_BASE.tiers.map((t) => (t.id === 'A'
          ? { ...t, maxExternalShareOfCapex: 0.20, shareholderReturns: t.shareholderReturns * 1.5 }
          : t))
      }
    }
  },

  tight2026: {
    id: 'tight2026',
    name: '2026 Tight Market',
    description: 'Deeper opening shortage: month-0 demand is 1.8x the installed fleet instead of 1.5x.',
    summary: { demand: 'Opening gap 1.8x installed (base 1.5x)', efficiency: 'Base', supply: 'Base' },
    overrides: {
      calibration: { targetRatio: 1.8 }
    }
  },

  // ---- Demand: response to price, and value per token ----
  // Base: tokens ∝ (price ÷ value per token)^−1.0, value per token as measured
  // through 2030, then +40%/yr (2031-35), +30% (2036-40), +20% (2041-45).
  priceResponseLow: {
    id: 'priceResponseLow',
    name: 'Low Price Response (ε 0.7)',
    description: 'From 2027 token demand responds weakly to cheaper (value-adjusted) tokens, ε ≈ 0.7 instead of 1.0 (close to the short-run OpenRouter estimates). Cheaper tokens add usage but not spend; value growth still pulls demand out.',
    summary: { demand: 'ε 0.7 from 2027 (base 1.0)', efficiency: 'Base', supply: 'Base' },
    overrides: {
      build: { demandResponse: { tokenPriceElasticity: 0.7 } }
    }
  },

  priceResponseHigh: {
    id: 'priceResponseHigh',
    name: 'High Price Response (ε 1.3)',
    description: 'From 2027 token demand responds strongly to cheaper (value-adjusted) tokens, ε ≈ 1.3: each wave of cheaper tokens unlocks disproportionately more agent and automation use. The Jevons bull case.',
    summary: { demand: 'ε 1.3 from 2027 (base 1.0)', efficiency: 'Base', supply: 'Base' },
    overrides: {
      build: { demandResponse: { tokenPriceElasticity: 1.3 } }
    }
  },

  valuePlateau: {
    id: 'valuePlateau',
    name: 'Capability Plateau',
    description: 'Value per token stops rising after 2027 (models stop getting more useful per token: task horizons stall, frontier pricing fades). Demand then grows only as tokens get cheaper. The bear case that matters most.',
    summary: { demand: 'Value per token flat from 2028', efficiency: 'Base', supply: 'Base' },
    overrides: {
      build: { demandResponse: { valueGrowthSchedule: [{ until: 2027, growth: 'implied' }, { until: 2045, growth: 0 }] } }
    }
  },

  valueBoom: {
    id: 'valueBoom',
    name: 'Capability Compounds',
    description: 'Value per token keeps compounding fast after 2030 (+60%/yr 2031-35, +45% 2036-40, +30% 2041-45) as agents take on longer, higher-value work. The bull case.',
    summary: { demand: 'Value per token +60/45/30%/yr after 2030', efficiency: 'Base', supply: 'Base' },
    overrides: {
      build: { demandResponse: { valueGrowthSchedule: [{ until: 2030, growth: 'implied' }, { until: 2035, growth: 0.60 }, { until: 2040, growth: 0.45 }, { until: 2045, growth: 0.30 }] } }
    }
  },

  priceWar: {
    id: 'priceWar',
    name: 'Token Price War',
    description: 'Open-weight and rival labs cut prices: price per unit of compute falls 35%/yr in 2027-28 and 25% in 2029 (base −10%). Demand responds at the base ε ≈ 1.0, so usage rises but spend per GW falls.',
    summary: { demand: 'Responds to lower prices (ε 1.0)', efficiency: 'Base', supply: 'Base; price −35%/yr 2027-28' },
    overrides: {
      financing: { paths: { priceChange: { 2027: -0.35, 2028: -0.35, 2029: -0.25 } } }
    }
  }
};

// ============================================
// EXPORTED HELPERS (used across the app)
// ============================================

/**
 * Get the block index for a given month.
 */
export function getBlockForMonth(month) {
  const index = ASSUMPTION_SEGMENTS.findIndex(
    segment => month >= segment.startMonth && month <= segment.endMonth
  );
  return index === -1 ? ASSUMPTION_SEGMENTS.length - 1 : index;
}

/**
 * Get the block key for a given month.
 */
export function getBlockKeyForMonth(month) {
  const segment = ASSUMPTION_SEGMENTS[getBlockForMonth(month)];
  return segment?.key || ASSUMPTION_SEGMENTS[ASSUMPTION_SEGMENTS.length - 1].key;
}

/**
 * Blend weights across block edges: [{ key, w }] summing to 1.
 *
 * Multi-year blocks (years 6-10, 11-15, 16-20) hold one value for five years,
 * so their edges would step demand growth, efficiency and edge-offload shares
 * overnight, and builders planning two years ahead would react to the cliff.
 * Values ramp linearly across each edge into a multi-year block, over ±halfW
 * months (12, or half the shorter neighbor). The ramp is symmetric, so each
 * block's average and the cumulative growth are unchanged. Annual blocks
 * (years 1-5) keep their exact values.
 */
export function getBlockWeightsForMonth(month) {
  const segs = ASSUMPTION_SEGMENTS;
  const i = getBlockForMonth(month);
  const len = (s) => s.endMonth - s.startMonth + 1;
  const halfW = (a, b) => Math.min(12, len(a) / 2, len(b) / 2);
  const seg = segs[i];
  if (i > 0 && len(seg) > 12) {
    const prev = segs[i - 1];
    const W = halfW(prev, seg);
    const d = month - seg.startMonth;
    if (d < W) {
      const w = (d + W) / (2 * W);
      return [{ key: prev.key, w: 1 - w }, { key: seg.key, w }];
    }
  }
  const next = segs[i + 1];
  if (next && len(next) > 12) {
    const W = halfW(seg, next);
    const d = next.startMonth - month;
    if (d <= W) {
      const w = (W - d) / (2 * W);
      return [{ key: seg.key, w: 1 - w }, { key: next.key, w }];
    }
  }
  return [{ key: seg.key, w: 1 }];
}

/** Weighted value across block edges: pick(blockKey) → number */
export function blendBlockValue(month, pick) {
  return getBlockWeightsForMonth(month).reduce((s, { key, w }) => s + w * pick(key), 0);
}

// Yield models
export function calculateStackedYield(yieldInitial, yieldTarget, halflifeMonths, monthsFromStart) {
  return yieldTarget - (yieldTarget - yieldInitial) * Math.pow(2, -monthsFromStart / halflifeMonths);
}
export function calculateSimpleYield(yieldLoss) { return 1 - yieldLoss; }
