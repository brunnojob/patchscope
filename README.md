# PatchScope

Review Git diffs for exposed credentials, risky workflows, breaking changes, and regressions. The CLI, GitHub Action, and browser Workbench share the same deterministic engine. The engine has zero runtime dependencies and needs no AI service or API key.

[![Build](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/patchscope)](https://www.npmjs.com/package/patchscope)
[![License](https://img.shields.io/github/license/brunnojob/patchscope)](LICENSE)

## CLI

Use Git and Node.js 22 or later. The examples below use the npm package. To run a specific GitHub revision before it is published to npm, use `npx --yes --package=github:brunnojob/patchscope#<ref> patchscope` in place of `npx --yes patchscope`.

| Task | Command |
| --- | --- |
| Review all tracked local changes | `npx --yes patchscope` |
| Review only staged changes | `npx --yes patchscope scan --staged` |
| Review a single commit | `npx --yes patchscope scan --commit <sha>` |
| Review the unstaged working-tree diff | `npx --yes patchscope scan --unstaged` |
| Compare the working tree to the merge base with `main` | `npx --yes patchscope scan --base main --format table` |
| Write a JSON report and fail on critical findings | `npx --yes patchscope scan --format json --fail-on critical > review.json` |
| Write Markdown and fail on high or critical findings | `npx --yes patchscope scan --staged --format markdown --fail-on high > review.md` |
| Convert a saved diff to SARIF | `npx --yes patchscope scan changes.diff --format sarif > review.sarif` |
| Scan stdin with a specific policy | `git diff --cached \| npx --yes patchscope scan - --config team-policy.json --format json` |
| Install the PR workflow and default policy | `npx --yes patchscope init` |

The default scan compares tracked working-tree content to `HEAD`. Stage a new file to include it. `--staged` compares the index to `HEAD`, and `--unstaged` compares the working tree to the index. An explicit Git revision or range also works, such as `patchscope scan origin/main...HEAD`. Add `--ci` for complete, colorless terminal output or `--interactive` to inspect findings by number.

Exit codes are **0** for a completed scan below the threshold, **1** for input or analysis errors, and **2** when an active finding meets the threshold. The CLI writes the report before exiting with code 2. Existing `--json`, `--markdown`, and `--format terminal` aliases continue to work. `info` in older policies maps to `low`. JSON report version 2 emits `low` and `critical` as severity keys.

Local Git, patch-file, and stdin scans work without network access once PatchScope is installed. The optional `--pr` and `--repo owner/repo` inputs download public diffs from GitHub.

![PatchScope terminal output showing module impact and review findings](docs/media/terminal-preview.png)

## Configuration

Repository scans automatically load `.patchscoperc.json` from the repository root. Use `--config PATH` for an explicit policy, including scans of saved patches or stdin. Import the same JSON in the Workbench with **Load config**.

~~~json
{
  "criticalPaths": [".github/CODEOWNERS", "services/payments/"],
  "criticalRoutes": ["/checkout", "/v1/billing/"],
  "rules": { "critical-file": "high" },
  "suppressions": [
    {
      "rule": "lockfile",
      "path": "examples/package.json",
      "reason": "This example uses the repository's root workspace lockfile."
    }
  ]
}
~~~

An entry ending in `/` matches descendants. Other entries match exactly. HTTP route checks inspect visible Express-style and Python route declarations and OpenAPI YAML route or method declarations. Use `criticalPaths` for changes inside an implementation or in other frameworks. Set a rule to `critical`, `high`, `medium`, `low`, or `off`. A suppression requires a rule, exact path, and reason. An optional `line` restricts it to a new-file line. Suppressed findings remain visible in exported reports and do not count toward the threshold.

## GitHub Action

Run `patchscope init` from the target repository and commit the generated files. Init preserves any existing workflow or configuration. For an immutable setup, run `patchscope init --action-ref <40-character-reviewed-commit-sha>`. The default workflow follows PatchScope’s `main` branch.

The generated workflow reads the pull request diff from GitHub and loads configuration from the PR’s base commit. It uses the built-in workflow token with `contents: read` and `pull-requests: write`. Fork PRs use the same workflow without checking out or running their code. PatchScope updates its own comment, writes a job summary, and fails at `high` or above by default. [Action inputs, outputs, and security details](docs/github-action.md)

For other CI providers, see the [GitLab CI and Bitbucket Pipelines examples](docs/ci-integrations.md).

## Offline Workbench

Open the [Workbench](https://brunnojob.github.io/patchscope/). Paste a unified diff or drop a `.diff` or `.patch` file onto the page. Inspect findings by severity and file, then download Markdown, JSON, or SARIF. Analysis, configuration, and export run in the browser. The page holds the patch in memory until you clear it or close the page.

On the first visit, the service worker caches the static app for later offline reloads. To start entirely offline, use a local checkout and run `npm run dev`, then open the displayed localhost address. The development server serves static files and has no analysis endpoint.

## Rules

| Rule ID | Default severity | Signal |
| --- | --- | --- |
| `private-key` | Critical | Added PEM, OpenSSH, or PGP private-key header |
| `credential` | High | Known token formats, credential-bearing URLs, or suspicious literals |
| `workflow-privilege` | Medium or high | Added privileged PR trigger, `write-all`, untrusted head checkout, or visible execution under `pull_request_target` |
| `workflow-secret` | High | GitHub secret expression interpolated directly into a workflow `run` script |
| `ci-check-removed` | Medium | Recognized lint or typecheck commands removed from a workflow without visible replacement |
| `unpinned-action` | Medium | Added or changed workflow step `uses` reference not pinned to a full 40-character commit SHA |
| `dockerfile-root-user`, `dockerfile-latest-tag` | Medium | Added `USER root` or `FROM <image>:latest` in a `Dockerfile*` |
| `deleted-tests`, `test-scope` | Medium | Removed test file or added skip or focus marker |
| `lockfile` | Medium | Same-directory dependency manifest and lockfile changes diverge in either direction |
| `critical-file`, `critical-route` | Medium, high | Dockerfiles, CODEOWNERS, built-in or configured paths, and configured HTTP route declarations |
| `environment` | High or low | Environment file changes, with low severity for example, sample, and template files |
| `breaking-signature`, `breaking-route`, `breaking-schema` | High | Visible change to a public callable, HTTP route, or GraphQL or OpenAPI schema |
| `destructive-sql`, `tls` | High | Destructive SQL operation or disabled certificate verification |
| `dynamic-code`, `large-file`, `branch-complexity` | Medium | Dynamic execution, large file change, or increased branching |
| `binary`, `workflow`, `test-coverage` | Low | Diff material or context that warrants a separate check |

The engine uses unified-diff context. Workspace lockfiles, hidden CI steps, incomplete hunks, and binary files can require manual review. Use the findings to prioritize review and testing. [Security policy](SECURITY.md)

## Development

~~~sh
npm run build
npm test
npm run test:package
~~~

Use a minimal synthetic diff for rule changes. The npm package exports a typed ESM API. [Contribution guide](CONTRIBUTING.md)

For a release, use Node.js 24, merge the version bump, and push an annotated tag matching `package.json`. The release workflow validates, publishes to npm via OIDC, and creates a GitHub Release. Prereleases use the npm `next` tag. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
