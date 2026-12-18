import React, { useMemo, useState, useRef, useCallback, useEffect } from 'react';
import { ASSUMPTION_SEGMENTS, GLOBAL_PARAMS, TRANSLATION_INTENSITIES, MACRO_ASSUMPTIONS } from '../data/assumptions.js';
import NumInput from './NumInput.jsx';
import { buildMacro } from '../engine/macro.js';
import { ASSUMPTION_UPDATE_LOG } from '../data/nodes.js';
import { formatNumber } from '../engine/calculations.js';

/* ── Brain equivalency constants ── */
const BRAIN = GLOBAL_PARAMS.brainEquivalency;
const KW_PER_GPU = (TRANSLATION_INTENSITIES?.serverToInfra?.kwPerGpu?.value ?? 1.0);
const PUE = (TRANSLATION_INTENSITIES?.serverToInfra?.pue?.value ?? 1.3);
const WATTS_PER_GPU = KW_PER_GPU * PUE * 1000;
const WORLD_POPULATION = 8.2e9;

/* ── US energy baseline constants ── */
const US_AVG_ELECTRICITY_GW = 479;  // ~4,200 TWh/yr ÷ 8760h = 479 GW avg load (EIA 2024)
const US_ELECTRICITY_CAGR = 0.01;   // ~1%/yr baseline (non-AI) growth

/* ── Block durations in years ── */
const BLOCK_YEARS = [1, 1, 1, 1, 1, 5, 5, 5];

/* ── Table definitions: id → { category, columns[] } ── */
const TABLE_DEFS = {
  'inf-demand': {
    category: 'demand',
    columns: [
      { path: ['inferenceGrowth', 'consumer'], label: 'Consumer', suffix: '%/yr' },
      { path: ['inferenceGrowth', 'enterprise'], label: 'Enterprise', suffix: '%/yr' },
      { path: ['inferenceGrowth', 'agentic'], label: 'Agentic', suffix: '%/yr', help: 'High uncertainty' }
    ]
  },
  ...Object.fromEntries(['cachedInput', 'generated'].map(key => [key, {
    category: 'demand',
    columns: ['consumer', 'enterprise', 'agentic'].map(segment => ({
      path: [key, segment], label: segment[0].toUpperCase() + segment.slice(1), suffix: '%', isShare: true
    }))
  }])),
  'train-demand': {
    category: 'demand',
    columns: [
      { path: ['trainingGrowth', 'frontier'], label: 'Frontier Runs', suffix: '%/yr' },
      { path: ['trainingGrowth', 'midtier'], label: 'Mid-tier Runs', suffix: '%/yr' }
    ]
  },
  'edge-offload': {
    category: 'demand',
    columns: [
      { path: ['edgeOffload', 'consumer'], label: 'Consumer', suffix: '%', isShare: true, help: 'Phones, PCs, Macs' },
      { path: ['edgeOffload', 'enterprise'], label: 'Enterprise', suffix: '%', isShare: true, help: 'Edge inference servers' },
      { path: ['edgeOffload', 'agentic'], label: 'Agentic', suffix: '%', isShare: true, help: 'Self-hosted agent runners' }
    ]
  },
  'model-eff': {
    category: 'efficiency',
    columns: [
      { path: ['modelEfficiency', 'm_inference'], label: 'Inference', suffix: '%/yr' },
      { path: ['modelEfficiency', 'm_training'], label: 'Training', suffix: '%/yr' }
    ]
  },
  'sys-eff': {
    category: 'efficiency',
    columns: [
      { path: ['systemsEfficiency', 's_inference'], label: 'Inference', suffix: '%/yr', help: 'Batching, kernels, schedulers' },
      { path: ['systemsEfficiency', 's_training'], label: 'Training', suffix: '%/yr', help: 'Distributed training optimizations' }
    ]
  },
  'hw-eff': {
    category: 'efficiency',
    columns: [
      { path: ['hardwareEfficiency', 'h'], label: 'Inference compute', suffix: '%/yr' },
      { path: ['hardwareEfficiency', 'h_memory'], label: 'Inference memory', suffix: '%/yr' },
      { path: ['hardwareEfficiency', 'training'], label: 'Training compute', suffix: '%/yr' },
      { path: ['hardwareEfficiency', 'trainingMemory'], label: 'Training memory', suffix: '%/yr' },
      { path: ['hardwareEfficiency', 'kw_growth'], label: 'kW per Accelerator', suffix: '%/yr', help: 'IT power per new accelerator' }
    ]
  },
  'supply-exp': {
    category: 'supply',
    columns: [
      { path: ['expansionRates', 'packaging'], label: 'Packaging', suffix: '%/yr' },
      { path: ['expansionRates', 'foundry'], label: 'Foundry', suffix: '%/yr' },
      { path: ['expansionRates', 'memory'], label: 'Memory', suffix: '%/yr' },
      { path: ['expansionRates', 'datacenter'], label: 'Datacenter', suffix: '%/yr' },
      { path: ['expansionRates', 'power'], label: 'Power', suffix: '%/yr' }
    ]
  }
};

const EFFICIENCY_TABLE_IDS = ['model-eff', 'sys-eff', 'hw-eff'];

/* Metrics table columns (read-only derived values) */
const METRICS_COLUMNS = [
  { valueKey: 'inferenceGain', label: 'Inference eff. (x/yr)', format: v => v.toFixed(2) + 'x' },
  { valueKey: 'inferenceCostReduction', label: 'Inf. time saved', format: v => v.toFixed(0) + '%' },
  { valueKey: 'trainingGain', label: 'Training eff. (x/yr)', format: v => v.toFixed(2) + 'x' },
  { valueKey: 'trainingCostReduction', label: 'Train. time saved', format: v => v.toFixed(0) + '%' },
  { valueKey: 'totalGain', label: 'Total eff. (x/yr)', format: v => v.toFixed(2) + 'x' },
  { valueKey: 'totalOom', label: 'Total OOM/yr', format: v => v.toFixed(2) }
];

