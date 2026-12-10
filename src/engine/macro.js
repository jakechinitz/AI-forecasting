/**
 * Macro sanity check: AI revenue and capex against GDP and the white-collar
 * wage bill (see MACRO_ASSUMPTIONS). Pure output layer; reads results.annual.
 *
 *   GDP(t)      = trend(t) + AI uplift(t)
 *   trend(t)    = (GDP(2025) − uplift(2025)) × (1 + g)^(t − 2025)
 *   uplift(t)   = AI revenue × outputPerRevenue + AI capex × capexAdditionality
 *   growth(t)   = ΔTrend / GDP(t−1) + ΔUplift / GDP(t−1)   (exact split)
 */
export function buildMacro(annual, macro) {
  if (!macro || !Array.isArray(annual) || !annual.length) return null;
  const mult = macro.outputPerRevenue;
  const add = macro.capexAdditionality;
  const g = macro.trendGrowth;
  const baseYear = macro.baseYear;

  const revUplift = (revB) => (revB * mult) / 1000;
  const capexUplift = (capexB) => (capexB * add) / 1000;
  const base = {
    rev: revUplift(macro.base2025.aiRevenueB),
    capex: capexUplift(macro.base2025.aiCapexB)
  };
  const trendBase = macro.gdpBaseYearT - base.rev - base.capex;

  let prev = { gdp: macro.gdpBaseYearT, trend: trendBase, ...base };
  const rows = annual.map((r) => {
    const trend = trendBase * Math.pow(1 + g, r.year - baseYear);
    const rev = revUplift(r.aiRevenue || 0);
    const capex = capexUplift(r.totalCapex || 0);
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
      aiRevenueShareOfGdp: (r.aiRevenue || 0) / 1000 / gdp,
      aiCapexShareOfGdp: (r.totalCapex || 0) / 1000 / gdp,
      whiteCollarWageBillT: gdp * macro.whiteCollarShareOfGdp,
      aiRevenueShareOfWageBill: (r.aiRevenue || 0) / 1000 / (gdp * macro.whiteCollarShareOfGdp)
    };
    prev = { gdp, trend, rev, capex };
    return out;
  });

  const crossover = rows.find((x) => x.aiRevenueShareOfWageBill >= 1);
  return { rows, wageBillCrossoverYear: crossover ? crossover.year : null };
}
