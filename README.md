# PatchScope

Catch breaking changes, leaked credentials, and regression risks in Git diffs before they ship.

[![GitHub stars](https://img.shields.io/github/stars/brunnojob/patchscope?style=flat&logo=github&label=stars)](https://github.com/brunnojob/patchscope/stargazers)
[![Build](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/patchscope)](https://www.npmjs.com/package/patchscope)
[![License](https://img.shields.io/github/license/brunnojob/patchscope)](LICENSE)

## Quick Start (Zero Install)

Run inside a Git working tree with Git and Node.js 22+.

~~~sh
npx --yes patchscope
~~~

Bun users can run `bunx patchscope`. PatchScope reviews staged and unstaged changes to tracked files. Stage new files to include them. Local analysis requires no account, API key, or `.env` file.

![PatchScope terminal preview showing which modules changed and a high-risk route change](docs/media/terminal-preview.png)

## Use it every day

### Before a commit

~~~sh
npx --yes patchscope --staged --interactive
~~~

Review exactly what you staged. Pick a finding by number to see what triggered it and what to check.

![Animated terminal recording showing PatchScope spotting a breaking route and opening the finding](docs/media/before-commit.gif)

### In pull requests and CI

~~~sh
npx --yes patchscope HEAD~1..HEAD --ci --fail-on high --markdown > review.md
~~~

Paste the checklist into a PR or release note. With `--fail-on high`, PatchScope still writes the report and exits `2` if it finds high-risk changes. Use `origin/main...HEAD` to review a whole branch from its merge base.

![Animated terminal recording showing PatchScope writing a Markdown checklist and returning exit code 2](docs/media/pull-request-ci.gif)

<details>
<summary>More commands and formats</summary>

| Task | Command |
| --- | --- |
| Review a public GitHub PR | `npx --yes patchscope --pr https://github.com/brunnojob/patchscope/pull/17` |
| Review another local repo as JSON | `npx --yes patchscope --repo ../my-app --json` |
| Export a saved patch as SARIF | `npx --yes patchscope change.diff --format sarif` |
| List every option | `npx --yes patchscope --help` |

### Configure rules and explain exceptions

Use `--config patchscope.json` to set rule severities and document suppressions by rule and path. Use `--cache` to cache the most recent report. The npm package also exports a typed ESM API. For visual patch inspection, use the [browser workspace](https://brunnojob.github.io/patchscope/).

</details>

## GitHub Actions

<details>
<summary>Review the PR diff and block high-risk changes</summary>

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

To retain JSON, Markdown, and SARIF artifacts, see the [GitHub Action guide](docs/github-action.md).

</details>

## What it flags

- **Breaking changes** in visible public signatures, HTTP routes, and GraphQL or OpenAPI schemas.
- **Credential exposure** such as provider tokens, private-key headers, and credential-like literals. Reports omit matched values.
- **Regression risk** from critical files, more branch points, destructive SQL, test changes, and privileged workflows.

Use the module impact table to focus your review. Findings are deterministic heuristics based on the diff, so confirm them against the full code and its tests.

## Contributing

Send a minimal synthetic diff with the expected behavior. Next up are more route and schema patterns and better monorepo ownership mapping. [Contribution guide](CONTRIBUTING.md)

~~~sh
npm run build
npm test
npm run test:package
~~~

## Releasing

<details>
<summary>Publish from a version tag</summary>

Use Node.js 24, run the checks above, and merge the version bump to `main`. Push an annotated `v*` tag that matches `package.json`. The workflow checks CI, publishes to npm via OIDC, and creates a GitHub Release. Prereleases use the npm `next` tag.

For npm Trusted Publishing, use owner `brunnojob`, repository `patchscope`, and workflow `release.yml` with direct publishing enabled. Complete the first automated publication within npm's activation window. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)

</details>
