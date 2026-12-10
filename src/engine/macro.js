/**
 * Macro sanity check: AI revenue and capex against GDP and the white-collar
 * wage bill (see MACRO_ASSUMPTIONS), in real 2025 dollars. Pure output layer;
 * reads results.annual (nominal $B).
 *
 *   GDP(t)      = trend(t) + AI uplift(t)
 *   trend(t)    = (GDP(2025) − uplift(2025)) × (1 + g_real)^(t − 2025)
 *   uplift(t)   = (AI revenue × outputPerRevenue + AI capex × capexAdditionality)
 *                 ÷ (1 + π)^(t − 2025),  π = (1 + g_nominal) / (1 + g_real) − 1
 *   growth(t)   = ΔTrend / GDP(t−1) + ΔUplift / GDP(t−1)   (exact split)
 */
export function buildMacro(annual, macro) {
  if (!macro || !Array.isArray(annual) || !annual.length) return null;
  const mult = macro.outputPerRevenue;
  const add = macro.capexAdditionality;
  const g = macro.trendGrowth;
  const baseYear = macro.baseYear;

  const nominalG = macro.nominalTrendGrowth ?? g;
  const inflation = (1 + nominalG) / (1 + g) - 1;
  const deflator = (year) => Math.pow(1 + inflation, year - baseYear);

  // $B nominal → $T in 2025 dollars
  const revUplift = (revB, year) => (revB * mult) / 1000 / deflator(year);
  const capexUplift = (capexB, year) => (capexB * add) / 1000 / deflator(year);
  const base = {
    rev: revUplift(macro.base2025.aiRevenueB, baseYear),
    capex: capexUplift(macro.base2025.aiCapexB, baseYear)
  };
  const trendBase = macro.gdpBaseYearT - base.rev - base.capex;

  let prev = { gdp: macro.gdpBaseYearT, trend: trendBase, ...base };
  const rows = annual.map((r) => {
    const trend = trendBase * Math.pow(1 + g, r.year - baseYear);
    const rev = revUplift(r.aiRevenue || 0, r.year);
    const capex = capexUplift(r.totalCapex || 0, r.year);
    const realB = (v) => (v || 0) / 1000 / deflator(r.year);
    const gdp = trend + rev + capex;
    const out = {
      year: r.year,
      trendGdpT: trend,
      gdpT: gdp,
      gdpGrowth: gdp / prev.gdp - 1,
      trendContribution: (trend - prev.trend) / prev.gdp,
      aiContribution: (rev + capex - prev.rev - prev.capex) / prev.gdp,
      aiCapexContribution: (capex - prev.capex) / prev.gdp,
      aiUseContribution: (rev - prev.rev) / prev.gdp,
      aiUpliftShare: (rev + capex) / gdp,
      aiRevenueShareOfGdp: realB(r.aiRevenue) / gdp,
      aiCapexShareOfGdp: realB(r.totalCapex) / gdp,
      whiteCollarWageBillT: gdp * macro.whiteCollarShareOfGdp,
      aiRevenueShareOfWageBill: realB(r.aiRevenue) / (gdp * macro.whiteCollarShareOfGdp)
    };
    prev = { gdp, trend, rev, capex };
    return out;
  });

  const crossover = rows.find((x) => x.aiRevenueShareOfWageBill >= 1);
  return { rows, wageBillCrossoverYear: crossover ? crossover.year : null };
}
