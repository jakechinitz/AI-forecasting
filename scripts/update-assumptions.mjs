// Monthly assumptions updater.
//
// Asks an OpenAI model (with web search) for evidence-based changes to a fixed
// list of near-term parameters, then applies only the changes that pass three
// guardrails:
//   1. Allow-list: the parameter must be in scripts/updater/rules.mjs. Structural
//      settings (financing tiers and channels, demand-response and value-per-token
//      structure, scenarios, post-2030 blocks) can only be recommended in the log.
//   2. Bounds: each value must stay in its allowed range, move no more than a set
//      step per month, and stay within a set distance of the calibrated base.
//   3. Model check: every scenario must still run cleanly, and base-case capex,
//      AI revenue and installed GW for 2026-2030 may not move by more than 25%.
// If the model check fails, nothing is applied: the run writes a "rejected" log
// entry and exits with an error so the GitHub Action shows red.
//
// Env:
//   OPENAI_API_KEY         required unless UPDATER_MOCK_RESPONSE is set
//   OPENAI_MODEL           default gpt-4.1
//   UPDATER_MOCK_RESPONSE  path to a JSON file used instead of calling OpenAI (testing)
//   DRY_RUN=1              report only; write nothing

import fs from 'node:fs/promises';
import path from 'node:path';
import { loadModel, runChecks, compareBase } from './updater/model.mjs';
import { buildCatalog, describeCatalog, checkChange, applyChange } from './updater/rules.mjs';

const ROOT = process.cwd();
const SOURCES_PATH = path.join(ROOT, 'scripts', 'assumption-sources.json');
const ASSUMPTION_OVERRIDES_PATH = path.join(ROOT, 'src', 'data', 'assumptionOverrides.json');
const NODE_OVERRIDES_PATH = path.join(ROOT, 'src', 'data', 'nodesOverrides.json');

const OPENAI_API_KEY = process.env.OPENAI_API_KEY;
const MODEL = process.env.OPENAI_MODEL || 'gpt-4.1';
const MOCK = process.env.UPDATER_MOCK_RESPONSE;
const DRY_RUN = process.env.DRY_RUN === '1';
const MAX_CHANGES = 20;
const MAX_LOG_ENTRIES = 24;

if (!OPENAI_API_KEY && !MOCK) {
  console.error('Missing OPENAI_API_KEY. Add it as a GitHub Actions secret named OPENAI_API_KEY (repo Settings > Secrets and variables > Actions).');
  process.exit(1);
}

const now = new Date();
const pad2 = (v) => String(v).padStart(2, '0');
const currentMonth = `${now.getUTCFullYear()}-${pad2(now.getUTCMonth() + 1)}`;
const asOfDate = `${currentMonth}-01`;

const isPlainObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));
const limitText = (text, max = 8000) => (text.length > max ? `${text.slice(0, max)}…` : text);
const stripHtml = (html) => html
  .replace(/<script[\s\S]*?<\/script>/gi, ' ')
  .replace(/<style[\s\S]*?<\/style>/gi, ' ')
  .replace(/<[^>]+>/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

async function readJson(filePath, fallback) {
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf-8'));
  } catch {
    return fallback;
  }
}

async function fetchSource(url) {
  try {
    const response = await fetch(url, {
      headers: { 'User-Agent': 'AI-forecasting-assumptions-bot/1.0' },
      signal: AbortSignal.timeout(20000)
    });
    const text = await response.text();
    return { url, status: response.status, content: response.ok ? limitText(stripHtml(text)) : '' };
  } catch (error) {
    return { url, status: 0, content: '', error: error.message };
  }
}

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    summary: { type: 'string' },
    reasoning: { type: 'string' },
    materialHeadlines: { type: 'array', items: { type: 'string' } },
    sources: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: { url: { type: 'string' }, note: { type: 'string' } },
        required: ['url', 'note']
      }
    },
    changes: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          path: { type: 'string' },
          value: { type: ['number', 'null'] },
          valueJson: { type: ['string', 'null'] },
          rationale: { type: 'string' },
          sourceUrl: { type: 'string' }
        },
        required: ['path', 'value', 'valueJson', 'rationale', 'sourceUrl']
      }
    },
    recommendations: { type: 'string' }
  },
  required: ['summary', 'reasoning', 'materialHeadlines', 'sources', 'changes', 'recommendations']
};

