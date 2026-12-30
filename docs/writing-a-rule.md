# Write your first rule in 10 minutes

This walkthrough adds a small rule, `git-force-push`, that asks for a review when
a shell script, Dockerfile or workflow gains a `git push --force`. The rule is
an example and is not part of PatchScope. Follow the steps with your own rule ID
and pattern.

You need Node.js 22 or later and a checkout. There is nothing to install.

For a rule that nobody has asked for yet, describe it first in a
[review rule proposal](../.github/ISSUE_TEMPLATE/new_rule.md).

## Files

| File | What to add |
| --- | --- |
| `src/config.js` | The rule ID, at the end of `ruleIds` |
| `src/index.d.ts` | The same ID at the same position in its `ruleIds` |
| `schemas/patchscoperc.schema.json` | The same ID, last in `properties.rules.properties` and in `$defs.ruleId.enum` |
| `scripts/cli-rules.mjs` | Default severity and one-line description, for `--list-rules` |
| `src/engine.js` | The check and its finding |
| `README.md` | A row in the Rules table, and a note about limitations |
| `tests/<rule-id>.test.js` | Matching lines and counterexamples |
| `CHANGELOG.md` | One line under **Unreleased** |

The tests compare the ID lists with each other and the default severities with the
README table, so `npm test` fails when one of them is missing.

## 1. Start with the test

Create `tests/git-force-push.test.js`. Build a small synthetic diff, and never paste
private code or real credentials into it.

```js
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const findings = (path, line) =>
  analyzeDiff(`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1,2 @@\n set -e\n+${line}`)
    .findings.filter(({ rule }) => rule === "git-force-push");

test("an added force push is a medium finding on its line", () => {
  for (const [path, line] of [
    ["scripts/release.sh", "git push --force origin main"],
    ["scripts/release.sh", "git push origin main -f"],
    [".github/workflows/release.yml", "      - run: git push --force"],
  ]) {
    const [finding] = findings(path, line);
    assert.ok(finding, line);
    assert.equal(finding.severity, "medium");
    assert.equal(finding.line, 2);
  }
});

test("safer pushes, comments, text, tests and documentation are not findings", () => {
  for (const line of [
    "git push origin main",
    "git push --force-with-lease origin main",
    "# git push --force origin main",
    "git push origin main # never use --force here",
    "echo \"git push --force\"",
  ])
    assert.equal(findings("scripts/release.sh", line).length, 0, line);
  for (const path of ["docs/release.sh", "README.md", "tests/release.sh", "fixtures/release.sh"])
    assert.equal(findings(path, "git push --force origin main").length, 0, path);
});
```

Run only this file. The first test fails because the rule does not exist yet:

```sh
node --test tests/git-force-push.test.js
```

## 2. Register the ID

Add `"git-force-push"` after the last ID in the first three files of the table. In
the schema, `properties.rules.properties` needs a full entry:

```json
"git-force-push": { "$ref": "#/$defs/severity" }
```

Then add the default severity and description to `catalog` in `scripts/cli-rules.mjs`:

```js
  "git-force-push": [["medium"], "Added git push with --force or -f"],
```

The severities are `low`, `medium`, `high` and `critical`. List two when the rule picks
one per finding.

## 3. Add the check

In `src/engine.js`, put the pattern next to related ones, above `analyzeDiff`:

```js
const gitForcePush = /^\s*(?:RUN\s+|(?:-\s+)?run:\s*)?git\s+push\s(?:[^#;&|]*\s)?(?:--force|-f)(?=\s|$)/;
```

`analyzeDiff` reads the added lines of each file in a `for (const line of additions)`
loop. Add the check inside it, for example after the one for `world-writable`:

```js
      if (nonTestSource && shellScriptPath(file.path) && gitForcePush.test(text))
        addOnce(
          "git-force-push",
          "medium",
          "A command force-pushes a branch",
          "An added git push can overwrite commits that other people pushed to the remote branch.",
          "Use --force-with-lease, or confirm that nobody else pushes to this branch.",
        );
```

`addOnce` reports a rule at most once per file and fills in the path and line. A
finding has these fields:

| Field | Value |
| --- | --- |
| `rule` | The rule ID |
| `severity` | The default severity. A `.patchscoperc.json` file can change it or turn the rule off |
| `path`, `line` | Set by `addOnce` |
| `title` | What changed, in one short sentence |
| `reason` | What was matched and why it deserves a look |
| `action` | What the reviewer should do next |

Reports must stay free of raw code and credential values, so do not put the matched
line in `title`, `reason` or `action`. A rule is a prompt for a reviewer: do not claim
that a change is vulnerable or safe.

If your rule needs more than one line, look at `permissiveCors` in `src/engine.js`,
which gets the whole file and returns one finding.

## 4. Avoid false positives

- **File type:** limit the rule to files where the pattern means something.
  `shellScriptPath` matches `*.sh`, `*.bash`, Dockerfiles and workflows.
  `dynamicCodePath` matches JavaScript and TypeScript, and `pythonPath` matches Python.
- **Docs and fixtures:** `sourceFile` is false for them.
- **Tests:** `nonTestSource` is false for tests too. Use `sourceFile` when the pattern also matters in tests.
- **Comments:** the loop skips lines that start with `#`, `//` or `*` before it reaches
  most checks. Place yours after that `continue`. A comment at the end of a line is still
  in `text`, which is why the pattern above stops at `#`.
- **Text in quotes:** anchor the pattern to the start of the command, as above, or remove
  strings first, as `insecureCookie` does.
- **Similar code that is fine:** give each case a line in the counterexample test, such as
  `--force-with-lease`.
- **Slow patterns:** avoid nested quantifiers such as `(a+)+`.

A rule sees only the diff, one line at a time in most cases. Write down what it misses
in the README note.

## 5. Document it

Add a row to the Rules table in `README.md`. The severity must match
`scripts/cli-rules.mjs`:

```md
| `git-force-push` | Medium | Added `git push --force` or `git push -f` in a shell script, `Dockerfile*` or workflow |
```

Below the table, add a short note about limitations. For this rule: it reads one line at a
time and misses `git -C path push`, a second command after `&&`, and a `+branch` refspec.

Add a line to the **Unreleased** section of `CHANGELOG.md`.

## 6. Run the checks

```sh
npm run build
npm test
npm run test:package
```

Then try the rule on a real diff:

```sh
printf 'diff --git a/release.sh b/release.sh\n--- a/release.sh\n+++ b/release.sh\n@@ -1 +1,2 @@\n set -e\n+git push --force\n' | node bin/patchscope.js - --only git-force-push
```

In the pull request, include one matching line, one counterexample and the known
limitations. [CONTRIBUTING.md](../CONTRIBUTING.md) has the general rules.
