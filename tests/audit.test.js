import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { validateConfig } from "../src/config.js";
import { toSarif } from "../src/sarif.js";

function patch(path, before = [], after = []) {
  const oldPath = before.length ? `a/${path}` : "/dev/null";
  const newPath = after.length ? `b/${path}` : "/dev/null";
  return [
    `diff --git a/${path} b/${path}`,
    `--- ${oldPath}`, `+++ ${newPath}`,
    `@@ -${Number(Boolean(before.length))},${before.length} +${Number(Boolean(after.length))},${after.length} @@`,
    ...before.map((line) => "-" + line), ...after.map((line) => "+" + line),
  ].join("\n");
}
const workflow = ".github/workflows/check.yml";
const job = (steps) => ["jobs:", "  review:", "    runs-on: ubuntu-latest", "    steps:", ...steps];
const byRule = (report, rule) => report.findings.filter((finding) => finding.rule === rule);

test("Actions audit recognizes list triggers, write-all and a changed head checkout", () => {
  for (const lines of [
    ["on:", "  - pull_request_target"],
    ["on: [pull_request_target, push]"],
    ['"permissions": "write-all"'],
    ["on: pull_request_target", ...job([
      "      - uses: actions/checkout@0123456789abcdef0123456789abcdef01234567",
      "        with:",
      "          repository: ${{ github.event.pull_request.head.repo.full_name }}",
    ])],
  ]) assert.equal(byRule(analyzeDiff(patch(workflow, [], lines)), "workflow-privilege").length, 1);
  const head = [
    "--- a/" + workflow, "+++ b/" + workflow, "@@ -1,8 +1,8 @@",
    " on: pull_request_target", " jobs:", "   review:", "     runs-on: ubuntu-latest", "     steps:",
    "       - uses: actions/checkout@v4", "         with:",
    "-          ref: ${{ github.event.pull_request.base.sha }}",
    "+          ref: ${{ github.event.pull_request.head.sha }}",
  ].join("\n");
  assert.equal(byRule(analyzeDiff(head), "workflow-privilege")[0].line, 8);
});

test("direct secret interpolation is reported for inline and block run scripts", () => {
  const expression = "${{ secrets['DEPLOY_VALUE'] }}";
  for (const steps of [
    [`      - run: echo "${expression}"`],
    ["      - name: Use token", "        run: |2-", `          tool --value "${expression}"`],
  ]) {
    const report = analyzeDiff(patch(workflow, [], job(steps)));
    assert.equal(byRule(report, "workflow-secret")[0].severity, "high");
    assert.ok(!toMarkdown(report).includes("DEPLOY_VALUE"));
  }
  const report = analyzeDiff(patch(workflow, [], job([
    "      - run: echo ready", "        env:", `          DEPLOY_VALUE: ${expression}`,
  ])));
  assert.equal(byRule(report, "workflow-secret").length, 0);
});

test("removing lint and type checks is reported even in a deletion-only diff", () => {
  const lines = job(["      - run: npm run lint", "      - run: |", "          pnpm run typecheck"]);
  const report = analyzeDiff(patch(workflow, lines));
  assert.equal(byRule(report, "ci-check-removed").length, 2);
  const replacement = job(["      - run: npx eslint src", "      - run: npx tsc --noEmit"]);
  assert.equal(byRule(analyzeDiff(patch(workflow, lines, replacement)), "ci-check-removed").length, 0);
  const decoy = job(["      - run: echo 'npm run lint'"]);
  assert.equal(byRule(analyzeDiff(patch(workflow, decoy)), "ci-check-removed").length, 0);
});

test("quality findings distinguish removed tests and newly skipped tests", () => {
  const report = analyzeDiff([
    patch("test.js", ["test('old', run);"]),
    patch("tests/api.spec.ts", ["describe('api', run);"], ["describe.skip('api', run);"]),
    patch("src/app.js", [], ["object.skip();"]),
  ].join("\n"));
  assert.deepEqual(byRule(report, "deleted-tests").map(({ path }) => path), ["test.js"]);
  assert.deepEqual(byRule(report, "test-scope").map(({ path }) => path), ["tests/api.spec.ts"]);
});

test("lockfile and manifest checks pair same-directory, same-ecosystem changes", () => {
  const inputs = [
    patch("apps/shop/package-lock.json", ["old"], ["new"]),
    patch("apps/api/package.json", ["old"], ["new"]),
    patch("libs/core/Cargo.toml", ["old"], ["new"]),
    patch("libs/core/Cargo.lock", ["old"], ["new"]),
  ];
  assert.deepEqual(byRule(analyzeDiff(inputs.join("\n")), "lockfile").map(({ path }) => path),
    ["apps/api/package.json", "apps/shop/package-lock.json"]);
});