function buildPrompt(catalogText, baseOutputs, fetchedSources) {
  return `You maintain the assumptions of an AI-infrastructure forecasting model (AI datacenter capex, GW, token demand, supply chain, financing; global ex-China). Today is ${now.toISOString().slice(0, 10)}. The model's year1 block is calendar 2026, year2 is 2027, ..., year5 is 2030.

TASK
Search the web for material new evidence from roughly the last 4-6 weeks (earnings, guidance, capex plans, token/usage disclosures, chip/HBM/packaging capacity, power and datacenter build data, token and GPU rental pricing, lab revenue and financing). Then propose changes ONLY where new evidence clearly justifies them. No change is the right answer for most parameters in most months. Never change a value just to "refresh" it.

RULES
- You may only change parameters in the table below, using the exact path. Anything else will be rejected.
- Each value must stay in its allowed range and move no more than the stated max per month. Larger moves are rejected.
- At most ${MAX_CHANGES} changes. Every change needs a rationale and a sourceUrl you actually used.
- For numeric parameters set "value" and leave "valueJson" null. For committedExpansions set "valueJson" to the FULL list as a JSON string (it replaces the current list) and leave "value" null.
- Growth values are annual fractions (1.5 = +150% = 2.5x). Efficiency, price-change and utilization values are fractions.
- Changes to anything not in the table (financing tiers/channels, the demand-response and value-per-token structure, scenarios, years after 2030) go in "recommendations" as text; they are not applied.
- The update is also rejected as a whole if it moves base-case capex, AI revenue or installed GW for any year 2026-2030 by more than 25%.

CURRENT BASE-CASE OUTPUTS (capex and revenue $B, installed GW IT, by year)
${JSON.stringify(baseOutputs)}

PARAMETERS (path | current value | allowed range | max move per month)
${catalogText}

FETCHED PAGES (may be partial; search the web for more)
${JSON.stringify(fetchedSources)}
`;
}

async function callOpenAI(prompt) {
  const body = (tools) => JSON.stringify({
    model: MODEL,
    ...(tools ? { tools } : {}),
    input: [
      { role: 'system', content: 'You update forecasting-model assumptions from current evidence. Be conservative: only change what new, cited evidence clearly supports, and explain every change.' },
      { role: 'user', content: prompt }
    ],
    text: { format: { type: 'json_schema', name: 'assumption_update', strict: true, schema: RESPONSE_SCHEMA } }
  });
  // Prefer web search; fall back to no tools if the model or account lacks it.
  const attempts = [[{ type: 'web_search' }], [{ type: 'web_search_preview' }], null];
  let lastError = '';
  for (const tools of attempts) {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: body(tools),
      signal: AbortSignal.timeout(600000)
    });
    if (response.ok) {
      const result = await response.json();
      const text = result?.output_text
        ?? result?.output?.filter((item) => item.type === 'message')
          .flatMap((item) => item.content || [])
          .filter((c) => c?.type === 'output_text')
          .map((c) => c.text)
          .find((t) => typeof t === 'string' && t.trim());
      if (!text) throw new Error(`No output text in OpenAI response: ${limitText(JSON.stringify(result), 2000)}`);
      console.log(`OpenAI call succeeded (${tools ? tools[0].type : 'no tools'}).`);
      return JSON.parse(text);
    }
    lastError = `${response.status} ${await response.text()}`;
    // Only retry without the tool when the tool itself was refused
    if (response.status !== 400 || !/tool|web_search/i.test(lastError)) break;
    console.warn(`Retrying without ${tools?.[0]?.type}: ${limitText(lastError, 300)}`);
  }
  throw new Error(`OpenAI request failed: ${lastError}`);
}

