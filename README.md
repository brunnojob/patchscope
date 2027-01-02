# PatchScope

[![PatchScope Workbench showing a staged VS Code diff and a review prompt for a missing lockfile](docs/media/patchscope-workbench-preview.png)](https://brunnojob.github.io/patchscope/)

Review Git diffs for leaked credentials, risky workflows, breaking changes, and regressions. The CLI, GitHub Action, and offline Workbench share a deterministic engine with zero runtime dependencies. Analysis runs locally without AI or API keys.

From a PatchScope checkout, try the built-in sample diff. The demo needs only Node.js and runs offline:

~~~sh
node bin/patchscope.js --demo
~~~

Then review your own changes:

~~~sh
npx --yes github:brunnojob/patchscope#v2.5.0
~~~

To run it before every commit, copy a [Husky, Lefthook or plain Git hook recipe](docs/git-hooks.md).

[![Build](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/brunnojob/patchscope/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/patchscope)](https://www.npmjs.com/package/patchscope)
[![License](https://img.shields.io/github/license/brunnojob/patchscope)](LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/brunnojob/patchscope?style=flat&logo=github)](https://github.com/brunnojob/patchscope/stargazers)

## See PatchScope in action

A new VS Code test package needs `package-lock.json` for a clean install. This replay uses the upstream manifest to reproduce the failure, then shows PatchScope flagging the staged change and exiting `2`. Staging the upstream lockfile clears the finding and lets `npm ci --ignore-scripts` succeed. [VS Code PR #331862](https://github.com/microsoft/vscode/pull/331862)

[![Silent 3D demo showing PatchScope find a missing lockfile and verify the fix at 2× speed](docs/media/patchscope-lockfile-demo.gif)](https://brunnojob.github.io/patchscope/docs/media/patchscope-lockfile-3d.mp4)

[Watch the 26-second MP4](https://brunnojob.github.io/patchscope/docs/media/patchscope-lockfile-3d.mp4) · English captions · 2× speed · Silent

## Real-World PR Incident: Leaked Secret + Unpinned Workflow + Deleted Test

A production hotfix aims to restore failed Stripe refunds before the next deploy. Three changes are easy to skim past in separate files.

- A debug value copied into `config/production.json` leaves `STRIPE_LIVE_SECRET` in the diff.
- `.github/workflows/deploy.yml` grants `permissions: write-all` and runs a third-party uploader from a mutable tag.
- `tests/auth.test.js` is deleted to get CI passing, removing the test that rejects unauthorized refunds.

This reconstruction uses a synthetic token and a fictional uploader. Load it in the Workbench to see the diff, gate result, and generated checklist in one click. [Run the hotfix demo](https://brunnojob.github.io/patchscope/#hotfix-demo)

### The required CI check exits 2

The capture uses the `2.2.0` CLI from GitHub. The demo repository’s base branch sets the severity policy in `.patchscoperc.json`.

~~~json
{
  "rules": {
    "credential": "critical",
    "workflow-privilege": "high",
    "unpinned-action": "high",
    "deleted-tests": "high"
  }
}
~~~

~~~text
$ npx --yes github:brunnojob/patchscope#5f3e9707fb67c3a28f5a4d5e37fe5635f7fe74d3 scan --base main --fail-on critical
PatchScope [CRITICAL]  3 files  +4 / -10  4 findings

Impact                       Files   Added  Removed  Risk
config                           1       2        1  [CRITICAL]
  └─ config/production.json  +2 / -1
.github                          1       2        2  [HIGH]
  └─ .github/workflows/deploy.yml  +2 / -2  critical
tests                            1       0        7  [HIGH]
  └─ tests/auth.test.js  +0 / -7

Review findings
  1. [CRITICAL] A possible credential was added · config/production.json:3
  2. [HIGH] Review this workflow privilege boundary · .github/workflows/deploy.yml:3
  3. [HIGH] A workflow action is not pinned to a commit SHA · .github/workflows/deploy.yml:8
  4. [HIGH] A test file was removed · tests/auth.test.js
$ echo $?
2
~~~

Exit code **2** fails the CI step. A required check blocks the merge on that result. The JSON report identifies each rule and its location. Line numbers refer to the new file.

| Severity | Rule | Diff location |
| --- | --- | --- |
| CRITICAL | `credential` | `config/production.json:3` |
| HIGH | `workflow-privilege` | `.github/workflows/deploy.yml:3` |
| HIGH | `unpinned-action` | `.github/workflows/deploy.yml:8` |
| HIGH | `deleted-tests` | `tests/auth.test.js` (entire file deleted) |

The Markdown export generates this checklist from the same findings.

- [ ] Replace real credentials with a secret reference. Verify and rotate any exposed value.
- [ ] Inspect the complete workflow, checkout refs, executed code and token permissions before approving.
- [ ] Pin the action to a reviewed full commit SHA and update it deliberately.
- [ ] Check whether equivalent tests were moved or replaced.

## CLI

Use Git and Node.js 22 or newer. These commands install the `v2.5.0` release from GitHub, which requires network access the first time.

| Task | Command |
| --- | --- |
| Review all tracked local changes | `npx --yes github:brunnojob/patchscope#v2.5.0` |
| Review only staged changes | `npx --yes github:brunnojob/patchscope#v2.5.0 scan --staged` |
| Review a single commit | `npx --yes github:brunnojob/patchscope#v2.5.0 scan --commit <sha>` |
| Review a whole branch range from this checkout | `node bin/patchscope.js scan --range main..HEAD` |
| Review the unstaged working-tree diff | `npx --yes github:brunnojob/patchscope#v2.5.0 scan --unstaged` |
| Compare the working tree to the merge base with `main` | `npx --yes github:brunnojob/patchscope#v2.5.0 scan --base main --format table` |
| Write a JSON report and fail on critical findings | `npx --yes github:brunnojob/patchscope#v2.5.0 scan --format json --fail-on critical > review.json` |
| Write Markdown and fail on high or critical findings | `npx --yes github:brunnojob/patchscope#v2.5.0 scan --staged --format markdown --fail-on high > review.md` |
| Convert a saved diff to SARIF | `npx --yes github:brunnojob/patchscope#v2.5.0 scan changes.diff --format sarif > review.sarif` |
| Write a JUnit XML report for a CI test dashboard | `node bin/patchscope.js scan --base main --format junit > patchscope.xml` |
| Export findings to a spreadsheet | `node bin/patchscope.js scan --base main --format csv > patchscope.csv` |
| Scan stdin with a specific policy | `git diff --cached \| npx --yes github:brunnojob/patchscope#v2.5.0 scan - --config team-policy.json --format json` |
| Install the PR workflow and default policy | `npx --yes github:brunnojob/patchscope#v2.5.0 init --action-ref 0c9f80f5f093863999ab0e9d73522dbd0d63c757` |

To skip generated files for one scan, run `patchscope scan --exclude 'vendor/**' --exclude '**/*.generated.js'`. Quote each glob so the shell passes it unchanged. Patterns use Node.js `path.posix.matchesGlob` (Node.js 22.5+) against repository-relative paths. Matching files are omitted before rules, summaries and failure thresholds are evaluated.

To choose rules for one scan without editing the policy, run `patchscope scan --only credential,private-key` or `patchscope scan --skip test-coverage --skip untracked-todo`. Both options take rule IDs separated by commas and can be repeated. `--only` turns off every other rule and runs the named ones even when the policy sets them to `off`. `--skip` turns off the named rules, and wins when a rule is in both lists. Severity overrides and suppressions from the policy still apply. The chosen rules apply to every output format and to `--fail-on`, and JSON, Markdown and SARIF reports list the rest as disabled. An unknown rule ID ends the scan with exit code 1. Use `--only-rule` as an alias for `--only` and `--ignore-rule` for `--skip`. Repeated flags and their aliases combine.

The default scan compares tracked working-tree content to `HEAD`. Stage a new file to include it. `--staged` (or its alias `--diff-staged`) compares the index to `HEAD`, and `--unstaged` compares the working tree to the index. An explicit Git revision or range also works, such as `patchscope scan origin/main...HEAD`. Add `--ci` for complete, colorless terminal output or `--interactive` to inspect findings by number.

`patchscope --watch` keeps running and reviews the unstaged diff again when a file changes. It prints a report only when the result differs and stops with Ctrl+C. Changes inside `.git/` do not start a review, so after `git add` the report is updated with the next file change.

`patchscope hook install` writes a pre-commit hook that runs `patchscope scan --staged --fail-on high`, so a commit stops on a high or critical finding (exit code 2) or an analysis error (exit code 1). The hook runs the CLI that installed it without network access. Install it again after that copy moves or its npx cache is cleared. An existing hook is kept unless you pass `--force`. If `core.hooksPath` points to another directory, as with Husky, the command changes nothing and prints the line to add there. `patchscope hook uninstall` removes only a hook that PatchScope installed. Use `git commit --no-verify` to skip the check once.

On a CLI version that supports it, `patchscope scan --format github --fail-on high` emits native workflow annotations (`--format annotations` is an alias) and applies the usual exit codes. `--quiet` (`-q`) prints only findings to stdout in terminal mode and keeps report warnings on stderr. GitHub annotation output already contains only findings and warnings.

`--format junit` writes JUnit XML for the test dashboards of Jenkins, GitLab, Azure Pipelines and similar tools. Each finding is a failed test case with its location, severity, reason and suggested action. A suppressed finding is a skipped test case, and a scan without findings has one passing test case. The exit code still depends only on `--fail-on`, so without it the job passes while the dashboard shows the findings. Like `--format github`, it needs a CLI version that supports it.

`--format csv` writes one RFC 4180 row per finding with the columns `severity,rule_id,file,line,message`, for spreadsheets and metrics dashboards. Suppressed findings are left out, a scan without findings writes only the header, report warnings go to stderr, and a cell that would start with `=`, `+`, `-` or `@` gets a leading `'` so a spreadsheet does not run it as a formula.

`--format ndjson` writes one compact JSON object per active finding, using the same fields as each item in the JSON report’s `findings` array. A scan without findings writes nothing to stdout. Report warnings go to stderr. From this checkout, run `node bin/patchscope.js scan --base main --format ndjson` to feed findings into a line-oriented pipeline.

`--copy` also copies the Markdown report to the clipboard, ready to paste into a pull request description. It uses `pbcopy` on macOS, `clip.exe` on Windows, and `wl-copy`, `xclip` or `xsel` on Linux. The normal output and the exit code stay the same. If no clipboard command works, a notice goes to stderr.

Exit codes are **0** for a completed scan below the threshold, **1** for input or analysis errors, and **2** when an active finding meets the threshold. The CLI writes the report before exiting with code 2. Existing `--json`, `--markdown`, and `--format terminal` aliases continue to work. `info` in older policies maps to `low`. JSON report version 2 emits `low` and `critical` as severity keys.

Local Git, patch-file, stdin, and `--demo` scans work without network access once PatchScope is installed. The optional `--pr` and `--repo owner/repo` inputs download public diffs from GitHub.

Once an npm release includes the demo flag, use `npx --yes patchscope --demo` to try the same sample without a checkout. Offline use requires PatchScope to be installed or cached first.

### Privacy and limits

Local analysis has no telemetry. An explicit `--cache` stores the last report in the user cache directory and refreshes it during a cached scan once it is 24 hours old. `init` creates a workflow and policy. `hook install` writes one file in the repository’s Git hooks directory. Review file names, paths and suppression reasons before sharing reports. Only use trusted Git metadata. For an untrusted checkout, supply a saved patch or stdin instead. Analysis accepts UTF-8 text up to 2,000,000 bytes, 60,000 lines and 500 file sections. A single line is limited to 65,536 UTF-16 code units and a path to 4,096. Combined finding paths are limited to 4,000,000 UTF-16 code units. JSON policies are limited to 256,000 bytes. The preview renders at most 1,500 rows at a time. Binary markers require manual inspection. These heuristics cannot replace a test runner, SAST or a security audit.

| Action mode | Minimum GitHub token permissions |
| --- | --- |
| Explicit diff and policy already available | None |
| PR and base policy on GitHub.com | contents read, pull-requests read |
| PR with comment | contents read, pull-requests write |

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

The current source accepts an optional `$schema` field for IDE autocomplete and validation. Older releases can continue using the policy above. PatchScope treats the field as editor metadata and analyzes policies offline.

~~~json
{
  "$schema": "https://raw.githubusercontent.com/brunnojob/patchscope/main/schemas/patchscoperc.schema.json"
}
~~~

An entry ending in `/` matches descendants. Other entries match exactly. HTTP route checks inspect visible Express-style and Python route declarations and OpenAPI YAML route or method declarations. Use `criticalPaths` for changes inside an implementation or in other frameworks. Set a rule to `critical`, `high`, `medium`, `low`, or `off`. A suppression requires a rule, exact path, and reason. An optional `line` restricts it to a new-file line. Suppressed findings remain visible in exported reports and do not count toward the threshold.

To allow inline suppressions, list the eligible rule IDs in `inlineSuppressions`
in the repository policy. GitHub PR scans read that policy from the base commit.
A directive needs a same-line comment such as `// patchscope-ignore debug-leftover -- Intentional startup log`,
`# patchscope-ignore world-writable -- Disposable fixture`, or an HTML comment
with the same directive and reason. List multiple enabled rule IDs with spaces
or commas. Reports retain the suppressed prompts and a count, and omit the
comment text. Inline suppression is disabled by default.

Use `--summary-only` for severity totals and the three riskiest files. This
view requires terminal table output and supports `NO_COLOR` and `--ci`.

Use `--max-findings N` to show the N highest-severity findings in the terminal.
Set N to zero to hide all finding rows. The table shows how many were omitted.
Explicit report formats such as `--json` and the `--fail-on` threshold still
use all findings.

## GitHub Action

Run `patchscope init` from the target repository and commit the generated files. Init preserves any existing workflow or configuration. For an immutable setup, run `patchscope init --action-ref <40-character-reviewed-commit-sha>`. The generated workflow pins a reviewed Action commit by default. Review the pin before enabling write permissions.

The generated workflow reads the pull request diff from GitHub and loads configuration from the PR’s base commit. It uses the built-in workflow token with `contents: read` and `pull-requests: write`. Fork PRs use the same workflow without checking out or running their code. PatchScope updates its own comment, writes a job summary, and fails at `high` or above by default. [Action inputs, outputs, and security details](docs/github-action.md) To get findings as code scanning alerts, use the [SARIF upload workflow](examples/workflows/code-scanning.yml).

For other CI providers, see [GitLab CI YAML](examples/workflows/.gitlab-ci.yml), [Bitbucket Pipelines YAML](examples/workflows/bitbucket-pipelines.yml), [GitLab CI & Bitbucket Pipelines guide](docs/ci-integrations.md), [Azure Pipelines](examples/workflows/azure-pipelines.yml), [CircleCI](examples/workflows/.circleci/config.yml), and [Jenkins](examples/workflows/Jenkinsfile).

## Offline Workbench

Open the [Workbench](https://brunnojob.github.io/patchscope/). Paste a unified diff or drop a `.diff` or `.patch` file onto the page. Inspect findings by severity, rule ID and file, or search them by file name, keyword or rule ID, then download Markdown, JSON, SARIF, or HTML. Analysis, configuration, and export run in the browser. The HTML file is a single page with inline styles for light and dark themes, no scripts and no external assets, so it opens offline and can be attached to a ticket. The page holds the patch in memory until you clear it or close the page.

Use your browser’s Print or Save as PDF command to save the visible Workbench findings and recommendations. The print layout omits the patch explorer.

**Copy share link** puts the current review into the address after `#review=`. Browsers do not send that part to a server. The link contains the findings, file names and suppression reasons, not the diff, and anyone who has it can read them. Opening it restores the same review in the Workbench. When the link would be longer than 8,000 characters, the Workbench says so and copies nothing. Share the Markdown or JSON report instead.

On the first visit, the service worker caches the static app for later offline reloads. To start entirely offline, use a local checkout and run `npm run dev`, then open the displayed localhost address. The development server serves static files and has no analysis endpoint.

When review results are open and focus is outside text inputs, press `j` or `k` to jump between findings, `/` to focus the search box, and `Esc` to reset active filters. Each rule group also has a **Copy checklist** button to copy just that category as a GitHub PR checklist.

## Rules

Run `patchscope --list-rules` to print every rule ID with its default severity and a short description. Add `--format json` for the same list as JSON. The command needs no repository or diff. Pass these IDs to `--only` or `--skip` to choose the rules of one scan.

| Rule ID | Default severity | Signal |
| --- | --- | --- |
| `private-key` | Critical | Added PEM, OpenSSH, or PGP private-key header |
| `credential` | High | Known token formats, credential-bearing URLs, suspicious literals, or a hardcoded or empty signing key in a same-line `jwt.sign(...)` or `jwt.verify(...)` call, including a literal `\|\|`/`??` fallback |
| `workflow-privilege` | Medium or high | Added privileged PR trigger, `write-all`, untrusted head checkout, or visible execution under `pull_request_target` |
| `workflow-secret` | High | GitHub secret expression interpolated directly into a workflow `run` script |
| `workflow-script-injection` | High | Event field that outsiders can write, such as `${{ github.event.issue.title }}` or `${{ github.head_ref }}`, interpolated directly into a workflow `run` script. See the `workflow-script-injection` note below. |
| `graphql-debug` | Low or medium | Added GraphQL introspection, Playground or GraphiQL setting enabled in source/config, dotenv, Compose or Kubernetes environment settings outside test/dev-only files (medium in production config paths) |
| `ci-check-removed` | Medium | Recognized test, lint, typecheck or security scan step, such as `npm test`, `pytest`, `go test`, `cargo test`, CodeQL or PatchScope, removed from a workflow without visible replacement. See the `ci-check-removed` note below. |
| `unpinned-action` | Medium | Added or changed workflow step `uses` reference not pinned to a full 40-character commit SHA |
| `dockerfile-root-user`, `dockerfile-latest-tag` | Medium | Added `USER root` or `FROM <image>:latest` in a `Dockerfile*` |
| `install-script` | Medium | Added or changed `preinstall`, `install`, `postinstall` or `prepare` command in the `scripts` object of a `package.json` file |
| `sensitive-log` | Medium | Added `console.*`, `logger.*` or `logging.*` call that prints a variable or header named like a password, secret, token, API key, authorization or cookie, in JavaScript, TypeScript or Python |
| `unpinned-dependency` | Medium | Added npm, pip or Go dependency declaration or workflow install command that uses a floating version or no version |
| `world-writable` | Medium | Added `chmod 777`, `chmod 0777`, `chmod 0666`, `chmod a+rwx`, or `chmod ugo+rwx` in a `*.sh` or `*.bash` script, `Dockerfile*`, or workflow, including through `find -exec` or `xargs`, or an added `0o777`, `0o666`, `0777` or `0666` permission literal in application code |
| `pipe-to-shell` | Medium | Added `curl` or `wget` download piped into a shell (`curl -fsSL URL \| sh`), or run with `sh -c "$(curl ...)"` or `bash <(curl ...)`, in a `*.sh` or `*.bash` script, `Dockerfile*`, or workflow. See the `pipe-to-shell` note below. |
| `localhost-config` | Medium | Added `localhost`, `127.0.0.1`, or `0.0.0.0` URL, service host, or nginx upstream in production or deployment config such as `.env.prod*`, `docker-compose.prod*`, `nginx*.conf`, and CI deploy configs (test and development files, README docs, bind addresses, and Docker health checks are excluded) |
| `kubernetes-privileged` | Medium or high | Added `privileged: true`, `hostNetwork: true`, or `hostPID: true` (high), or `allowPrivilegeEscalation: true` or `runAsUser: 0` (medium), in a Kubernetes manifest or Helm template. See the `kubernetes-privileged` note below. |
| `kubernetes-resource-limits` | Medium | Added Kubernetes container with an `image` and no `resources.limits`, added `resources: {}` or `limits: {}`, or removed a `limits` block. See the `kubernetes-resource-limits` note below. |
| `cloud-exposure` | High or critical | Added security group ingress from `0.0.0.0/0` or `::/0` on SSH, RDP, PostgreSQL, MySQL, MongoDB or Redis ports, an IAM `Allow` with `Action: "*"` or `Resource: "*"`, or Terraform storage with a public ACL or encryption turned off (critical for all ports, for every action on every resource, or for `public-read-write`). See the `cloud-exposure` note below. |
| `deleted-tests`, `test-scope` | Medium | Removed test file, added skip or focus marker, or removed assertions without a replacement in the same hunk |
| `lockfile` | Medium | Same-directory dependency manifest and lockfile changes diverge in either direction |
| `critical-file`, `critical-route` | Medium, high | Dockerfiles, CODEOWNERS, built-in or configured paths, and configured HTTP route declarations |
| `environment` | High or low | Environment file changes, with low severity for example, sample, and template files |
| `gitignore-secret` | High | Removed `.gitignore` pattern for `.env` files, private keys or credentials, with no other pattern in the patch that covers them. See the `gitignore-secret` note below. |
| `local-data-file` | Medium or high | Added database, dump or backup file, such as `*.sqlite`, `*.db`, `*.sql.gz`, `*.dump` or `*.bak` (medium), or key store or credential file, such as `*.p12`, `*.jks`, `*.pem`, `id_rsa` or `credentials.json` (high). See the `local-data-file` note below. |
| `security-headers` | Medium | Added Helmet option that turns off a security header, such as `contentSecurityPolicy: false` or `frameguard: false`, or removed `helmet(...)` middleware. See the `security-headers` note below. |
| `csrf-disabled` | Medium | Added `csrf: false`, `WTF_CSRF_ENABLED = False`, `@csrf_exempt`, `skip_before_action :verify_authenticity_token`, or Spring `.csrf().disable()`, or removed `protect_from_forgery` / `CsrfViewMiddleware`. See the `csrf-disabled` note below. |
| `breaking-signature`, `breaking-route`, `breaking-schema` | High | Visible change to a public callable, HTTP route, or GraphQL or OpenAPI schema |
| `destructive-sql`, `tls` | High | Destructive SQL (`DROP`, `TRUNCATE`, or `DELETE` and `UPDATE` without `WHERE`) or disabled certificate verification (`rejectUnauthorized: false`, `verify=False`, `NODE_TLS_REJECT_UNAUTHORIZED=0`, `InsecureSkipVerify: true`, `curl -k`, `curl --insecure`, `wget --no-check-certificate`) |
| `permissive-cors` | Medium or high | Added wildcard CORS header or origin (`Access-Control-Allow-Origin: *`, `origin: '*'`, `allow_origins=["*"]`), or reflected `origin: true` paired with `credentials: true` (high severity when paired with credentials) |
| `insecure-cookie` | Medium | Added `res.cookie(...)`, `set_cookie(...)` or `Set-Cookie` configuration that disables `httpOnly` or `secure`, or sets `sameSite: 'none'` without `secure: true`. See the `insecure-cookie` note below. |
| `sql-injection` | Medium | Added SQL statement built with an interpolated template literal, a formatted Python string or `+` concatenation. See the `sql-injection` note below. |
| `path-traversal` | Medium | Added file operation, such as `fs.readFile`, `res.sendFile` or Python `open`, on a path built from request data. See the `path-traversal` note below. |
| `regex-backtracking` | Medium | Added JavaScript, TypeScript or Python regular expression with nested quantifiers that can match one text in many ways, such as `(a+)+`. See the `regex-backtracking` note below. |
| `ssrf` | Medium | Added outbound HTTP call, such as `fetch`, `axios.get` or `requests.get`, to a URL taken from request data. See the `ssrf` note below. |
| `open-redirect` | Medium | Added redirect, such as `res.redirect`, Flask or Django `redirect` or `RedirectResponse`, or `Location` header whose target is taken from request data. See the `open-redirect` note below. |
| `shell-injection` | Medium | Added Python, Go or JavaScript shell command, such as `subprocess.run(..., shell=True)`, `os.system`, `exec.Command("sh", "-c", ...)` or `execSync` with a template, built from inserted values. See the `shell-injection` note below. |
| `route-guard-removed` | Medium | Removed authentication, authorization or rate-limit middleware, such as `requireAuth` or `rateLimit(...)`, from an Express or Fastify route, router or hook, with no similar middleware in its place. See the `route-guard-removed` note below. |
| `unsafe-deserialization` | Medium | Added Python `pickle.load`, `pickle.loads`, or `yaml.load` without `SafeLoader`, or PHP `unserialize()` without `allowed_classes`. See the `unsafe-deserialization` note below. |
| `xxe` | Medium | Added an explicit XML parser option that permits DTDs or external entities in JavaScript, TypeScript, Python, or Java. See the `xxe` note below. |
| `weak-crypto` | Medium | Added `createHash('md5')`, `createHash('sha1')`, `subtle.digest('SHA-1', ...)`, `hashlib.md5`, `hashlib.sha1` or `hashlib.new('md5'\|'sha1')`, `crypto.createCipher` or `crypto.createDecipher`, or `Math.random()` on a line that names a token, password, session or secret. See the `weak-crypto` note below. |
| `unsafe-html` | Medium | Added raw HTML sink (`dangerouslySetInnerHTML`, `v-html`, `{@html}`, `innerHTML =`, `outerHTML =`, `document.write()`). See the `unsafe-html` note below. |
| `prototype-pollution` | Medium | Added write to `__proto__` or `constructor.prototype`, or `Object.assign(target, req.body)`, `_.set(target, req.body.path, ...)` and deep merge of `req.body`, `req.query` or `req.params`. See the `prototype-pollution` note below. |
| `mobile-config` | Medium or high | Added `android:debuggable="true"` or `android:usesCleartextTraffic="true"` in an `AndroidManifest.xml`, the matching Gradle settings, or `NSAllowsArbitraryLoads` set to `true` in an `Info.plist` (high severity for a debuggable build). See the `mobile-config` note below. |
| `dynamic-code`, `large-file`, `branch-complexity` | Medium | Dynamic code or shell execution, large file change, or increased branching. See the `dynamic-code` note below. |
| `untracked-todo` | Low | Added TODO, FIXME or HACK in a comment outside docs and fixtures. Link an issue on the same line (`#123` or `PROJ-45`). Depending on the file type, this line-based check recognizes `//`, `#`, `--`, `/*`, leading `*` and `<!--` and cannot follow multi-line strings or tickets on another line. |
| `debug-leftover` | Low | Added `debugger;` or `console.log(` in JavaScript/TypeScript, `pdb.set_trace()` or `breakpoint()` in `.py`, or `binding.pry` in `.rb`. Checks single lines outside tests and `bin/`. Aliases and multiline strings can be misclassified. |
| `linter-suppression` | Low | Added `@ts-ignore`, `@ts-nocheck`, `eslint-disable`, `eslint-disable-line`, `eslint-disable-next-line`, `# noqa` or `# type: ignore` with nothing after the directive. The line-based check recognizes JavaScript/TypeScript directives in JS, TS, Vue and Svelte files, and Python directives in `.py` and `.pyi`. A rule list or a reason is accepted. A closing `*/` alone is not a reason. |
| `private-ip` | Low | Added private IPv4 address (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) in a `.env` file, production or deployment config, or a config file under `config/`, `deploy/`, `infra/`, `k8s/`, `helm/` or `terraform/` (tests, docs, fixtures, example and development files, CIDR ranges, comments and lines marked as examples are excluded) |
| `binary` | Low or medium | Changed or newly added binary file (medium when a binary patch shows that the added file is larger than 1 MB) |
| `workflow`, `test-coverage` | Low | Diff material or context that warrants a separate check |

The engine uses unified-diff context. Workspace lockfiles, hidden CI steps, incomplete hunks, and binary files can require manual review. Use the findings to prioritize review and testing. [Security policy](SECURITY.md)

The `ci-check-removed` rule compares the recognized commands and actions on the removed and added lines of each file in `.github/workflows/`, and reports a kind of check once per file when more are removed than added. It stays quiet when another tool of the same kind takes the place in that file, or when the same tool is added to another workflow or composite action in the patch. It names the tool but no other text from the patch. It goes by the names of commands, scripts and actions. Checks behind a custom script, `docker run` or a matrix value, inside a quoted `bash -c` string, or in an unfamiliar tool are not recognized, so replacing `npm test` with `./ci.sh` is reported. A Gradle or Maven build counts as a test run unless it skips the tests. A script line is read only when its `run:` line is in the same hunk. When a matrix gets a new key, such as `os`, fewer steps of the same tool are not reported. A workflow that is renamed so that it no longer runs, or a step that stays but no longer fails the job, for example with `if: false` or `continue-on-error: true`, can require manual review.

The `workflow-script-injection` rule reads the `run` steps in `.github/workflows/` and reports the first match per file. It looks for the titles and bodies of issues, pull requests and discussions, comment and review bodies, commit messages and author fields, wiki page names, and pull request branch names such as `github.head_ref`. It skips values passed through `env`, shell comments, and expressions that only test a field, such as `github.head_ref == 'main'` or `contains(...)`. When `workflow-privilege` already reports the same step, it does not repeat it. It misses expressions split over several lines, whole objects such as `toJSON(github.event)`, outputs and variables that hold event text, the `script` input of `actions/github-script`, and composite actions.

The `install-script` rule reports the first matching hook per file outside tests, docs and fixtures. It needs the opening `scripts` object in the same hunk. Missing context can hide a hook or make a nested `scripts` object look like a top-level one. The rule does not run or print the command.

The `sensitive-log` rule reports the first match per file outside tests, docs and fixtures. It goes by name and reads one line at a time, so it misses calls whose arguments start on the next line, other logger names, renamed variables and whole objects such as `req.headers`. It skips message text and values passed through another call, such as `redact(token)`. On very long lines it reads the first 50 logging calls and skips interpolated values over 200 characters.

The `credential` rule reads the password in PostgreSQL, MySQL, MariaDB, MongoDB, Redis and SQL Server URLs, also with an empty user (`redis://:password@host`) or a driver (`postgresql+psycopg2://`). It skips variables and template expressions in the password position, and placeholders such as `password` or `changeme`. A URL split over several strings or lines needs manual review.

The `dynamic-code` rule flags added `eval` and `exec` calls. In JavaScript and TypeScript it also checks `new Function`, `shell: true`, interpolated `execSync` templates, and `setTimeout` or `setInterval` calls, bare or on `window`, `globalThis` or `self`, whose first argument is a string or template. It skips tests, docs and fixtures and ignores same-line JavaScript comments and quoted examples. Multiline syntax and aliases can require manual review.

The `sql-injection` rule checks template literals in JavaScript and TypeScript, f-strings, `%` and `.format()` in Python, and `+` concatenation in those files and in Python, Ruby, Go, Java, Kotlin, C#, Scala and Swift. It skips tests, docs and fixtures, tagged templates such as `` sql`...` ``, generated placeholders, numbers, conversions such as `Number(id)` and `CONSTANT_CASE` names, including `Tables.USERS`. In Python it also skips `self.TABLE`, `__tablename__`, number formats such as `%d` or `{limit:d}`, and a choice between two literals. An uppercase field of a variable, such as `user.ID`, is reported. It reads one line at a time and cannot tell whether a value was validated. Statements split across lines, a string that is formatted on a later line, and string formatting in other languages can require manual review.

The `destructive-sql` rule looks for `DROP TABLE`, `DROP DATABASE`, `DROP SCHEMA`, `DROP COLUMN` and `TRUNCATE`, and skips comments in `.sql` files. A column dropped without the word `COLUMN`, as in `ALTER TABLE users DROP email`, counts too. It also reports `DELETE FROM` and `UPDATE` without a `WHERE` clause: in `.sql` files when the diff shows the whole statement, and in the languages of the `sql-injection` rule when one string on one line holds it. That second check skips tests, docs and fixtures, and statements with a `JOIN`. Statements inside function bodies, after a `WITH` clause, or written with a query builder such as Knex `dropTable()` can require manual review.

The `unsafe-html` rule reads JavaScript, TypeScript, Vue, Svelte and HTML files outside tests, docs and fixtures. It skips fixed strings and values that are one call to `DOMPurify.sanitize`, `sanitizeHtml`, `sanitizeHTML`, `xss` or `filterXSS`. It reads one line at a time: a value that was sanitized earlier or by another helper is still reported, and it cannot tell whether a sanitizer is configured safely. `insertAdjacentHTML` and other sinks can require manual review.

The `prototype-pollution` rule reads JavaScript and TypeScript files outside tests, docs and fixtures. It flags an assignment to `.__proto__`, `["__proto__"]` or `constructor.prototype` (including a property below them), `Object.assign(target, ...)` (skipping `Object.create(null)` targets) that reads `req`, `request` or `ctx` `.body`, `.query` or `.params`, `_.set` / `_.setWith` with a request-derived path argument, and a call to `merge`, `mergeWith`, `deepMerge`, `deepmerge`, `mergeDeep`, `defaultsDeep` or `deepExtend` with such a value on the same line. It ignores comments and strings, reads, `{ __proto__: null }`, `Foo.prototype.constructor = Foo`, and `_.set` with a literal path. It reads one line at a time and only knows the names `req`, `request` and `ctx`: data that reaches a merge through another variable, a spread, or a call split over several lines is not reported, and a legitimate prototype assignment is reported. `.vue`, `.svelte` and `.html` files are not read, `??=`, `||=` and computed keys are not recognized, and only `req`, `request` or `ctx` passed directly as an argument counts, not a value under a key. It does not prove a change is vulnerable; check whether the keys `__proto__`, `constructor` and `prototype` are rejected.

The `mobile-config` rule reads `AndroidManifest.xml`, `*.gradle`, `*.gradle.kts` and `*Info*.plist` files outside tests, docs and fixtures. It skips debug source sets such as `src/debug/` and Gradle blocks named after a debug build type. In Gradle it looks for `debuggable true`, `isDebuggable = true` and a `usesCleartextTraffic` manifest placeholder set to `true`. A block that opens outside the visible diff cannot be recognized, so a setting for the debug build type can be reported there. Values held in variables or resources, network security config files and generated projects such as Expo `app.json` can require manual review.

The `tls` rule skips documentation and test fixtures. The Go check matches literal true settings in Go files. Executable tests and examples are checked. The curl and wget checks recognize flags on simple command lines, including clustered curl short flags. Shell expansions, multiline commands, and unfamiliar option syntax can require manual review.

The `world-writable` rule reads simple command lines in `*.sh` and `*.bash` scripts, `Dockerfile*` and workflows, and literal modes such as `0o777` or `0666` in mode assignments and common file operations in application code. The source check excludes tests, documentation and fixtures. It skips sticky modes such as `1777` and permission literals in comments. Modes held in variables and commands nested in `sh -c` can require manual review.

The `pipe-to-shell` rule reads simple command lines in `*.sh` and `*.bash` scripts, `Dockerfile*` and workflows outside documentation and fixtures. It flags `curl` or `wget` output piped into `sh`, `bash`, `dash`, `zsh` or `ksh`, also through `sudo`, `env` or another command such as `tee` in the same pipeline, and a shell that runs `$(curl ...)`, a backquoted download or `<(curl ...)`. Saving the download to a file and running it later is not flagged, so verify the checksum in between. Commands split across continuation lines, downloads stored in a variable first, and other interpreters such as `python3 -` can require manual review.

The `private-ip` rule reads added lines in `.env` files, the production and deployment configs that `localhost-config` reads, and `.yaml`, `.yml`, `.json`, `.toml`, `.ini`, `.cfg`, `.conf`, `.properties`, `.tf`, `.tfvars` and `.hcl` files under `config/`, `configs/`, `deploy/`, `deployment/`, `infra/`, `k8s/`, `kubernetes/`, `helm/`, `charts/`, `terraform/` and `ansible/`. It skips tests, documentation, fixtures, `examples/`, and file names marked as example, sample, template, dist, dev, development, local, test or override. A line with a CIDR suffix such as `10.0.0.0/16` describes a network and is not reported, and neither is a line that mentions example, sample, placeholder, dummy or e.g. The report names the private range but not the address. It does not read internal host names, IPv6 unique local addresses, or addresses built from variables, and a configuration file outside those folders, such as `settings.yml` at the root, is not read.

The `kubernetes-privileged` rule reads added lines outside tests, documentation and fixtures in `.yaml` and `.yml` files under Kubernetes, Helm, manifest, kustomize, overlay, template, deployment or infrastructure paths, files named after workload kinds, and YAML files whose visible lines show a workload `apiVersion` and `kind`. Docker Compose files and Helm `values` files are skipped. It reads one line at a time: Helm expressions, anchors, aliases and keys inside block scalars can require manual review.

The `kubernetes-resource-limits` rule reads the same Kubernetes workload manifests as `kubernetes-privileged` outside tests, documentation and fixtures. It flags an added container definition (`containers` or `initContainers`) that specifies an `image` and completes without a non-empty `resources.limits` block, an added `resources: {}` or `limits: {}` line in visible workload context, or a removed `limits:` block with no replacement added in the same patch. Containers whose `resources` block uses a Helm template expression (`{{ ... }}`), routine image bumps in existing containers, and partial hunks where a container continues past the diff are skipped. Namespace `LimitRange` defaults, Kustomize overlays and YAML anchors can require manual review.

The `cloud-exposure` rule reads `.tf`, `.json`, `.yaml`, `.yml` and `.template` files outside tests, docs and fixtures, without cloud SDKs or API calls. It reads Terraform blocks, `jsonencode` and heredoc policies, CloudFormation resources and IAM policy documents, and reports at most one security group rule, one policy statement, one public ACL and one storage block without encryption per file. In `.tf` files it reports `acl` set to `"public-read"` or `"public-read-write"`, and `encrypted`, `storage_encrypted` or `at_rest_encryption_enabled` set to `false`. `Resource: "*"` alone is accepted in a statement with a `Principal`, where it means the attached resource, and next to `Describe` and `List` actions. Only values in the visible diff are compared: variables, functions, flow-style YAML mappings and other providers' firewall resources can require manual review. When the start of a rule is outside the diff, its direction is unknown and an outbound rule can be reported.

For a newly added binary file, the `binary` rule suggests `.gitignore` or Git LFS. The size is only known from a binary patch (`git diff --binary`); the usual `Binary files … differ` line has none. A newly added text file larger than 1 MB is reported by `large-file` with the same advice.

The `permissive-cors` rule skips tests, documentation, and fixtures. It pairs origins with credentials within the same visible configuration block and eight lines of diff context. Dynamically computed origins and policies split across hunks can require manual review.

The `path-traversal` rule reads JavaScript, TypeScript and Python files outside tests, docs and fixtures. It flags added lines in which the path argument of a file operation contains `req.params`, `req.query` or `req.body`, or the Flask, Django and Starlette equivalents. A path wrapped in `basename()` or `secure_filename()`, and `res.sendFile` or `res.download` with a `root` option, are not flagged. It reads one line at a time: a request value stored in a variable first is missed, and a base-directory check on another line is not seen, so context determines whether a finding is unsafe.

The `regex-backtracking` rule reads JavaScript, TypeScript and Python files outside tests, docs and fixtures. It reads one line at a time, checks added regex literals, `RegExp(...)` calls, and Python `re` or `regex` calls (`compile`, `match`, `search`, `fullmatch`, `findall`, `finditer`, `sub`, `subn`, `split`) whose pattern argument is a string without inserted values, and never compiles or runs the pattern. A group that can repeat five times or more is flagged when it contains another quantifier and two different ways through it match the same text, as in `(a+)+`, `(.*a){10}` or `(\w+\s?)*`. Groups with a clear separator, such as `(?:,\d+)*` and `(?:\d{1,3}\.)+`, are not flagged. Overlapping alternatives without an inner quantifier, such as `(a|a)*`, slow sequences such as `\s*\s*$`, groups that contain lookarounds, `^`, `$`, `\b` or backreferences, letters that only overlap through the `i` flag, very large patterns, and patterns joined from several strings or variables can require manual review. A flagged pattern is only slow when the text after the group does not match, so context determines whether a finding is unsafe.

The `ssrf` rule reads JavaScript, TypeScript and Python files outside tests, docs and fixtures. It flags added
`fetch`, `axios`, `got`, `superagent`, `needle`, `undici`, `http`/`https`, `requests`, `httpx` and `urlopen` calls
whose URL contains `req.params`, `req.query` or `req.body`, or the Flask, Django and Starlette equivalents. A URL that
starts with a fixed host and path, or a value wrapped in `encodeURIComponent()` or `quote_plus()`, is skipped.
Custom validators and lookups still need review. It reads one line at a time: a request value stored in a variable first is missed, and an allowlist check on
another line is not seen, so context determines whether a finding is unsafe.

The `open-redirect` rule reads JavaScript, TypeScript and Python files outside tests, docs and fixtures. It flags added `res.redirect`, `reply.redirect`, `ctx.redirect` and `res.location` calls, `Location` headers set with `setHeader`, `set`, `header`, `append` or `writeHead`, and Flask, Django and Starlette `redirect`, `HttpResponseRedirect`, `HttpResponsePermanentRedirect` and `RedirectResponse` calls whose target contains `req.params`, `req.query` or `req.body`, or the Flask, Django and Starlette equivalents. A target that starts with a fixed host and path, or with a path such as `/search?q=`, is skipped, as are values wrapped in `encodeURIComponent()` or `quote_plus()` and URLs built with `url_for()` or `reverse()`. A bare `/` prefix is still flagged, because browsers read `//host` and `/\host` as another site. Custom validators still need review. It reads one line at a time: a request value stored in a variable first is missed, a check on another line is not seen, and Django's `response["Location"] = ...` assignment is not read, so context determines whether a finding is unsafe.

The `shell-injection` rule reads Python, Go and JavaScript and TypeScript files outside tests, docs and fixtures. It flags `os.system`, `os.popen`, `subprocess.getoutput`, `subprocess` calls with `shell=True`, and `exec.Command` or `exec.CommandContext` that start a shell with `-c`, when the command contains an f-string value, `%`, `.format()`, `fmt.Sprintf` or `+` concatenation. In JavaScript and TypeScript it flags `exec` and `execSync` on `child_process` (or `cp`), and bare `exec` or `execSync` calls, when the command contains a `${...}` template value or `+` concatenation. Literals, recognized number conversions and values wrapped in `shlex.quote()` are skipped. Names alone do not establish whether a value is constant or quoted. It reads one line at a time, so calls split over lines, commands built in a variable first, renamed imports and functions imported by name can require manual review, and `spawn` or `execFile` with `shell: true` is covered by `dynamic-code`.

The `route-guard-removed` rule reads JavaScript and TypeScript files outside tests, docs and fixtures. It compares each route before and after the patch and reports removed middleware whose name looks like an authentication or authorization check (`requireAuth`, `isAuthenticated`, `verifyToken`, `passport.authenticate(...)`, `checkRole(...)`) or a rate limit (`rateLimit(...)`, `loginLimiter`). It knows Express route methods, `use`, `all` and `route(...).get(...)`, and Fastify route options, `addHook` and `register`. It stays quiet when the guard is reformatted, replaced by another recognized one, or moved to a `use`, `all` or hook that covers the route, and when the whole route or router is removed. It reports one finding of each kind per file. It goes by names: a guard with another name (`gate`) and checks in handlers (unless the patch adds one there), NestJS decorators or Next.js middleware are not recognized, and a guard that moves into a named list (`...guards`) or is replaced by one with an unknown name is reported. It does not check the order or the arguments of middleware, or edits to a list of middleware that routes use by name. A guard that moves from a router to its routes is compared with the routes in the diff only. A call that starts outside the visible diff, or a guard that moves to a router in another file, can require manual review.

The `insecure-cookie` rule reads JavaScript and TypeScript files outside tests, docs and fixtures. It flags added `res.cookie(...)` lines with `httpOnly: false`, `secure: false`, or `sameSite: 'none'` without `secure: true`, and `setHeader`, `header`, `append` or `set` calls passing a `Set-Cookie` header with `HttpOnly=false`, `Secure=false`, or `SameSite=None` without `Secure`. In Python files outside tests, docs and fixtures it flags the same problems in `set_cookie(...)` keyword arguments, such as `httponly=False`, `secure=False` or `samesite="None"` without `secure=True`, and in `Set-Cookie` header literals that are assigned, set in a dictionary or passed to `append`, `set` or `add`. It ignores comments and quoted examples, reads one line at a time, and does not see options or header values split across lines. Cookies configured through other helpers, other file types, and option values held in variables can require manual review.

The `unsafe-deserialization` rule reads Python and PHP files outside tests, docs and fixtures. In Python it flags `pickle.load`, `pickle.loads`, `yaml.unsafe_load`, `yaml.full_load`, and `yaml.load` or `yaml.load_all` whose loader argument does not name a loader ending in `SafeLoader` or `BaseLoader`. It ignores comments, strings on one line and `yaml.load` in files that visibly bind `yaml` to a default or safe `ruamel.yaml.YAML` instance. A `yaml.load` call that spans several lines and functions imported by name, such as `from pickle import loads`, can require manual review. Added `eval` and `exec` calls in Python are covered by `dynamic-code`. In PHP it flags `unserialize()` unless the call sets `allowed_classes` to `false` or to a list of classes, or copies a value with `unserialize(serialize($x))`. Methods with that name, such as `$codec->unserialize()`, and wrappers such as `maybe_unserialize()` are not flagged. Options in a variable are reported, and a call that spans several lines can require manual review.

The `xxe` rule checks added XML parser settings in JavaScript, TypeScript, Python, and Java outside tests, docs, and fixtures. It reports permissive options such as `resolveEntities: true` or a Java parser property enabling external entities. Parser defaults and protections configured outside the added line require manual review.

The `gitignore-secret` rule reads `.gitignore` files outside tests, docs and fixtures, and also covers a deleted `.gitignore`. A removed pattern is flagged if it matches a common secret file name, such as `.env`, `*.pem`, `id_rsa` or `credentials.json`, and no added or unchanged line in the patch matches the same name. The rest of the file is not part of a patch, so an equivalent pattern outside the shown context can still be reported. Directory patterns such as `secrets/`, broad patterns such as `*.json`, and added exceptions such as `!.env` can require manual review.

The `local-data-file` rule reads only the name of a newly added file, outside tests, docs and fixtures. It covers `.sqlite`, `.sqlite3`, `.db`, `.db3`, `.dump`, `.bak`, `.sql.gz`, `.sql.bz2`, `.sql.xz` and `.sql.zip`, and the key stores `.p12`, `.pfx`, `.jks`, `.keystore` and `.pem`. It also covers files with exactly these names: `id_rsa`, `id_dsa`, `id_ecdsa`, `id_ed25519` and their `_sk` forms, `credentials.json`, `service-account.json`, `.aws/credentials`, `.netrc`, `.pypirc` and `.htpasswd`. Public keys such as `id_rsa.pub`, names such as `credentials.example.json`, and JSON files in translation or schema folders are not flagged. A `.pem` file is skipped when the patch shows a certificate or public key in it and no private key. Plain `.sql` files are usually migrations and are not flagged. An `.npmrc` file often holds only settings and can require manual review. `.env` files are covered by `environment`, and Terraform state by `critical-file`. For these files the general `binary` prompt is left out unless the file is larger than 1 MB. A database with another extension can require manual review.

The `security-headers` rule reads JavaScript and TypeScript files outside tests, docs and fixtures. It flags added `contentSecurityPolicy`, `frameguard`, `xFrameOptions`, `hsts`, `strictTransportSecurity`, `noSniff`, `xContentTypeOptions`, `xssFilter` and `xXssProtection` options set to `false`, and removed `helmet(...)` calls and Fastify `register(helmet)` lines when no Helmet call is left in the shown lines of the file or added elsewhere in the patch. Comments and strings are ignored. Headers set by a proxy or CDN, options held in variables and quoted option names can require manual review.

The `csrf-disabled` rule reads JavaScript, TypeScript, Python, Ruby, Java and Kotlin files outside tests, docs and fixtures. It flags added `csrf: false`, `csrfProtection: false`, `enableCsrf: false`, `WTF_CSRF_ENABLED = False`, `WTF_CSRF_CHECK_DEFAULT = False`, `@csrf_exempt`, `@csrf.exempt`, `csrf_exempt(...)`, Rails `skip_before_action :verify_authenticity_token`, and Spring Security `.csrf().disable()` / `.csrf(...disable...)`, as well as removed `protect_from_forgery` or `CsrfViewMiddleware` lines with no replacement added in the same patch. It ignores comments and strings and reads one line at a time; multiline configurations or custom CSRF wrappers can require manual review.

The `weak-crypto` rule reads JavaScript, TypeScript and Python files outside tests, docs and fixtures. It flags `createHash` with a literal `md5` or `sha1` name, `subtle.digest` with `SHA-1`, `hashlib.md5`, `hashlib.sha1` and `hashlib.new` with `md5` or `sha1`, and `Math.random()` when the same line has a name containing `token`, `password`, `session` or `secret`. It ignores comments, strings, and `hashlib` calls with `usedforsecurity=False`. It reads one line at a time, so it misses algorithm names held in variables and calls split over lines. `createCipher` and `createDecipher` are flagged on a name ending in `crypto`, directly on `require("crypto")` or `require("node:crypto")`, or without a receiver when the algorithm is a literal string; the `node-forge` method `forge.cipher.createCipher` is not flagged. MD5 or SHA-1 used as a plain checksum or cache key is flagged too, so confirm the purpose before changing it.

## Development

~~~sh
npm run build
npm test
npm run test:package
~~~

Use a minimal synthetic diff for rule changes. To add one, follow [Write your first rule in 10 minutes](docs/writing-a-rule.md). The npm package exports a typed ESM API. [Contribution guide](CONTRIBUTING.md)

For a release, use Node.js 24, merge the version bump, and push an annotated tag matching `package.json`. The release workflow validates, publishes to npm via OIDC, and creates a GitHub Release. Prereleases use the npm `next` tag. [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/)