test("environment files, Dockerfiles, CODEOWNERS and configured paths remain visible on removal", () => {
  const report = analyzeDiff([
    patch(".env.production", ["LOCAL_MODE=false"]),
    patch(".env.example", [], ["LOCAL_MODE=true"]),
    patch("ops/Dockerfile.dev", ["FROM scratch"]),
    patch(".github/CODEOWNERS", ["* @owner"]),
    patch("gateway/policy.yml", [], ["allow: true"]),
    patch("gateway-other/policy.yml", [], ["allow: true"]),
  ].join("\n"), { criticalPaths: ["gateway/"] });
  assert.deepEqual(byRule(report, "environment").map(({ severity }) => severity), ["high", "low"]);
  assert.deepEqual(byRule(report, "critical-file").map(({ path }) => path),
    [".github/CODEOWNERS", "gateway/policy.yml", "ops/Dockerfile.dev"]);
});

test("critical HTTP route rules apply on added, removed and replaced declarations", () => {
  const config = { criticalRoutes: ["/billing/", "/checkout"] };
  const report = analyzeDiff([
    patch("src/removed.js", ["app.get('/billing/history', get);"]),
    patch("src/added.py", [], ["@app.post('/checkout')"]),
    patch("openapi.yml", ["paths:", "  /billing/refunds:", "    get:"], ["paths:", "  /billing/refunds:", "    delete:"]),
    patch("src/unrelated.js", [], ["app.get('/billings/history', get);"]),
  ].join("\n"), config);
  assert.deepEqual(byRule(report, "critical-route").map(({ path }) => path), ["openapi.yml", "src/added.py", "src/removed.js"]);
  assert.throws(() => validateConfig({ criticalPaths: ["../outside"] }), /criticalPaths/);
  assert.throws(() => validateConfig({ criticalRoutes: ["billing"] }), /criticalRoutes/);
});

test("high-entropy literals and known token formats never appear in reports", () => {
  const literals = [
    "gh" + "p_" + "xY7aB4".repeat(6),
    "AI" + "za" + "zL90_aB".repeat(4) + "Z9OpQw-",
    "jQ7mT9rA2xZ5wB0kY6cS4pV8uH3nD1eF",
    "-----" + "BEGIN PGP PRIVATE KEY BLOCK" + "-----",
  ];
  const report = analyzeDiff([
    ...literals.map((value, i) => patch(`src/literal-${i}.js`, [], [`const value = "${value}";`])),
    patch("src/quiet.js", [], ['const value = "YOUR_SAMPLE_PLACEHOLDER_RANDOM_VALUE";', "const token = process.env.DEPLOYMENT_ACCESS_TOKEN;"]),
    patch("package-lock.json", [], ['{"integrity": "' + literals[2] + '"}']),
  ].join("\n"));
  assert.equal(byRule(report, "credential").length, 3);
  assert.equal(byRule(report, "private-key")[0].severity, "critical");
  assert.equal(report.summary.level, "critical");
  for (const artifact of [JSON.stringify(report), JSON.stringify(toSarif(report)), toMarkdown(report)])
    for (const value of literals) assert.ok(!artifact.includes(value));
});

test("Markdown escapes paths and suppression text and bounds complete comment sections", () => {
  const payload = '<b>quoted</b> | [link](https://example.invalid) @reviewers &lt;b&gt; \u202e';
  const path = "src/" + payload + ".js";
  const report = analyzeDiff(patch(path, [], ["eval(fixture);"]), {
    suppressions: [{ rule: "dynamic-code", path, reason: "Confirmed\n" + payload }],
  });
  const markdown = toMarkdown(report);
  assert.ok(markdown.includes("<code>src/&#60;b&#62;quoted"));
  assert.ok(markdown.includes("&#124; &#91;link&#93;&#40;https&#58;//example.invalid&#41; &#64;reviewers"));
  assert.ok(markdown.includes("&#38;lt;b&#38;gt;"));
  for (const raw of ["<b>", "| [link]", "@reviewers", "eval(fixture)", "\u202e", "Confirmed\n"])
    assert.ok(!markdown.includes(raw));
  const bounded = toMarkdown(report, { maxLength: 520 });
  assert.ok(Buffer.byteLength(bounded) <= 520);
  assert.match(bounded, /omitted/);
  assert.equal(bounded.match(/<code>/g)?.length, bounded.match(/<\/code>/g)?.length);
});