async function main() {
  const assumptionOverrides = await readJson(ASSUMPTION_OVERRIDES_PATH, {});
  const nodeOverrides = await readJson(NODE_OVERRIDES_PATH, { nodes: {}, updateLog: [] });
  const originalAssumptionText = JSON.stringify(assumptionOverrides, null, 2) + '\n';
  const originalNodeText = JSON.stringify(nodeOverrides, null, 2) + '\n';

  // 1. Current model: parameter catalog and base-case outputs
  const before = await loadModel(ROOT);
  const beforeCheck = runChecks(before);
  if (beforeCheck.problems.length) {
    throw new Error(`Model fails its checks before any update: ${beforeCheck.problems.join(' | ')}`);
  }
  const catalog = buildCatalog(before, now);
  const byPath = new Map(catalog.map((p) => [p.path, p]));

  // 2. Ask the model for changes
  let parsed;
  if (MOCK) {
    parsed = JSON.parse(await fs.readFile(MOCK, 'utf-8'));
    console.log(`Using mock response from ${MOCK}`);
  } else {
    const sources = (await readJson(SOURCES_PATH, {}))?.sources || [];
    const fetched = [];
    for (const url of sources) fetched.push(await fetchSource(url));
    const prompt = buildPrompt(describeCatalog(catalog), beforeCheck.base, fetched.filter((f) => f.content));
    parsed = await callOpenAI(prompt);
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.changes)) throw new Error('Model response missing "changes" list');

  // 3. Guardrails 1-2: allow-list and bounds, change by change
  const accepted = [];
  const rejected = [];
  const proposed = parsed.changes.slice(0, MAX_CHANGES);
  for (const c of parsed.changes.slice(MAX_CHANGES)) rejected.push({ path: c?.path, reason: `over the ${MAX_CHANGES}-change limit` });
  const seen = new Set();
  for (const c of proposed) {
    const param = byPath.get(c?.path);
    if (!param) { rejected.push({ path: c?.path, reason: 'not an allowed parameter' }); continue; }
    if (seen.has(c.path)) { rejected.push({ path: c.path, reason: 'duplicate change' }); continue; }
    seen.add(c.path);
    const raw = param.kind === 'expansions' ? c.valueJson : c.value;
    const check = checkChange(param, raw, now);
    if (!check.ok) { rejected.push({ path: c.path, value: raw, reason: check.reason }); continue; }
    accepted.push({ path: c.path, previous: param.current, next: check.value, rationale: c.rationale || '', sourceUrl: c.sourceUrl || '' });
  }

  // 4. Guardrail 3: apply, rerun every scenario, compare the base case
  const candidateAssumptions = clone(assumptionOverrides);
  const candidateNodes = clone(nodeOverrides);
  for (const a of accepted) applyChange(candidateAssumptions, candidateNodes, a.path, a.next);
  candidateAssumptions.metadata = { ...(candidateAssumptions.metadata || {}), asOfDate };

  let status = accepted.length ? 'applied' : 'no changes';
  let modelCheck = { problems: [], flags: [], deltas: {} };
  if (accepted.length) {
    await fs.writeFile(ASSUMPTION_OVERRIDES_PATH, JSON.stringify(candidateAssumptions, null, 2) + '\n');
    await fs.writeFile(NODE_OVERRIDES_PATH, JSON.stringify(candidateNodes, null, 2) + '\n');
    try {
      const after = await loadModel(ROOT);
      const afterCheck = runChecks(after);
      const cmp = compareBase(beforeCheck.base, afterCheck.base);
      modelCheck = { problems: afterCheck.problems, flags: cmp.flags, deltas: cmp.deltas };
    } catch (error) {
      modelCheck.problems.push(`model failed to load: ${error.message}`);
    }
    if (modelCheck.problems.length || modelCheck.flags.length) status = 'rejected';
  }

  // 5. Write (or restore) and log
  const fmt = (v) => (Array.isArray(v) ? JSON.stringify(v) : String(v));
  const entry = {
    month: currentMonth,
    createdAt: now.toISOString(),
    status,
    summary: status === 'rejected'
      ? `REJECTED: the proposed changes failed the model check, so none were applied. ${parsed.summary || ''}`
      : (parsed.summary || ''),
    reasoning: parsed.reasoning || '',
    materialHeadlines: Array.isArray(parsed.materialHeadlines) ? parsed.materialHeadlines.slice(0, 10) : [],
    sources: Array.isArray(parsed.sources) ? parsed.sources.slice(0, 20) : [],
    // Shown in the app: only changes actually applied
    changes: status === 'applied'
      ? accepted.map((a) => {
        const i = a.path.lastIndexOf('.');
        return { target: a.path.slice(0, i), field: a.path.slice(i + 1), previous: fmt(a.previous), next: fmt(a.next), rationale: `${a.rationale}${a.sourceUrl ? ` (${a.sourceUrl})` : ''}` };
      })
      : [],
    proposedButNotApplied: [
      ...(status === 'rejected' ? accepted.map((a) => ({ path: a.path, value: a.next, reason: 'whole update rejected by model check' })) : []),
      ...rejected
    ],
    modelCheck,
    recommendations: parsed.recommendations || ''
  };

  console.log(JSON.stringify({ status, accepted: accepted.length, rejected, modelCheck }, null, 2));

  if (DRY_RUN) {
    await fs.writeFile(ASSUMPTION_OVERRIDES_PATH, originalAssumptionText);
    await fs.writeFile(NODE_OVERRIDES_PATH, originalNodeText);
    console.log('Dry run: no files changed.');
    return status;
  }

  const finalAssumptions = status === 'applied' ? candidateAssumptions : { ...assumptionOverrides, metadata: { ...(assumptionOverrides.metadata || {}), asOfDate } };
  const finalNodes = status === 'applied' ? candidateNodes : clone(nodeOverrides);
  finalNodes.updateLog = [entry, ...(nodeOverrides.updateLog || [])].slice(0, MAX_LOG_ENTRIES);
  await fs.writeFile(ASSUMPTION_OVERRIDES_PATH, JSON.stringify(finalAssumptions, null, 2) + '\n');
  await fs.writeFile(NODE_OVERRIDES_PATH, JSON.stringify(finalNodes, null, 2) + '\n');
  console.log(`Update ${status}.`);
  return status;
}

main()
  .then((status) => {
    if (status === 'rejected') {
      console.error('::error::Monthly update rejected by the model check; no assumptions changed. See the update log entry.');
      process.exit(2);
    }
  })
  .catch(async (error) => {
    console.error(error);
    process.exit(1);
  });
