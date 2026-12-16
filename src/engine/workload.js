import { TOKEN_MIX, OPENING_TOKEN_SHARES } from '../data/assumptions.js';

// Compute weights relative to an uncached input token. Cache shares are
// conditional on input. Generated tokens are a share of all tokens.
function split(tokens, cached, generated) {
  const output = tokens * generated;
  const cachedInput = (tokens - output) * cached;
  return { cachedInput, freshInput: tokens - output - cachedInput, output };
}

function work({ cachedInput, freshInput, output }, weights) {
  return freshInput + cachedInput * weights.cachedWork + output * weights.generatedWork;
}

// The opening tokens/kWh rating is for the reference mix (the opening token
// shares). Keep this fixed when editing shares or weights, so changing the
// mix changes capacity needs.
const REFERENCE_WORK = Object.entries(OPENING_TOKEN_SHARES)
  .reduce((total, [s, share]) => total + work(
    split(share, TOKEN_MIX.cachedInput[s], TOKEN_MIX.generated[s]), TOKEN_MIX
  ), 0);

export function inferenceWork(tokensBySegment, edge, mix, softwareGain) {
  const dc = { cachedInput: 0, freshInput: 0, output: 0 };
  let edgeWork = 0;
  for (const [s, tokens] of Object.entries(tokensBySegment)) {
    const parts = split(tokens, mix.cachedInput[s], mix.generated[s]);
    for (const key of Object.keys(dc)) dc[key] += parts[key] * (1 - edge[s]);
    edgeWork += work(parts, mix) * edge[s];
  }
  const divisor = REFERENCE_WORK * softwareGain;
  return {
    ...dc,
    gross: dc.cachedInput + dc.freshInput + dc.output,
    normalized: work(dc, mix) / divisor,
    edgeNormalized: edgeWork / divisor
  };
}

// One accelerator can run either workload. Time used on both must sum to
// one accelerator-month. Both rates stay fixed for the life of the vintage.
export function mixedRate(inference, training, trainingShare) {
  return 1 / ((1 - trainingShare) / inference + trainingShare / training);
}