/* Brain equivalency table columns */
const BRAIN_COLUMNS = [
  { valueKey: 'cumulativeGain', label: 'Cumulative Eff. (x)', format: v => v < 1000 ? v.toFixed(1) + 'x' : (v / 1000).toFixed(1) + 'Kx' },
  { valueKey: 'wattsPerBrainEquiv', label: 'W per Brain-Equiv', format: v => v >= 1000 ? (v / 1000).toFixed(1) + ' kW' : v >= 10 ? v.toFixed(0) + ' W' : v >= 1 ? v.toFixed(1) + ' W' : v >= 0.01 ? v.toFixed(2) + ' W' : (v * 1000).toFixed(1) + ' mW' },
  { valueKey: 'brainEfficiencyPct', label: '% of Brain Eff.', format: v => v < 1 ? v.toFixed(2) + '%' : v < 100 ? v.toFixed(1) + '%' : v.toFixed(0) + '%', help: `Human brain = ${GLOBAL_PARAMS.brainEquivalency.humanBrainWatts}W` },
  { valueKey: 'hardwareLimitShare', label: 'Hardware limit used', format: v => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%', help: `New chips, ops per joule; ceiling ${GLOBAL_PARAMS.efficiencyLimits.hardwarePerWatt}x` },
  { valueKey: 'softwareLimitShare', label: 'Software limit used', format: v => (v * 100).toFixed(v < 0.1 ? 1 : 0) + '%', help: `Compute per token; ceiling ${GLOBAL_PARAMS.efficiencyLimits.software.toLocaleString('en-US')}x` }
];

function AssumptionsTab({ assumptions, onBuildChange, gapOverride, onAssumptionChange, onRunSimulation, isSimulating, results }) {
  const timeBlocks = ASSUMPTION_SEGMENTS;
  const numRows = timeBlocks.length;
  const dr = assumptions.build.demandResponse;
  const gap = gapOverride == null ? dr.openingGap : gapOverride - 1;
  const yearEnd = results?.annual?.[0];
  const changeResponse = (key, value) => onBuildChange(['demandResponse', key], value);

  /*
   * 2D selection model:
   * sel = { t: tableId, r0, c0, r1, c1 }
   * r0/c0 = anchor cell, r1/c1 = focus (cursor) cell
   * Selected rectangle = min/max of anchor & focus
   */
  const [sel, setSel] = useState(null);
  const selRef = useRef(sel);
  selRef.current = sel;

  /* Internal clipboard (raw decimal value, e.g. 0.35 for 35%) */
  const clipboardRef = useRef(null);

  /* Mouse drag state */
  const draggingRef = useRef(false);

  useEffect(() => {
    const handleMouseUp = () => { draggingRef.current = false; };
    document.addEventListener('mouseup', handleMouseUp);
    return () => document.removeEventListener('mouseup', handleMouseUp);
  }, []);

  /* ── Value read/write helpers ── */

  const getRawValue = useCallback((tableId, colIndex, rowIndex) => {
    const def = TABLE_DEFS[tableId];
    if (!def) return null;
    const col = def.columns[colIndex];
    if (!col) return null;
    const blockKey = timeBlocks[rowIndex]?.key;
    if (!blockKey) return null;
    let value = assumptions?.[def.category]?.[blockKey];
    for (const key of col.path) {
      value = value?.[key];
    }
    return typeof value === 'object' ? value?.value : value;
  }, [assumptions, timeBlocks]);

  const setRawValue = useCallback((tableId, colIndex, rowIndex, rawValue) => {
    const def = TABLE_DEFS[tableId];
    if (!def) return;
    const col = def.columns[colIndex];
    if (!col) return;
    const blockKey = timeBlocks[rowIndex]?.key;
    if (!blockKey) return;
    onAssumptionChange(def.category, blockKey, col.path,
      col.isShare && rawValue != null ? Math.min(1, Math.max(0, rawValue)) : rawValue);
  }, [timeBlocks, onAssumptionChange]);

  /* ── DOM helpers ── */

  const getInput = useCallback((t, r, c) =>
    document.querySelector(`input[data-t="${t}"][data-r="${r}"][data-c="${c}"]`),
  []);

  const focusCell = useCallback((t, r, c) => {
    const el = getInput(t, r, c);
    if (el) { el.focus(); el.select(); }
    return !!el;
  }, [getInput]);

  /* ── Selection rectangle ── */

  const selectionRect = useMemo(() => {
    if (!sel) return null;
    return {
      t: sel.t,
      minR: Math.min(sel.r0, sel.r1),
      maxR: Math.max(sel.r0, sel.r1),
      minC: Math.min(sel.c0, sel.c1),
      maxC: Math.max(sel.c0, sel.c1),
    };
  }, [sel]);

  const isCellInSelection = (tableId, row, col) => {
    if (!selectionRect || selectionRect.t !== tableId) return false;
    return row >= selectionRect.minR && row <= selectionRect.maxR
      && col >= selectionRect.minC && col <= selectionRect.maxC;
  };

  const isCellFocused = (tableId, row, col) => {
    if (!sel || sel.t !== tableId) return false;
    return row === sel.r1 && col === sel.c1;
  };

  /* ── Keyboard handler (Excel-style) ── */

  const handleKeyDown = useCallback((e) => {
    const input = e.target;
    if (input.tagName !== 'INPUT') return;
    const t = input.dataset.t;
    const r = parseInt(input.dataset.r, 10);
    const c = parseInt(input.dataset.c, 10);
    if (!t || isNaN(r) || isNaN(c)) return;

    const def = TABLE_DEFS[t];
    if (!def) return;
    const numCols = def.columns.length;
    const s = selRef.current;

    /* Arrow keys: navigate between cells */
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      e.preventDefault();
      let nr = r, nc = c;
      if (e.key === 'ArrowUp') nr = Math.max(0, r - 1);
      if (e.key === 'ArrowDown') nr = Math.min(numRows - 1, r + 1);
      if (e.key === 'ArrowLeft') nc = Math.max(0, c - 1);
      if (e.key === 'ArrowRight') nc = Math.min(numCols - 1, c + 1);

      if (focusCell(t, nr, nc)) {
        if (e.shiftKey) {
          setSel(prev => prev && prev.t === t
            ? { ...prev, r1: nr, c1: nc }
            : { t, r0: r, c0: c, r1: nr, c1: nc });
        } else {
          setSel({ t, r0: nr, c0: nc, r1: nr, c1: nc });
        }
      }
      return;
    }

    /* Enter: move down */
    if (e.key === 'Enter') {
      e.preventDefault();
      const nr = Math.min(numRows - 1, r + 1);
      if (focusCell(t, nr, c)) {
        setSel({ t, r0: nr, c0: c, r1: nr, c1: c });
      }
      return;
    }

    /* Tab: move right (shift+tab = left), wrap at row edges */
    if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      let nc = c + (e.shiftKey ? -1 : 1);
      let nr = r;
      if (nc >= numCols) { nc = 0; nr = r + 1; }
      if (nc < 0) { nc = numCols - 1; nr = r - 1; }
      if (nr >= 0 && nr < numRows && nc >= 0 && nc < numCols) {
        if (focusCell(t, nr, nc)) {
          setSel({ t, r0: nr, c0: nc, r1: nr, c1: nc });
        }
      }
      return;
    }

    /* Escape: clear selection */
    if (e.key === 'Escape') {
      setSel(null);
      input.blur();
      return;
    }

    const isMod = e.ctrlKey || e.metaKey;

    /* Ctrl+C: copy active cell value */
    if (isMod && e.key === 'c') {
      const raw = getRawValue(t, c, r);
      clipboardRef.current = raw;
      /* Don't preventDefault — let browser copy text to system clipboard too */
      return;
    }

    /* Ctrl+V: paste into selected cells (or just the active cell) */
    if (isMod && e.key === 'v') {
      e.preventDefault();
      const raw = clipboardRef.current;
      if (raw === null || raw === undefined) return;
      if (s && s.t === t) {
        const rect = {
          minR: Math.min(s.r0, s.r1), maxR: Math.max(s.r0, s.r1),
          minC: Math.min(s.c0, s.c1), maxC: Math.max(s.c0, s.c1),
        };
        for (let ri = rect.minR; ri <= rect.maxR; ri++) {
          for (let ci = rect.minC; ci <= rect.maxC; ci++) {
            setRawValue(t, ci, ri, raw);
          }
        }
      } else {
        setRawValue(t, c, r, raw);
      }
      return;
    }

    /* Ctrl+D: fill down (top row value → all rows below in selection) */
    if (isMod && e.key.toLowerCase() === 'd') {
      e.preventDefault();
      if (!s || s.t !== t) return;
      const rect = {
        minR: Math.min(s.r0, s.r1), maxR: Math.max(s.r0, s.r1),
        minC: Math.min(s.c0, s.c1), maxC: Math.max(s.c0, s.c1),
      };
      if (rect.minR === rect.maxR) return;
      for (let ci = rect.minC; ci <= rect.maxC; ci++) {
        const srcVal = getRawValue(t, ci, rect.minR);
        if (srcVal === null || srcVal === undefined) continue;
        for (let ri = rect.minR + 1; ri <= rect.maxR; ri++) {
          setRawValue(t, ci, ri, srcVal);
        }
      }
      return;
    }

    /* Ctrl+R: fill right (leftmost col value → all cols right in selection) */
    if (isMod && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      if (!s || s.t !== t) return;
      const rect = {
        minR: Math.min(s.r0, s.r1), maxR: Math.max(s.r0, s.r1),
        minC: Math.min(s.c0, s.c1), maxC: Math.max(s.c0, s.c1),
      };
      if (rect.minC === rect.maxC) return;
      for (let ri = rect.minR; ri <= rect.maxR; ri++) {
        const srcVal = getRawValue(t, rect.minC, ri);
        if (srcVal === null || srcVal === undefined) continue;
        for (let ci = rect.minC + 1; ci <= rect.maxC; ci++) {
          setRawValue(t, ci, ri, srcVal);
        }
      }
      return;
    }
  }, [numRows, getRawValue, setRawValue, focusCell]);

  /* ── Mouse handlers for cell selection + drag ── */

  const handleCellMouseDown = useCallback((e, t, r, c) => {
    /* Prevent text-selection on the page during drag, but let direct input clicks through */
    if (e.target.tagName !== 'INPUT') {
      e.preventDefault();
    }
    draggingRef.current = true;

    if (e.shiftKey) {
      const s = selRef.current;
      if (s && s.t === t) {
        setSel({ ...s, r1: r, c1: c });
      } else {
        setSel({ t, r0: r, c0: c, r1: r, c1: c });
      }
    } else {
      setSel({ t, r0: r, c0: c, r1: r, c1: c });
    }
    focusCell(t, r, c);
  }, [focusCell]);

  const handleCellMouseEnter = useCallback((t, r, c) => {
    if (!draggingRef.current) return;
    const s = selRef.current;
    if (s && s.t === t) {
      setSel({ ...s, r1: r, c1: c });
    }
  }, []);

  /* ── Efficiency summary (for Implied Token Efficiency metrics table) ── */

  const efficiencySummary = useMemo(() => {
    const calcStats = (blockKey) => {
      const block = assumptions?.efficiency?.[blockKey];
      const mInference = block?.modelEfficiency?.m_inference?.value ?? 0;
      const mTraining = block?.modelEfficiency?.m_training?.value ?? 0;
      const sInference = block?.systemsEfficiency?.s_inference?.value ?? 0;
      const sTraining = block?.systemsEfficiency?.s_training?.value ?? 0;
      const h = block?.hardwareEfficiency?.h?.value ?? 0;
      const hMem = block?.hardwareEfficiency?.h_memory?.value ?? 0;

      // Inference is memory-bandwidth-bound: H_memory contributes alongside H
      const inferenceFactor = (1 - mInference) / ((1 + sInference) * (1 + h) * (1 + hMem));
      const training = block?.hardwareEfficiency?.training?.value ?? 0;
      const trainingMemory = block?.hardwareEfficiency?.trainingMemory?.value ?? 0;
      const trainingFactor = (1 - mTraining) / ((1 + sTraining) * (1 + training) * (1 + trainingMemory));

      const inferenceGain = 1 / inferenceFactor;
      const trainingGain = 1 / trainingFactor;

      const totalGain = Math.sqrt(inferenceGain * trainingGain);

      return {
        inferenceGain,
        trainingGain,
        totalGain,
        inferenceOom: Math.log10(inferenceGain),
        trainingOom: Math.log10(trainingGain),
        totalOom: Math.log10(totalGain),
        inferenceCostReduction: (1 - 1 / inferenceGain) * 100,
        trainingCostReduction: (1 - 1 / trainingGain) * 100
      };
    };

    return timeBlocks.reduce((acc, block) => {
      acc[block.key] = calcStats(block.key);
      return acc;
    }, {});
  }, [assumptions, timeBlocks]);

  /* ── Brain power equivalency (cumulative efficiency → watts per brain equiv) ── */

  const brainEquivalency = useMemo(() => {
    // Fleet-average facility watts per brain-equivalent at each block's end,
    // from the engine (fleet hardware tokens/kWh incl. vintage mix and kW per
    // accelerator, times software gains; both flatten toward their ceilings)
    const series = results?.fleet?.wattsPerBrainEquiv || [];
    const startingWatts = BRAIN.startingWattsPerBrainEquiv;
    const perBlock = {};
    let firstKneeIdx = -1;
    let cum = 0;
    timeBlocks.forEach((block, idx) => {
      cum += (BLOCK_YEARS[idx] || 1) * 12;
      const w = series.length ? series[Math.min(cum - 1, series.length - 1)] : startingWatts;
      const wattsPerBrainEquiv = w;
      const at = (key) => results?.fleet?.[key]?.[Math.min(cum - 1, series.length - 1)] ?? 0;
      const hardwareLimitShare = at('hardwareLimitShare');
      const softwareLimitShare = at('softwareLimitShare');
      // "At the limit" once either gain has used half its ceiling
      const atAsymptote = Math.max(hardwareLimitShare, softwareLimitShare) >= 0.5;
      if (atAsymptote && firstKneeIdx < 0) firstKneeIdx = idx;
      perBlock[block.key] = {
        cumulativeGain: startingWatts / wattsPerBrainEquiv,
        wattsPerBrainEquiv,
        brainEfficiencyPct: (BRAIN.humanBrainWatts / wattsPerBrainEquiv) * 100,
        hardwareLimitShare, softwareLimitShare,
        atAsymptote
      };
    });
    return { perBlock, firstAsymptoteIdx: firstKneeIdx };
  }, [results, timeBlocks]);

  /* ── Implied human-equivalent AIs per time block (from simulation results) ── */

  const impliedAIs = useMemo(() => {
    if (!results?.months?.length) return null;

    // End month for each block (cumulative)
    const blockEndMonths = [];
    let cum = 0;
    BLOCK_YEARS.forEach(y => { cum += y * 12; blockEndMonths.push(cum); });

    return timeBlocks.map((block, idx) => {
      const endMonth = Math.min(blockEndMonths[idx] - 1, results.months.length - 1);
      const monthIdx = endMonth;

      const dcInstalled = results.nodes?.gpu_datacenter?.installedBase?.[monthIdx] || 0;
      const infInstalled = results.nodes?.gpu_inference?.installedBase?.[monthIdx] || 0;
      const totalInstalled = dcInstalled + infInstalled;
      // Facility power: vintage-tracked IT GW from the engine × PUE
      const itGW = results.fleet?.installedGW?.[monthIdx];
      const totalPowerWatts = itGW != null ? itGW * 1e9 * PUE : totalInstalled * WATTS_PER_GPU;

      const wattsPerBrainEquiv = brainEquivalency.perBlock[block.key]?.wattsPerBrainEquiv ?? BRAIN.startingWattsPerBrainEquiv;
      const atEfficiencyLimit = brainEquivalency.perBlock[block.key]?.atAsymptote || false;
      const brainEquivs = totalPowerWatts / wattsPerBrainEquiv;
      const aisPerHuman = brainEquivs / WORLD_POPULATION;

      return {
        key: block.key,
        totalInstalledGPUs: totalInstalled,
        totalPowerGW: totalPowerWatts / 1e9,
        wattsPerBrainEquiv,
        atEfficiencyLimit,
        brainEquivs,
        aisPerHuman
      };
    });
  }, [results, brainEquivalency, timeBlocks]);

  /* ── AI power as % of total US electricity ── */

  const aiPowerShare = useMemo(() => {
    if (!impliedAIs || !results?.months?.length) return null;

    // End month for each block (cumulative)
    const blockEndMonths = [];
    let cum = 0;
    BLOCK_YEARS.forEach(y => { cum += y * 12; blockEndMonths.push(cum); });

    let cumYears = 0;
    return impliedAIs.map((row, idx) => {
      const blockYears = BLOCK_YEARS[idx] || 1;
      cumYears += blockYears;

      const endMonth = Math.min(blockEndMonths[idx] - 1, results.months.length - 1);

      // Unconstrained demand: requiredBase is the GPU fleet size the demand model wants
      const dcRequired = results.nodes?.gpu_datacenter?.requiredBase?.[endMonth] || 0;
      const infRequired = results.nodes?.gpu_inference?.requiredBase?.[endMonth] || 0;
      // Average draw (not nameplate): datacenter facility power at the year's
      // utilization, plus edge AI power. Compared with average grid load.
      const dcPow = results.fleet?.dcPowerGW?.[endMonth];
      const itGW = results.fleet?.installedGW?.[endMonth];
      const drawFactor = dcPow != null && itGW ? dcPow / (itGW * PUE) : 1;
      const reqItGW = results.fleet?.requiredGW?.[endMonth];
      const demandGW = reqItGW != null ? reqItGW * PUE * drawFactor : (dcRequired + infRequired) * WATTS_PER_GPU / 1e9;

      const constrainedGW = dcPow != null ? dcPow : row.totalPowerGW;
      const edgeGW = results.fleet?.edgePowerGW?.[endMonth] || 0;
      const aiTotalGW = constrainedGW + edgeGW;

      const usBaseGW = US_AVG_ELECTRICITY_GW * Math.pow(1 + US_ELECTRICITY_CAGR, cumYears);
      const usTotalGW = usBaseGW + aiTotalGW;
      const aiPct = (aiTotalGW / usTotalGW) * 100;

      return {
        key: row.key,
        demandGW,
        constrainedGW,
        edgeGW,
        usBaseGW,
        usTotalGW,
        aiPct
      };
    });
  }, [impliedAIs, results]);

  // AI and GDP: macro sanity check (output only; MACRO_ASSUMPTIONS), shown at
  // each block's end year with growth averaged over the block
  const aiMacro = useMemo(() => {
    const annual = results?.annual;
    const macro = buildMacro(annual, MACRO_ASSUMPTIONS);
    if (!macro) return null;
    const byYear = new Map(macro.rows.map((r) => [r.year, r]));
    const startYear = annual[0].year - 1;
    let cumYears = 0;
    const rows = timeBlocks.map((block, idx) => {
      const n = BLOCK_YEARS[idx] || 1;
      const from = startYear + cumYears;
      cumYears += n;
      const end = byYear.get(startYear + cumYears);
      if (!end) return null;
      const span = macro.rows.filter((r) => r.year > from && r.year <= from + n);
      const prevGdp = from === MACRO_ASSUMPTIONS.baseYear ? MACRO_ASSUMPTIONS.gdpBaseYearT : byYear.get(from)?.gdpT;
      return {
        key: block.key,
        trendGdpT: end.trendGdpT,
        gdpT: end.gdpT,
        gdpGrowth: prevGdp ? Math.pow(end.gdpT / prevGdp, 1 / n) - 1 : end.gdpGrowth,
        aiContribution: span.reduce((s, r) => s + r.aiContribution, 0) / Math.max(1, span.length),
        aiRevenueShareOfGdp: end.aiRevenueShareOfGdp,
        aiCapexShareOfGdp: end.aiCapexShareOfGdp,
        aiRevenueShareOfWageBill: end.aiRevenueShareOfWageBill
      };
    });
    return { rows, crossover: macro.wageBillCrossoverYear };
  }, [results, timeBlocks]);

  /* ── Check if a row is past the efficiency knee (diminishing returns) ── */

  const isRowPastAsymptote = useCallback((rowIdx) => {
    // With the soft cap, cells are never fully disabled — gains continue,
    // just slower. Return false so all rows stay editable.
    return false;
  }, []);

  /* ── Render: table header row ── */

  const renderHeaderRow = (columns, label = 'Year') => (
    <tr>
      <th className="assumptions-header-cell assumptions-header-label">{label}</th>
      {columns.map(col => (
        <th key={col.label} className="assumptions-header-cell">
          <div className="assumptions-col-title">{col.label}</div>
          {col.help && <div className="assumptions-col-years">{col.help}</div>}
        </th>
      ))}
    </tr>
  );

  /* ── Render: editable table by ID (with asymptote support) ── */

  const renderEditableTable = (tableId) => {
    const def = TABLE_DEFS[tableId];
    if (!def) return null;
    const { category, columns } = def;
    const isEfficiencyTable = EFFICIENCY_TABLE_IDS.includes(tableId);

    return (
      <div className="assumptions-table-wrap">
        <table className="assumptions-table">
          <thead>{renderHeaderRow(columns)}</thead>
          <tbody>
            {timeBlocks.map((block, rowIdx) => {
              const disabled = isEfficiencyTable && isRowPastAsymptote(rowIdx);

              return (
                <tr key={block.key} className={disabled ? 'asymptote-disabled' : ''}>
                  <td className="assumptions-label-cell assumptions-year-cell">
                    <div className="assumptions-row-title">{block.label}</div>
                    <div className="assumptions-row-help">{block.years}</div>
                  </td>
                  {columns.map((col, colIdx) => {
                    const selected = !disabled && isCellInSelection(tableId, rowIdx, colIdx);
                    const focused = !disabled && isCellFocused(tableId, rowIdx, colIdx);

                    let value = assumptions?.[category]?.[block.key];
                    for (const key of col.path) value = value?.[key];
                    const numValue = typeof value === 'object' ? value?.value : value;
                    const confidence = typeof value === 'object' ? value?.confidence : null;
                    const source = typeof value === 'object' ? value?.source : '';

                    const cellClasses = [
                      'assumptions-input-cell',
                      selected && 'is-selected',
                      focused && 'is-focused',
                      disabled && 'is-disabled',
                    ].filter(Boolean).join(' ');

                    return (
                      <td
                        key={col.label}
                        className={cellClasses}
                        onMouseDown={disabled ? undefined : (e) => handleCellMouseDown(e, tableId, rowIdx, colIdx)}
                        onMouseEnter={disabled ? undefined : () => handleCellMouseEnter(tableId, rowIdx, colIdx)}
                        title={disabled ? 'Efficiency asymptote reached — no further gains possible' : undefined}
                      >
                        <div className="input-row">
                          {disabled ? (
                            <span className="assumptions-metric" style={{ opacity: 0.35, fontSize: '0.8125rem' }}>
                              {numValue !== null && numValue !== undefined && !Number.isNaN(numValue)
                                ? +(numValue * 100).toFixed(2)
                                : '—'}
                            </span>
                          ) : (
                            <input
                              type="number"
                              step="0.01"
                              data-t={tableId}
                              data-r={rowIdx}
                              data-c={colIdx}
                              value={
                                numValue === null || numValue === undefined || Number.isNaN(numValue)
                                  ? ''
                                  : +(numValue * 100).toFixed(2)
                              }
                              onFocus={(e) => e.target.select()}
                              onKeyDown={handleKeyDown}
                              onChange={(e) => {
                                if (e.target.value === '') {
                                  onAssumptionChange(category, block.key, col.path, null);
                                  return;
                                }
                                const newValue = parseFloat(e.target.value) / 100;
                                if (!Number.isNaN(newValue)) {
                                  setRawValue(tableId, colIdx, rowIdx, newValue);
                                }
                              }}
                              style={{ width: '56px' }}
                            />
                          )}
                          <span className="input-suffix" style={disabled ? { opacity: 0.35 } : undefined}>
                            {col.suffix}
                          </span>
                          {!disabled && confidence && (
                            <span
                              className={`confidence-${confidence}`}
                              title={`Confidence: ${confidence}${source ? ` • ${source}` : ''}`}
                            >
                              {confidence === 'high' ? '●' : confidence === 'medium' ? '◐' : '○'}
                            </span>
                          )}
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  };

  /* ── Render: read-only metrics table ── */

  const renderMetricsTable = () => (
    <div className="assumptions-table-wrap">
      <table className="assumptions-table assumptions-table--metrics">
        <thead>{renderHeaderRow(METRICS_COLUMNS)}</thead>
        <tbody>
          {timeBlocks.map(block => (
            <tr key={block.key}>
              <td className="assumptions-label-cell assumptions-year-cell">
                <div className="assumptions-row-title">{block.label}</div>
                <div className="assumptions-row-help">{block.years}</div>
              </td>
              {METRICS_COLUMNS.map(col => (
                <td key={col.label} className="assumptions-input-cell">
                  <span className="assumptions-metric">
                    {col.format(efficiencySummary[block.key][col.valueKey])}
                  </span>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  /* ── Render: brain power equivalency table ── */

  const renderBrainEquivalencyTable = () => (
    <div className="assumptions-table-wrap">
      <table className="assumptions-table assumptions-table--metrics">
        <thead>{renderHeaderRow(BRAIN_COLUMNS)}</thead>
        <tbody>
          {timeBlocks.map(block => {
            const data = brainEquivalency.perBlock[block.key];
            return (
              <tr key={block.key}>
                <td className="assumptions-label-cell assumptions-year-cell">
                  <div className="assumptions-row-title">{block.label}</div>
                  <div className="assumptions-row-help">{block.years}</div>
                </td>
                {BRAIN_COLUMNS.map(col => (
                  <td key={col.label} className="assumptions-input-cell">
                    <span className={`assumptions-metric${/LimitShare$/.test(col.valueKey) && data[col.valueKey] >= 0.5 ? ' asymptote-label' : ''}`}>
                      {col.format(data[col.valueKey])}
                    </span>
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );

  /* ── Main render ── */

  return (
    <div>
      <div className="tab-header">
        <div>
          <h1 className="tab-title">Assumptions</h1>
          <p className="tab-description">
            Adjust demand growth, token efficiency, and supply expansion assumptions in one view.
            Years 1-5 are editable individually, with rolling 5-year blocks beyond that. Values ramp
            across the edge into each 5-year block (±6-12 months) instead of stepping overnight; block
            averages are unchanged.
          </p>
        </div>
        <button
          className="btn btn-primary"
          onClick={onRunSimulation}
          disabled={isSimulating}
        >
          {isSimulating ? 'Simulating...' : 'Run Simulation'}
        </button>
      </div>

      <div className="assumptions-grid">
        {/* ── Demand Growth ── */}
        <div className="assumption-block">
          <div className="assumption-block-header">
            <h3 className="assumption-block-title">Demand Growth</h3>
            <span className="assumption-block-badge">CAGR</span>
          </div>

          <div className="section">
            <h4 className="section-title">Opening demand gap</h4>
            <label>January {GLOBAL_PARAMS.startYear} demand above installed capacity{' '}
              {gapOverride == null
                ? <NumInput kind="pct" value={gap} onChange={v => changeResponse('openingGap', Math.max(-0.99, v))} />
                : <strong>{+(gap * 100).toFixed(2)}</strong>}%
            </label>
            <p className="section-description">
              {gapOverride != null && 'The selected scenario sets this gap. '}
              {(1 + gap).toFixed(2)}× opening capacity before additions.
              A negative value means spare capacity. Changing this scales inference and training together.
            </p>
            {yearEnd?.installedGW > 0 && <p className="section-description">
              By December {yearEnd.year} the model requires {yearEnd.requiredGWYearEnd.toFixed(1)} GW
              against {yearEnd.installedGW.toFixed(1)} GW installed.
              {' '}{(100 * Math.max(0, 1 - yearEnd.installedGW / yearEnd.requiredGWYearEnd)).toFixed(1)}% of demand goes unmet.
            </p>}
          </div>
          <div className="section">
            <h4 className="section-title">Inference Demand</h4>
            {renderEditableTable('inf-demand')}
          </div>
          <div className="section">
            <h4 className="section-title">Cached share of input tokens</h4>
            <p className="section-description">
              These estimates apply to input only. The rest is fresh input. Keep the shares flat if
              anticipated cache improvements are already in software gains.
            </p>
            {renderEditableTable('cachedInput')}
            <h4 className="section-title">Generated share of all tokens</h4>
            {renderEditableTable('generated')}
            <p className="section-description">
              Work per token relative to fresh input (1×). These are illustrative compute weights.
            </p>
            <label>Cache read <NumInput value={dr.cachedWork} step={0.01}
              onChange={v => changeResponse('cachedWork', Math.min(1, Math.max(0, v)))} />×</label>
            {'  '}
            <label>Generation <NumInput value={dr.generatedWork} step={0.1}
              onChange={v => changeResponse('generatedWork', Math.max(0.01, v))} />×</label>
          </div>

          <div className="section">
            <h4 className="section-title">Training Demand</h4>
            {renderEditableTable('train-demand')}
          </div>

          <div className="section">
            <h4 className="section-title">Edge Offload</h4>
            <p className="section-description">
              Fraction of inference tokens served at the edge (phones, PCs, Macs, self-hosted small servers) rather than
              in hyperscale datacenters. Edge tokens skip datacenter power, cooling, CoWoS and HBM, but still use
              wafers, EUV and DRAM from the same supply, and still use energy. The total edge share is capped
              at {((TRANSLATION_INTENSITIES?.edge?.maxShareOfInference?.value ?? 1) * 100).toFixed(0)}% of inference tokens.
            </p>
            {renderEditableTable('edge-offload')}
          </div>

          {/* ── Implied Human-Equivalent AIs ── */}
          {impliedAIs && (
            <div className="section">
              <h4 className="section-title">Implied Human-Equivalent AIs</h4>
              <p className="section-description">
                Based on projected installed GPU base, power draw, and efficiency improvements.
                Brain equivalents = total AI watts / watts-per-brain-equiv.
                Divided by world population (~8.2B) for AIs per human.
              </p>
              <div className="assumptions-table-wrap">
                <table className="assumptions-table assumptions-table--metrics">
                  <thead>
                    <tr>
                      <th className="assumptions-header-cell assumptions-header-label">Year</th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Installed GPUs</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Power (GW)</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">W/Brain-Equiv</div>
                        <div className="assumptions-col-years">fleet, incl. cooling</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Brain Equivalents</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">AIs per Human</div>
                        <div className="assumptions-col-years">brain-equiv / 8.2B</div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {impliedAIs.map((row, idx) => (
                      <tr key={row.key}>
                        <td className="assumptions-label-cell assumptions-year-cell">
                          <div className="assumptions-row-title">{timeBlocks[idx].label}</div>
                          <div className="assumptions-row-help">{timeBlocks[idx].years}</div>
                        </td>
                        <td className="assumptions-input-cell">
                          <span className="assumptions-metric">{formatNumber(row.totalInstalledGPUs)}</span>
                        </td>
                        <td className="assumptions-input-cell">
                          <span className="assumptions-metric">{row.totalPowerGW.toFixed(1)}</span>
                        </td>
                        <td className="assumptions-input-cell">
                          <span className="assumptions-metric">
                            {row.wattsPerBrainEquiv >= 1000
                              ? (row.wattsPerBrainEquiv / 1000).toFixed(1) + ' kW'
                              : row.wattsPerBrainEquiv < 0.01
                                ? (row.wattsPerBrainEquiv * 1000).toFixed(1) + ' mW'
                                : row.wattsPerBrainEquiv < 1
                                ? row.wattsPerBrainEquiv.toFixed(2) + ' W'
                                : row.wattsPerBrainEquiv < 10
                                  ? row.wattsPerBrainEquiv.toFixed(1) + ' W'
                                  : row.wattsPerBrainEquiv.toFixed(0) + ' W'}
                          </span>
                        </td>
                        <td className="assumptions-input-cell">
                          <span className="assumptions-metric">{formatNumber(row.brainEquivs)}</span>
                        </td>
                        <td className="assumptions-input-cell">
                          <span className="assumptions-metric" style={{
                            fontWeight: 600,
                            color: row.aisPerHuman >= 1 ? 'var(--accent-danger)' : row.aisPerHuman >= 0.1 ? 'var(--accent-warning)' : 'var(--text-primary)'
                          }}>
                            {row.aisPerHuman < 0.01
                              ? row.aisPerHuman.toExponential(2)
                              : row.aisPerHuman < 1
                                ? row.aisPerHuman.toFixed(3)
                                : row.aisPerHuman.toFixed(1)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── AI Power as % of US Electricity ── */}
          {aiPowerShare && (
            <div className="section">
              <h4 className="section-title">AI Power as % of US Electricity</h4>
              <p className="section-description">
                Average power draw, global AI. Demand = datacenter power if all required compute were
                built. Datacenter = what gets built after bottlenecks and funding, at that year&apos;s utilization,
                incl. cooling. Edge = AI inference on phones, PCs, Macs and self-hosted servers. US baseline (~{US_AVG_ELECTRICITY_GW} GW avg load)
                grows at {(US_ELECTRICITY_CAGR * 100).toFixed(0)}%/yr non-AI. AI Share uses datacenter + edge.
              </p>
              <div className="assumptions-table-wrap">
                <table className="assumptions-table assumptions-table--metrics">
                  <thead>
                    <tr>
                      <th className="assumptions-header-cell assumptions-header-label">Year</th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">DC Demand</div>
                        <div className="assumptions-col-years">GW avg (unconstrained)</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Datacenter</div>
                        <div className="assumptions-col-years">GW avg (built)</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Edge</div>
                        <div className="assumptions-col-years">GW avg</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">US Base</div>
                        <div className="assumptions-col-years">GW (non-AI)</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">US Total</div>
                        <div className="assumptions-col-years">GW</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">AI Share</div>
                        <div className="assumptions-col-years">% of total</div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {aiPowerShare.map((row, idx) => {
                      const fmtGW = (v) => v < 0.1 ? v.toFixed(2) : v < 10 ? v.toFixed(1) : formatNumber(v);
                      return (
                        <tr key={row.key}>
                          <td className="assumptions-label-cell assumptions-year-cell">
                            <div className="assumptions-row-title">{timeBlocks[idx].label}</div>
                            <div className="assumptions-row-help">{timeBlocks[idx].years}</div>
                          </td>
                          <td className="assumptions-input-cell">
                            <span className="assumptions-metric" style={{ opacity: 0.6 }}>{fmtGW(row.demandGW)}</span>
                          </td>
                          <td className="assumptions-input-cell">
                            <span className="assumptions-metric">{fmtGW(row.constrainedGW)}</span>
                          </td>
                          <td className="assumptions-input-cell">
                            <span className="assumptions-metric">{fmtGW(row.edgeGW)}</span>
                          </td>
                          <td className="assumptions-input-cell">
                            <span className="assumptions-metric">{row.usBaseGW.toFixed(0)}</span>
                          </td>
                          <td className="assumptions-input-cell">
                            <span className="assumptions-metric">{formatNumber(row.usTotalGW)}</span>
                          </td>
                          <td className="assumptions-input-cell">
                            <span className="assumptions-metric" style={{
                              fontWeight: 600,
                              color: row.aiPct >= 50 ? 'var(--accent-danger)' : row.aiPct >= 10 ? 'var(--accent-warning)' : 'var(--text-primary)'
                            }}>
                              {row.aiPct < 0.01
                                ? row.aiPct.toExponential(1) + '%'
                                : row.aiPct < 1
                                  ? row.aiPct.toFixed(2) + '%'
                                  : row.aiPct.toFixed(1) + '%'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ── AI and GDP ── */}
          {aiMacro && (
            <div className="section">
              <h4 className="section-title">AI and GDP</h4>
              <p className="section-description">
                {MACRO_ASSUMPTIONS.scope}. Real GDP without AI grows at the 1990-2025 real rate
                ({(MACRO_ASSUMPTIONS.trendGrowth * 100).toFixed(1)}%/yr); the model&apos;s nominal AI dollars are deflated at the
                1990-2025 GDP deflator (~{(((1 + MACRO_ASSUMPTIONS.nominalTrendGrowth) / (1 + MACRO_ASSUMPTIONS.trendGrowth) - 1) * 100).toFixed(1)}%/yr). AI adds measured output of
                {' '}{MACRO_ASSUMPTIONS.outputPerRevenue}× AI revenue plus {(MACRO_ASSUMPTIONS.capexAdditionality * 100).toFixed(0)}% of AI capex
                (the part that does not displace other spending). Growth and the AI contribution are annual averages over each
                block; levels are at the block&apos;s last year. The white-collar wage bill is {(MACRO_ASSUMPTIONS.whiteCollarShareOfGdp * 100).toFixed(0)}% of GDP.
                {' '}AI revenue passes it in {aiMacro.crossover || 'no year before the horizon'}.
              </p>
              <div className="assumptions-table-wrap">
                <table className="assumptions-table assumptions-table--metrics">
                  <thead>
                    <tr>
                      <th className="assumptions-header-cell assumptions-header-label">Year</th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Real GDP w/o AI</div>
                        <div className="assumptions-col-years">2025 $T (trend)</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Real GDP with AI</div>
                        <div className="assumptions-col-years">2025 $T</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">Real GDP Growth</div>
                        <div className="assumptions-col-years">%/yr</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">From AI</div>
                        <div className="assumptions-col-years">pp/yr</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">AI Revenue</div>
                        <div className="assumptions-col-years">% of GDP</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">AI Capex</div>
                        <div className="assumptions-col-years">% of GDP</div>
                      </th>
                      <th className="assumptions-header-cell">
                        <div className="assumptions-col-title">AI Revenue</div>
                        <div className="assumptions-col-years">% of white-collar pay</div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {aiMacro.rows.map((row, idx) => row && (
                      <tr key={row.key}>
                        <td className="assumptions-label-cell assumptions-year-cell">
                          <div className="assumptions-row-title">{timeBlocks[idx].label}</div>
                          <div className="assumptions-row-help">{timeBlocks[idx].years}</div>
                        </td>
                        <td className="assumptions-input-cell"><span className="assumptions-metric">{row.trendGdpT.toFixed(0)}</span></td>
                        <td className="assumptions-input-cell"><span className="assumptions-metric">{row.gdpT.toFixed(0)}</span></td>
                        <td className="assumptions-input-cell"><span className="assumptions-metric">{(row.gdpGrowth * 100).toFixed(1)}%</span></td>
                        <td className="assumptions-input-cell"><span className="assumptions-metric">{(row.aiContribution * 100).toFixed(1)}</span></td>
                        <td className="assumptions-input-cell"><span className="assumptions-metric">{(row.aiRevenueShareOfGdp * 100).toFixed(1)}%</span></td>
                        <td className="assumptions-input-cell"><span className="assumptions-metric">{(row.aiCapexShareOfGdp * 100).toFixed(1)}%</span></td>
                        <td className="assumptions-input-cell">
                          <span className="assumptions-metric" style={{
                            fontWeight: 600,
                            color: row.aiRevenueShareOfWageBill >= 1 ? 'var(--accent-danger)' : row.aiRevenueShareOfWageBill >= 0.5 ? 'var(--accent-warning)' : 'var(--text-primary)'
                          }}>
                            {(row.aiRevenueShareOfWageBill * 100).toFixed(0)}%
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        {/* ── Efficiency Improvements ── */}
        <div className="assumption-block">
          <div className="assumption-block-header">
            <h3 className="assumption-block-title">Efficiency Improvements</h3>
            <span className="assumption-block-badge">Annual</span>
          </div>

          <div className="section">
            <h4 className="section-title">Model Efficiency (Compute/Token Reduction)</h4>
            {renderEditableTable('model-eff')}
          </div>

          <div className="section">
            <h4 className="section-title">Systems Throughput (Software Gains)</h4>
            {renderEditableTable('sys-eff')}
          </div>

          <div className="section">
            <h4 className="section-title">Hardware Throughput (Chip Improvements)</h4>
            <p className="section-description">
              Compute and memory gains multiply separately for each workload on new accelerators.
              Both start at parity. Purchase prices are set in Spend by Input.
            </p>
            {renderEditableTable('hw-eff')}
          </div>

          <div className="section">
            <h4 className="section-title">Implied Token Efficiency</h4>
            <p className="section-description">
              Derived from the combined model + systems + hardware improvements. OOM/year is the
              log10 efficiency gain (e.g., 0.3 = 2x/year). Software gains apply to the whole fleet;
              hardware gains apply only to newly installed accelerators, so the fleet-average gain
              lags these frontier figures.
            </p>
            {renderMetricsTable()}
          </div>

          <div className="section">
            <h4 className="section-title">Brain Power Equivalency</h4>
            <p className="section-description">
              Compares AI compute efficiency to the human brain ({BRAIN.humanBrainWatts}W). Fleet average,
              facility watts (incl. cooling): {BRAIN.startingWattsPerBrainEquiv >= 1000 ? `${(BRAIN.startingWattsPerBrainEquiv / 1000).toFixed(1)} kW` : `${BRAIN.startingWattsPerBrainEquiv} W`} per brain-equivalent
              of cognitive work in Jan 2026, improving with the fleet's own hardware efficiency (vintage mix,
              power per accelerator) and software gains. New hardware runs ~1.5-2× better than the fleet.
              Both gains flatten toward a ceiling: hardware at {GLOBAL_PARAMS.efficiencyLimits.hardwarePerWatt}× today&apos;s operations
              per joule (energy per switch and per bit moved), software at {GLOBAL_PARAMS.efficiencyLimits.software.toLocaleString('en-US')}× less
              compute per token (a model of a given capability can only be shrunk so far). The last two
              columns show how much of each ceiling has been used.
            </p>
            {renderBrainEquivalencyTable()}
          </div>

          <div className="section">
            <h4 className="section-title">Baseline Supply Expansion</h4>
            <p className="section-description">
              Capacity growth that happens regardless of AI demand. Zero by default: capacity grows
              when demand signals it (shortages and demand forecasts, with each node's lead time),
              limited by genuine physical constraints (ASML EUV output, DRAM fab construction, turbine and
              transformer factories, grid interconnection, skilled trades) and by builders&apos; capital.
            </p>
            {renderEditableTable('supply-exp')}
          </div>
        </div>
      </div>

      {ASSUMPTION_UPDATE_LOG.length > 0 && (
        <div className="card" style={{ marginTop: 'var(--space-lg)' }}>
          <div className="card-header">
            <h3 className="card-title">Monthly Assumption Updates</h3>
          </div>
          {ASSUMPTION_UPDATE_LOG.map((entry, idx) => (
            <div key={entry.month || idx} className="section" style={{ marginTop: idx === 0 ? 0 : 'var(--space-md)' }}>
              <h4 className="section-title">{entry.month}</h4>
              {entry.summary && <p className="section-description">{entry.summary}</p>}
              {Array.isArray(entry.materialHeadlines) && entry.materialHeadlines.length > 0 && (
                <ul style={{ margin: '0 0 var(--space-sm)', paddingLeft: '1.25rem', fontSize: '0.8125rem' }}>
                  {entry.materialHeadlines.map((headline, i) => <li key={i}>{headline}</li>)}
                </ul>
              )}
              {Array.isArray(entry.changes) && entry.changes.length > 0 && (
                <ul style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.8125rem' }}>
                  {entry.changes.map((change, i) => (
                    <li key={i}>
                      <code>{change.target}.{change.field}</code>: {change.previous} → {change.next}
                      {change.rationale ? ` — ${change.rationale}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="card" style={{ marginTop: 'var(--space-lg)' }}>
        <div className="card-header">
          <h3 className="card-title">Formula Reference</h3>
        </div>
        <div className="formula-grid">
          <div>
            <h4>Inference Accelerators (effective units)</h4>
            <code>
              Effective accelerators = normalized DC tokens / (opening tokens per kWh × kW × 730 hours × utilization)
            </code>
          </div>
          <div>
            <h4>Stacked Yield (learning-curve nodes)</h4>
            <code>
              Y(t) = Y<sub>target</sub> - (Y<sub>target</sub> - Y<sub>initial</sub>) x 2<sup>-t/HL</sup>
            </code>
          </div>
          <div>
            <h4>Brain-Equiv Watts</h4>
            <code>
              W<sub>brain</sub> = max(W<sub>start</sub> / CumulativeEff, W<sub>min</sub>)
            </code>
          </div>
          <div>
            <h4>Price Index</h4>
            <code>
              P = 1 + a x (Tightness - 1)<sup>b</sup> when Tight {'>'} 1
            </code>
          </div>
        </div>
      </div>
    </div>
  );
}

export default AssumptionsTab;
