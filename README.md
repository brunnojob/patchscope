# PatchScope

Review Git diffs for breaking changes, leaked credentials, and regression risk from your terminal.

[![Build](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/brunnojob/patchscope)](LICENSE)
[![Version](https://img.shields.io/github/v/release/brunnojob/patchscope)](https://github.com/brunnojob/patchscope/releases/latest)

## Quick Start (Zero Install)

Run this inside any Git working tree with Node.js 22+ and Git.

~~~sh
npx --yes patchscope
~~~

Or run **`bunx patchscope`** with Bun. The npm launcher can ask for confirmation on first download when you omit `--yes`. Both commands resolve the published package on npm. The CLI has zero runtime dependencies and runs locally with no account, API key, or `.env` setup. The first download requires network access.

~~~text
PatchScope [HIGH]  4 files  +5 / -5  4 findings

Impact                       Files   Added  Removed  Risk
src                              1       2        0  [HIGH]
  └─ src/db/migrate.sql  +2 / -0
.                                1       1        1  [MEDIUM]
  └─ package.json  +1 / -1
.github                          1       2        1  [MEDIUM]
  └─ .github/workflows/deploy.yml  +2 / -1  critical
tests                            1       0        3  [MEDIUM]
  └─ tests/session.test.js  +0 / -3

Review findings
  1. [HIGH] Potentially destructive SQL · src/db/migrate.sql:1
  2. [MEDIUM] Review this workflow privilege boundary · .github/workflows/deploy.yml:3
  3. [MEDIUM] Check dependency reproducibility · package.json
  4. [MEDIUM] A test file was removed · tests/session.test.js
~~~

The default comparison is `HEAD` against the working tree, including staged and unstaged changes to tracked files. Stage a new file to include it. A clean working tree produces an empty report and succeeds.

## Daily review

| Task | Command |
| --- | --- |
| Review exactly what will be committed | `npx --yes patchscope --staged --interactive` |
| Write a PR description or release checklist | `npx --yes patchscope HEAD~1..HEAD --markdown > review.md` |
| Review all commits on a topic branch from its merge base | `npx --yes patchscope origin/main...HEAD` |
| Review another working tree | `npx --yes patchscope --repo ../my-app --json` |
| Review a public GitHub PR from any directory | `npx --yes patchscope --pr https://github.com/brunnojob/patchscope/pull/15` |
| Review the latest commit on a public repository's default branch | `npx --yes patchscope --repo brunnojob/patchscope` |
| Review an existing patch or a pipe | `npx --yes patchscope change.diff --format sarif` or `git diff --cached \| npx --yes patchscope - --json` |

Use `--interactive` in a TTY to inspect a finding by number. JSON, Markdown, and SARIF reports contain the complete results without terminal escape sequences. `--ci` disables color and prompts. With `--fail-on high`, the CLI emits its report and exits `2` when an active finding reaches the threshold. Exit `1` indicates an input or analysis error and `0` indicates a completed review below the requested threshold. `medium` and `info` also work as thresholds.

GitHub targets use anonymous HTTPS and are subject to GitHub's availability, rate limits, and diff-size limits. For a private repository, run the CLI in a local checkout or supply a patch you already have access to.

## GitHub Actions

The job below reviews the PR's merge-base diff. Pin the npm version for repeatable reviews.

~~~yaml
name: Review diff
on: pull_request
permissions:
  contents: read
jobs:
  patchscope:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          ref: ${{ github.event.pull_request.head.sha }}
          fetch-depth: 0
          persist-credentials: false
      - uses: actions/setup-node@v6
        with:
          node-version: '24'
      - name: Review changes
        env:
          BASE_SHA: ${{ github.event.pull_request.base.sha }}
          HEAD_SHA: ${{ github.event.pull_request.head.sha }}
        run: npx --yes patchscope@2.1.0 "$BASE_SHA...$HEAD_SHA" --markdown --ci --fail-on high >> "$GITHUB_STEP_SUMMARY"
~~~

For a composite Action that generates JSON, Markdown, and SARIF artifacts, see the [GitHub Action guide](docs/github-action.md). You can also open the [browser workspace](https://brunnojob.github.io/patchscope/) to inspect a patch visually.

## What the report measures

- **Impact.** The module table groups changes by top-level directory, with individual workspaces under `apps/`, `packages/`, `services/`, `libs/`, and `crates/`. It reports file and line totals, critical paths, and each module's highest active risk.
- **Review risks.** The rules cover provider-token formats, private-key headers, credential-like literals, privileged workflow changes, destructive SQL, removed or focused tests, TLS changes, and dependency reproducibility. Reports omit matched secret values and source lines. File paths and user-supplied suppression reasons appear in reports.
- **Breaking-change signals.** PatchScope checks visible JavaScript and TypeScript exports, top-level public Python functions, literal routes in common JS/Python styles, GraphQL field and type changes, and OpenAPI YAML paths, methods, and schema constraints.
- **Branching.** Added and removed branch points are estimated from changed source lines. A net increase of five in a production source file creates a medium finding. Whole-function cyclomatic complexity and compatibility depend on code outside the patch.

Analysis is deterministic and diff-based. Review heuristic findings against the complete code and test relevant behavior. Patches are bounded to 2 MB, 500 files, and 60,000 lines. Binary content is signaled separately. `--cache` optionally stores the most recent report by patch and configuration hash in the user's cache directory. Git and GitHub still supply fresh input before each cache lookup.

### Configure a rule or suppression

Pass `--config patchscope.json` explicitly. Use rule IDs from the JSON report. A suppression matches an exact path and rule, with an optional new-file line number. Include a reason so reviewers can see the decision.

~~~json
{
  "rules": { "branch-complexity": "info" },
  "suppressions": [
    { "rule": "destructive-sql", "path": "db/fixtures/reset.sql", "reason": "Disposable test database." }
  ]
}
~~~

The npm package also exports a typed ESM API for integrations.

~~~js
import { analyzeDiff, toMarkdown } from "patchscope";

const report = analyzeDiff(patch);
console.log(toMarkdown(report));
~~~

## Roadmap

- Expand route and schema coverage using focused fixtures.
- Improve workspace dependency and ownership mapping in monorepos.

## Contributing

Open an issue or PR with a minimal synthetic diff, the expected result, and a counterexample for new rules. The project uses native JavaScript ESM with no compilation step or runtime dependencies.

~~~sh
npm run build
npm test
npm run test:package
~~~

See [CONTRIBUTING.md](CONTRIBUTING.md) and the [MIT license](LICENSE).

## Releasing

Use Node.js 24 and run the checks above from a clean, merged `main`. The first time the package is published, an npm owner authenticates with `npm login` and runs `npm publish --access public`. Then push an annotated tag that matches `package.json`, for example `git tag -a v2.1.0 -m 'PatchScope 2.1.0'` and `git push origin v2.1.0`. The workflow verifies the already published tarball and creates a GitHub release.

For subsequent releases, configure [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/) for owner `brunnojob`, repository `patchscope`, and workflow `release.yml`. Enable direct publishing when setting up the trusted publisher and complete its first successful automated publish within npm's activation window. Set the new version on `main` and push its matching `v*` tag. The workflow validates the tag, runs the full CI suite, publishes via OIDC, and generates GitHub release notes. Prerelease versions are published to the npm `next` tag.
