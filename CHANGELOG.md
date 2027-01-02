# Changelog

## Unreleased

- `weak-crypto` also reports Python `hashlib.new('md5' | 'sha1')` calls (respecting `usedforsecurity=False`) and JavaScript/TypeScript Web Crypto `subtle.digest('SHA-1', ...)` calls.
- `prototype-pollution` also reports `Object.assign(target, req.body)` with non-empty targets (skipping `Object.create(null)`), Koa `ctx` request values, and `_.set` / `_.setWith` calls with a request-derived path (#300).
- `insecure-cookie` also reports Python `set_cookie(...)` calls and `Set-Cookie` header literals that disable `HttpOnly` or `Secure`, or set `SameSite=None` without `Secure`, for example `response.set_cookie("sid", token, httponly=False)` or `response.headers["Set-Cookie"] = "sid=1; SameSite=None"` (#296).
- `shell-injection` also reports JavaScript and TypeScript `exec` and `execSync` calls whose command contains a `${...}` template value or `+` concatenation, such as `child_process.exec(\`ls ${dir}\`)` or `execSync(\`git checkout ${branch}\`)`.
- Added the configurable `csrf-disabled` review prompt for disabled CSRF protection (`csrf: false`, `WTF_CSRF_ENABLED = False`, `@csrf_exempt`, `skip_before_action :verify_authenticity_token`, Spring `.csrf().disable()`) and removed `protect_from_forgery` / `CsrfViewMiddleware` (#301).
- Added a **Copy comment** button on each Workbench finding card to copy a single finding as a ready-to-paste Markdown PR review comment with severity, rule ID, file/line reference and suggested check (#282).
- Added a clickable severity count summary bar (**All**, **Critical**, **High**, **Medium**, **Low**) to the Workbench that toggles live severity filtering and stays synced with the severity dropdown and filter reset (#283).
- Added `--format annotations` as an alias of `--format github`, which emits `::error` and `::warning` GitHub Actions workflow commands for each finding, so findings appear inline on pull request diffs.
- Added the configurable `workflow-script-injection` review prompt for workflow `run` steps that interpolate event text, such as an issue title, a comment body or `github.head_ref`, directly into the script (#272).
- `weak-crypto` also reports `crypto.createCipher` and `crypto.createDecipher` in JavaScript and TypeScript, which derive the key with unsalted MD5 and were removed in Node.js 22. The `node-forge` method with the same name is not reported (#275).
- Added the configurable `kubernetes-resource-limits` review prompt for Kubernetes containers added without `resources.limits`, empty `resources: {}` or `limits: {}`, or removed `limits` blocks (#228).
- `regex-backtracking` now also checks Python `re` and `regex` calls (`compile`, `match`, `search`, `fullmatch`, `findall`, `finditer`, `sub`, `subn`, `split`), including raw strings, `(?P<name>...)` named groups and `re.DOTALL`/`re.S` (#238).
- `cloud-exposure` also reports Terraform storage that is opened with a `public-read` or `public-read-write` ACL, or that turns off encryption with `encrypted`, `storage_encrypted` or `at_rest_encryption_enabled` (#227).
- `dynamic-code` reports JavaScript and TypeScript `setTimeout` and `setInterval` calls whose first argument is a string or template, which the browser runs as code (#232).
- Added the configurable `private-ip` review prompt for private IPv4 addresses added to `.env` files and production, deployment or infrastructure configuration (#233).
- The Workbench downloads the review as a self-contained HTML file, with escaped report text, light and dark themes, and no scripts or external assets (#243).
- Added the configurable `local-data-file` review prompt for newly added databases, dumps, backups and key stores, such as `app.sqlite3`, `users.sql.gz` or `release.p12` (#234).
- `local-data-file` also reports newly added credential files by name, such as `id_rsa`, `id_ed25519`, `credentials.json`, `.netrc` or `.aws/credentials`, but not public keys or example files (#277).
- Added the configurable `security-headers` review prompt for Helmet options that turn off a security header, such as `contentSecurityPolicy: false`, and for removed Helmet middleware (#236).
- `ci-check-removed` now also reports test and security scan steps removed from a workflow, such as `npm test`, `pytest`, `go test`, `cargo test`, CodeQL and PatchScope, as commands or as `uses` steps. The finding names the tools. A check that moves to another workflow or composite action in the same patch is no longer reported (#235).
- Added the configurable `open-redirect` review prompt for added JavaScript, TypeScript and Python redirects and `Location` headers whose target comes from request input (#190).
- Added the configurable `xxe` review prompt for explicit XML parser settings that permit DTDs or external entities in JavaScript, TypeScript, Python and Java (#192).
- `unsafe-deserialization` also reports PHP `unserialize()` calls that do not limit `allowed_classes` (#274).
- Added the configurable `pipe-to-shell` review prompt for added shell scripts, Dockerfiles and workflows that pipe a `curl` or `wget` download into a shell or run it through `$(...)` or `<(...)`, and made the `tls` rule recognize `wget --no-check-certificate` (#187).
- `destructive-sql` also reports a column dropped without the word `COLUMN`, such as `ALTER TABLE users DROP email` (#229).
- `sql-injection` also reports Python statements built with an f-string, `%` or `.format()`, and strings that stand next to each other. Bound parameters, generated placeholders, constants and number formats stay quiet (#276).
- The `tls` rule reports Go settings that explicitly skip certificate verification (#186).
- An opt-in cache entry older than 24 hours is refreshed on the next cached scan.

- Added the configurable `sensitive-log` review prompt for JavaScript, TypeScript and Python logging calls that print a password, secret, token, API key, authorization or cookie value (#195).
- Added the configurable `route-guard-removed` review prompt for patches that remove authentication or rate-limit middleware, such as `requireAuth` or `rateLimit(...)`, from Express and Fastify routes, routers and hooks (#191).
- Added the configurable `shell-injection` review prompt for Python and Go shell commands built from interpolated or concatenated values (#185).
- Provider-prefix credential detection (`AKIA`, `sk_live_`, `ghp_`, `xoxb-`, ...) now skips documentation placeholder examples such as `AKIAIOSFODNN7EXAMPLE` and `xoxb-XXXX...`, while still reporting a real token that appears on the same line as a placeholder (#189).
- `unpinned-dependency` no longer reports pinned installs because of an option value, for example `pip install -i URL` or `--timeout 100`, or installs of local paths and archives such as `pip install dist/*.whl` and `npm install app.tgz`.
- Added `--format csv` and a `toCsv` export, so that findings can be opened in a spreadsheet (#197).
- Added a **Copy checklist** button next to each Workbench finding rule group (and per-item copy in multi-finding groups) to copy ready-to-paste Markdown PR checklists offline (#201).
- `debug-leftover` now also reports `pdb.set_trace()` and `breakpoint()` in Python and `binding.pry` in Ruby (#193).
- Added `install-script` to prompt review of new or modified npm install hooks in `package.json` (#196).
- Files that Git reports as copied and then edited keep the `copied` status. They counted as renamed, so lines left out of the copy were reported as removed from the original file, for example by `gitignore-secret`, `breaking-signature` and `lockfile`.
- Read complete paths from patches made with Git's `diff.noprefix` setting. Binary and mode-only changes lost the part of the path before a space, and paths in a top-level `a/` or `b/` folder lost that folder.
- `credential` now reports `redis://:password@host` and passwords in `rediss`, `mariadb`, `mssql`, `sqlserver` and `scheme+driver` database URLs. Variables, template expressions and placeholders in the password position are no longer reported (#141).
- Added the configurable `graphql-debug` review prompt for enabled introspection, GraphQL Playground and GraphiQL settings in production and other non-development changes (#137), including snake-case `enable_introspection` properties and multiline Graphene-Django `GraphQLView.as_view` calls.
- Added the configurable `unpinned-dependency` review prompt for floating npm and pip requirements, and unpinned pip, npm and Go install commands in GitHub Actions workflows (#142).
- Added a search box and a rule ID dropdown to the Workbench review prompts. The search matches file names, keywords and rule IDs, works offline, and combines with the severity filter. **Reset filters** clears all three (#147).
- Added `--range BASE..HEAD` (also `BASE...HEAD`) to review a multi-commit branch range, with a clear error for an invalid range (#145).

- Added Workbench keyboard shortcuts: `j` and `k` move through visible review prompts and sync the diff view, `/` focuses the search input when available, and `Esc` resets active filters while ignoring typing inside inputs and textareas (#148).
- Added a configurable `gitignore-secret` review prompt for patches that remove a `.gitignore` pattern for `.env` files, private keys or credentials without a pattern that still covers them (#138).
- Added a configurable `weak-crypto` review prompt for added JavaScript, TypeScript and Python lines that use MD5 or SHA-1, or `Math.random()` for a token, password, session or secret (#132).
- Added a configurable `unsafe-deserialization` review prompt for added Python lines that call `pickle.load`, `pickle.loads`, or `yaml.load` without `SafeLoader` (#139).
- Added a configurable `insecure-cookie` review prompt for `res.cookie` and `Set-Cookie` lines that disable HttpOnly or Secure, or use SameSite=None without Secure.
- Added a configurable `prototype-pollution` review prompt for added JavaScript and TypeScript lines that write `__proto__` or `constructor.prototype`, or merge request data into an object (#131).
- Read patches made with Git's `diff.mnemonicPrefix` setting. Paths such as `i/` and `w/` kept their prefix, so path-based rules missed the files and each file counted as renamed.
- Read patches made with Git's `diff.suppressBlankEmpty` setting. A blank context line without its leading space ended the hunk, so the lines after it were not reviewed.
- Added `--format junit` and a `toJUnit` export, so that CI servers can show findings as failed tests (#146).
- Added `--only` and `--skip` to run or turn off chosen rule IDs for one scan, comma-separated or repeated, in every output format (#144).
- Added a configurable `path-traversal` review prompt for added JavaScript, TypeScript and Python lines that pass request parameters to a file operation (#134).
- Added a configurable `regex-backtracking` review prompt for added JavaScript and TypeScript regular expressions with nested quantifiers, such as `(a+)+`, that can take exponential time (#135).
- Read complete paths of renamed and edited files from patches made with Git's `diff.noprefix` setting or custom prefixes. A rename from `a/app.js` to `b/app.js` was shown as `app.js` on both sides.
- Added a configurable `ssrf` review prompt for added JavaScript, TypeScript and Python lines that pass request input to an outbound HTTP call as its URL (#133).

## 2.5.0

- Added `--list-rules` to print every rule ID, default severity and description as a table or JSON (#143).
- Added a configurable `cloud-exposure` review prompt for IAM wildcards and security group rules open to the internet in Terraform, CloudFormation and IAM policy files (#108).
- Documented GitHub code scanning alerts with a copy-paste `upload-sarif` workflow, and added a structural SARIF 2.1.0 test (#113).
- `destructive-sql` now reports `DROP COLUMN` and `DELETE` or `UPDATE` statements without a `WHERE` clause, and ignores comments in `.sql` files (#107).
- Point out newly added binary files and added files larger than 1 MB, and suggest `.gitignore` or Git LFS (#87).
- Group the findings of the Markdown report by severity, with a count for each (#89).
- Added a configurable `sql-injection` review prompt for same-line SQL interpolation and concatenation (#85).
- Added a configurable `unsafe-html` review prompt for raw HTML sinks such as `dangerouslySetInnerHTML`, `v-html`, `{@html}` and `innerHTML` (#110).
- Added a configurable `mobile-config` review prompt for debuggable Android builds, cleartext traffic and `NSAllowsArbitraryLoads` (#111).
- Added a configurable `kubernetes-privileged` review prompt for privileged containers, host namespaces and root users in Kubernetes manifests and Helm templates (#109).
- Added opt-in, rule-scoped inline suppression directives with a required reason and a suppressed count (#116).
- Added **Copy share link** to the Workbench. The link holds the review findings in the URL fragment and restores them without a server (#114).

- Added a compact summary, focused-test and removed-assertion review, and more accurate branch counts for JavaScript private names and Python floor division.
- Expanded CORS, dynamic execution and literal JWT signing-key detection.
- Added a Jenkins pipeline example with an offline package option.

## 2.4.0

- Added the configurable low-severity `linter-suppression` rule for bare lint and type-check directives on added lines. Thanks to @aka-khannaji for the implementation and real-world fixtures (#94).

## 2.3.0

### CLI and CI

- Added single-commit and unstaged scans, `--watch`, an offline `--demo`, path exclusions, GitHub annotations, quiet output, and `--copy` for Markdown reports.
- Added local pre-commit hook installation and uninstallation, with recipes for plain Git hooks, Husky, and Lefthook.
- Added CI recipes for GitLab, Bitbucket, Azure Pipelines, and CircleCI, plus a JSON Schema for configuration.

### Review rules and analysis

- Expanded checks for workflow permissions and action pins, risky Dockerfile settings, local service addresses in deployment files, disabled curl certificate verification, and world-writable file modes.
- Added prompts for leftover JavaScript and TypeScript debugging and for follow-up comments without a ticket reference.
- Refined destructive SQL recognition to keep CSS utilities and prose out of its findings.

### Workbench, trust, and documentation

- Added a light/dark appearance setting, improved keyboard focus in the Workbench, and kept settings storage limited to the theme preference.
- Hardened patch parsing, UTF-8 decoding, paths, policy, caching, and exported reports. Clearing a review cancels pending imports and discards derived content.
- Pinned CI actions and generated PR workflows, restricted token-bearing requests to the GitHub.com API, and added checks for stale PR reviews before posting.
- Added the Workbench preview, a production hotfix example, and a silent 3D replay of the VS Code lockfile regression.
