// UTC dates are compared as ISO calendar days. A failed review never advances
// the evidence cutoff. Older log entries lacked a verified coverage window.
export function reviewWindow(now, history) {
  const through = now.toISOString().slice(0, 10);
  const month = through.slice(0, 7);
  const previousMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    .toISOString().slice(0, 10);
  const last = history.find(r => r.review?.through && ['applied', 'no changes'].includes(r.status));
  const since = last && last.review.through < previousMonth ? last.review.through : previousMonth;
  return { month, since, through };
}

export function reviewed(history, month) {
  return history.some(r => r.month === month && ['applied', 'no changes'].includes(r.status));
}

export function reviewPrompt({ instructions, guide, window, history, catalog, base, context, maxChanges }) {
  const prior = history.slice(0, 3).map(r => ({
    month: r.month, status: r.status || 'legacy, unverified',
    summary: r.summary?.slice(0, 500), followUp: r.recommendations?.slice(0, 600),
    changes: r.changes?.map(c => [c.target, c.field, c.next]),
    observations: r.review ? r.sources?.map(s => [s.date, s.topic, s.note?.slice(0, 140)]) : []
  }));
  return [
    instructions,
    `Review ${window.since} through ${window.through} UTC inclusive. Search the web. Write one verdict in coverage for each topic, including gaps. Use the exact topic keys in the source guide.`,
    'Supply at least one dated observation in the window for each of demand, prices and supply across at least two distinct hosts. If missing, disclose gaps and return no changes. Never invent citations to meet the minimum.',
    `Limit ${maxChanges} revisions. The whole batch must pass bounds and simulation checks. Avoid moving 2026–30 annual capex, revenue, installed or required GW outside 0.8–1.25× baseline. Report larger justified moves for human review.`,
    'Search leads only. Find current direct sources. ' + JSON.stringify(guide),
    'Read-only model context and calendar ' + JSON.stringify(context),
    'Earlier reviews, for comparison only ' + JSON.stringify(prior),
    'Current base forecast. Dollar amounts in nominal billions. GW measured at year-end. ' + JSON.stringify(base),
    'Editable paths | current value | effective bounds including drift and monthly limits',
    catalog
  ].join('\n\n');
}

// Ignore tracking parameters only. Keep query strings that identify a report.
function urlKey(raw) {
  try {
    const url = new URL(raw);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    for (const key of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(key)) url.searchParams.delete(key);
    }
    return url.href.replace(/\/$/, '');
  } catch { return null; }
}

export function readSearchResponse(result) {
  if (result.status !== 'completed') throw new Error('Research response incomplete');
  const searches = result.output.filter(x => x.type === 'web_search_call' && x.status === 'completed');
  if (!searches.some(x => x.action?.type === 'search')) throw new Error('No completed web search');
  const messages = result.output.filter(x => x.type === 'message').flatMap(x => x.content || []);
  const urls = searches.flatMap(x => [
    ...(x.action.sources || []).map(s => s.url), x.action.url
  ]).concat(messages.flatMap(c => (c.annotations || []).filter(a => a.type === 'url_citation').map(a => a.url)));
  const text = messages.filter(c => c.type === 'output_text').map(c => c.text).join('');
  if (!text) throw new Error('No structured research report');
  return { report: JSON.parse(text), urls, calls: searches.length };
}

export function validateEvidence({ report, urls }, window, history) {
  if (!report?.summary?.trim() || !Array.isArray(report.changes) || !Array.isArray(report.sources)
    || report.sources.length > 20) throw new Error('Invalid monthly report');
  for (const topic of ['demand', 'prices', 'efficiency', 'supply', 'finance']) {
    if (!report.coverage?.[topic]?.trim()) throw new Error('Missing topic review: ' + topic);
  }
  const retrieved = new Set(urls.map(urlKey).filter(Boolean));
  const current = new Map();
  const topics = new Set();
  const hosts = new Set();
  for (const source of report.sources) {
    const { date, url, topic, note } = source;
    const key = urlKey(url);
    if (!key || !retrieved.has(key)) throw new Error('Source absent from search results: ' + url);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0, 10) !== date || date > window.through || !note?.trim()) {
      throw new Error('Invalid or future evidence: ' + url);
    }
    if (date < window.since || /^(?:no update|page (?:not found|inaccessible)|fetch failed|unavailable|access denied)/i.test(note.trim())) continue;
    topics.add(topic);
    hosts.add(new URL(url).hostname.replace(/^www\./, ''));
    if (!current.has(key) || current.get(key) < date) current.set(key, date);
  }
  const missing = ['demand', 'prices', 'supply'].filter(t => !topics.has(t));
  if (missing.length || hosts.size < 2) {
    throw new Error('Incomplete research. Missing current coverage: ' + (missing.join(', ') || 'second source host'));
  }
  for (const c of report.changes) {
    const key = urlKey(c.sourceUrl);
    if (!current.has(key) || !c.rationale?.trim()) throw new Error('Missing current evidence or rationale for ' + c.path);
    if (typeof c.value === 'number' && !/\d/.test(c.rationale)) throw new Error('Missing quantitative rationale for ' + c.path);
    if (history.some(r => r.status === 'applied' && r.changes?.some(old =>
      old.target + '.' + old.field === c.path && urlKey(old.sourceUrl) === key && old.sourceDate === current.get(key)))) {
      throw new Error('Evidence already applied to ' + c.path);
    }
    c.sourceDate = current.get(key);
  }
}
