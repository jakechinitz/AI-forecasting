# Monthly forecast review

The [scheduled workflow](../../.github/workflows/monthly-assumptions.yml) runs at 06:00 UTC on the first of each month. The model reads [monthly-review.md](monthly-review.md) on every run. Edit that file for research instructions, [assumption-sources.json](../assumption-sources.json) for search leads and [rules.mjs](rules.mjs) for the permitted inputs. The workflow keeps the app's existing forecast and scenario choices.

## Run and inspect

1. To preview, select **Actions → Monthly assumptions update → Run workflow** and check **dry_run**. A preview uses the API and leaves both forecast files untouched. The scheduled run uses the repository's OPENAI_API_KEY secret. The optional OPENAI_MODEL variable overrides gpt-5.4-mini. The selected model needs Responses API web search, source reporting and structured outputs.
2. Read the review step's JSON. Start with the five coverage verdicts, the binding constraint, contrary evidence and follow-up. For each proposed edit check the source date, unit, prior estimate, new estimate and explanation. Model check deltas are after/before ratios. A dry run with status `applied` means the proposal would pass. Live research can differ on a later run.
3. A normal run saves the review in `src/data/nodesOverrides.json`. The app shows the summary, headlines and applied changes. The log also stores sources, recommendations and validation details. A second normal run in a successfully reviewed UTC month exits before the API call. A failed review can be retried. Dispatch on the default branch to update it.

## Decisions and failures

- **Applied** requires an eligible path, a dated search source, a rationale, in-range movement and a clean run of every scenario. All changes stand or fall together. For 2026–2030 the new annual capex, AI revenue, installed GW and required GW must each remain between 0.8× and 1.25× the old forecast. Global node parameters can affect prior years, so inspect those deltas as well.
- **No changes** means a completed review found no justified edits. The evidence window covers the previous calendar month through the run date and reaches back to the last successful review after a miss. At minimum, demand, pricing and supply each need current evidence, collectively from two hosts. Source matching checks URL provenance. It cannot verify every observation, date, independence of publishers or economic interpretation.
- **Incomplete research** or a tool error stops the job before writing data. Inspect the failed step for missing topics, unavailable tools or invalid citations. Check the model and source guide before retrying. Never turn a missing series into a zero or an unchanged market observation.
- **Rejected** means the batch failed validation. Only the rejection log is eligible for commit after a clean build. The job then reports failure. Check proposedButNotApplied and modelCheck. Correct a mapping or data error, or review exceptional changes separately. Do not split large changes to evade the monthly limits.

## Reviewing engine changes

The separate read-only Forecast comparison action runs on relevant pull requests. It compares the merge result with the base revision, including every scenario. Both workflows flag a new zero-capex year in any scenario or a base training allocation shift above 10 percentage points through 2030 in addition to the limits above. The PR job prints the before and after values for training, returns, revenue, capex, and both capacity measures. A flag calls for investigation. The repository's branch protection settings determine whether a failing check blocks merging.

## Offline verification

From the repo root on Node 22, run `npm ci`, then `node --test tests/updater.test.mjs`. This uses a synthetic report, checks all scenarios and compares both data files byte for byte. No API key is required. For an offline replay set DRY_RUN=1 and UPDATER_MOCK_RESPONSE to a JSON file containing a report in the response schema and a urls array of simulated search results. See the test fixture. An offline report cannot be published by the updater.
