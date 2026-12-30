# Report privacy and release controls

## Local reviews

Use `node scripts/cli.mjs docs/example.diff --redact --json` in this checkout. Redaction applies before formatting and clipboard output. It retains the severity gate. It cannot be combined with caching, interactive mode or the rule catalog. Treat command errors separately because they can describe the input. The option affects generated reports only.

In the Workbench, choose **Preview & share**. The default projection rebuilds the report using numbered file aliases and generic messages. It drops original paths, rename history, line numbers, configuration, free text and suppression explanations. Counts, rule IDs, severity and file relationships remain. Redaction reduces disclosure without guaranteeing anonymity. The result is for review, not code scanning uploads that require real paths.

The dialog shows the JSON that will be downloaded or encoded. Only select full details for trusted recipients. Ordinary download buttons and checklist copies remain full fidelity. Existing links are unaffected. Shared URLs omit the current query string. The link limit is 8,000 characters and the decompressed limit is 2,000,000 bytes.

Caching is opt-in. A cached report may contain private metadata. After 24 hours the next cache access discards the old file. No background process deletes files. On a shared machine leave caching off. To remove an existing report, delete only the PatchScope report.json in the user cache after closing the CLI. The directory is patchscope under XDG_CACHE_HOME, LOCALAPPDATA or ~/.cache, in that order.

## Repository administration

The JSON files in .github/rulesets are import templates. Committing them does not activate rules.

1. Enable Actions in the fork and run Validate. Confirm the six job names against [main.json](../.github/rulesets/main.json). Ensure an independent reviewer is available before enabling the rule. It requires a current approval from someone other than the last pusher, resolved conversations and successful checks.
2. In Settings → Rules → Rulesets import the main and [version tag](../.github/rulesets/releases.json) templates after comparing existing rules. The tag rule restricts creation, updates and deletion of v* tags to the repository administrator bypass role. Check the effective rules in GitHub.
3. Configure the npm-release environment with independent required reviewers, prevent self-review and restrict deployment to protected release tags. Verify npm trusted publishing for the intended package, repository, workflow and environment. This fork inherits the upstream package name. Do not publish it without authorization from the package owner.
4. Only after approval controls are verified, set the repository variable NPM_RELEASE_ENABLED to true. An unset switch or unprotected ref skips publication. The switch alone does not enforce human review. Verify Pages environment reviewers separately.
5. Confirm Dependabot version updates are enabled for this fork and review weekly GitHub Actions updates before merging. The generated init workflow still pins the upstream Action. Existing workflows are never overwritten by init.
