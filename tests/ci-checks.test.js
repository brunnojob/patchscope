import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";

const ci = ".github/workflows/ci.yml";
const hunk = (lines) => {
  const size = (skip) => lines.filter((line) => line[0] !== skip).length;
  return `@@ -1,${size("+")} +1,${size("-")} @@\n${lines.join("\n")}\n`;
};
const edit = (path, lines) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk(lines)}`;
const added = (path, lines) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}\n`;
const deleted = (path, lines) => `diff --git a/${path} b/${path}\ndeleted file mode 100644\n--- a/${path}\n+++ /dev/null\n@@ -1,${lines.length} +0,0 @@\n${lines.map((line) => `-${line}`).join("\n")}\n`;
const job = [" jobs:", "   build:", "     steps:", "       - uses: actions/checkout@v4"];
const step = (sign, command) => `${sign}      - run: ${command}`;
const use = (sign, action) => `${sign}      - uses: ${action}`;
const inJob = (...lines) => edit(ci, [...job, ...lines]);
const found = (diff) => analyzeDiff(diff).findings.filter(({ rule }) => rule === "ci-check-removed")
  .map(({ path, title, reason }) => [path, title.replace(/^A CI | (?:command )?was removed$/g, ""), /\((.*)\)/.exec(reason)[1]]);
const removes = (command) => found(inJob(step("-", command))).map(([, kind, tools]) => `${kind}: ${tools}`);

test("a removed test, lint, type check or scan command is a medium finding", () => {
  for (const [command, expected] of [
    ["npm test", "test: npm"], ["npm t", "test: npm"], ["pnpm run test:unit -- --ci", "test: pnpm"],
    ["yarn workspace web test", "test: yarn"], ["pnpm --filter web test", "test: pnpm"], ["npm run e2e", "test: npm"],
    ["yarn jest --ci", "test: jest"], ["pnpm tsc", "typecheck: tsc"], ["npm run lint:typecheck", "typecheck: npm"], ["pnpm turbo --filter web test-ci", "test: turbo"], ["npx nx run-many -t lint", "lint: nx"], ["npx nx run web:test", "test: nx"], ["pnpm run tsc", "typecheck: tsc"], ["yarn run eslint .", "lint: eslint"], ["npx --yes vitest@3 run", "test: vitest"], ["./node_modules/.bin/mocha", "test: mocha"],
    ["pytest -q", "test: pytest"], ["CI=1 uv run --frozen --group dev pytest", "test: pytest"], ["python -m pytest tests", "test: pytest"],
    ["coverage run -m pytest", "test: pytest"], ["go test ./...", "test: go"], ["cargo test --locked", "test: cargo"],
    ["cargo nextest run", "test: cargo"], ["./gradlew :app:test", "test: gradle"], ["mvn -B verify", "test: mvn"],
    ["bundle exec rspec", "test: rspec"], ["make test", "test: make"], ["node --test", "test: node"],
    ["if ! npm test; then exit 1; fi", "test: npm"], ["(cd web && npm test)", "test: npm"], ["npm ci && npm test | tee out.log", "test: npm"],
    ["npm run lint", "lint: npm"], ["npm run check:lint", "lint: npm"], ["tox -e linting", "lint: tox"], ["tox -e py312", "test: tox"], ["tox -e", "test: tox"], ["cargo clippy -- -D warnings", "lint: cargo"], ["npx tsc --noEmit", "typecheck: tsc"],
    ["RUSTFLAGS=\"-D warnings\" cargo +nightly test", "test: cargo"], ["timeout 600 pytest", "test: pytest"], ["sudo -u ci pytest", "test: pytest"],
    ["xvfb-run --server-args=\"-screen 0 1280x1024x24\" npm test", "test: npm"], ["python -W error -m pytest", "test: pytest"],
    ["python manage.py test", "test: django"], ["./gradlew build", "test: gradle"], ["mvn -B package", "test: mvn"], ["make unit-test", "test: make"],
    ["npx nx affected --target=test", "test: nx"], ["git ls-files '*.sh' | xargs shellcheck", "lint: shellcheck"],
    ["git diff origin/main | npx patchscope", "security scan: patchscope"],
    ["npm audit --audit-level=high", "security scan: npm"], ["semgrep ci", "security scan: semgrep"],
    ["codeql database analyze db", "security scan: codeql"], ["trivy fs .", "security scan: trivy"],
    ["npx patchscope HEAD~1", "security scan: patchscope"], ["npx --yes github:brunnojob/patchscope#v2.5.0 --fail-on high", "security scan: patchscope"],
  ]) assert.deepEqual(removes(command), [expected], command);
  const [finding] = analyzeDiff(inJob(step("-", "pytest"))).findings;
  assert.equal(finding.severity, "medium");
  assert.match(finding.action, /intentional/);
});

test("other removed commands are not checks", () => {
  for (const command of [
    "npm ci", "npm run build", "npm run latest", "echo 'npm test'", "echo pytest", "pip install pytest mypy",
    "npx playwright install --with-deps", "npx cypress install", "pre-commit install", "go build ./...", "cargo build",
    "pytest --version", "semgrep login", "codeql database create db", "make build", "npx turbo run build", "tox -e docs", "nox -s release-notes", "node server.js", "constructor", "toString x", "CI=1", "sudo", "timeout 5",
    "./gradlew build -x test", "mvn install -DskipTests", "cargo build -p test", "npm run test:install", "npm ci # && npm test", "echo \"a && npm test\"",
    "patchscope init", "npx patchscope hook install", "patchscope --list-rules", "npx", "npm", "python -m", "yarn workspace",
  ]) assert.deepEqual(removes(command), [], command);
});

test("removed scanner actions are found and version changes are not", () => {
  for (const [action, tool] of [
    ["github/codeql-action/analyze@v3", "codeql"], ["brunnojob/patchscope@v2.5.0", "patchscope"],
    ["aquasecurity/trivy-action@0.28.0", "trivy"], ["\"gitleaks/gitleaks-action@v2\"", "gitleaks"],
    ["actions/dependency-review-action@v4 # v4.5.0", "dependency-review"],
  ]) {
    assert.deepEqual(found(inJob(use("-", action))), [[ci, "security scan", tool]], action);
    assert.deepEqual(found(inJob(use("-", action), use("+", action.replace(/@[^"\s]+/, "@main")))), [], action);
  }
  for (const action of ["actions/setup-node@v4", "github/codeql-action/init@v3", "github/codeql-action/upload-sarif@v3", "snyk/actions/setup@master"])
    assert.deepEqual(found(inJob(use("-", action))), [], action);
});

test("an edited, reformatted or replaced check is not a removal", () => {
  for (const lines of [
    [step("-", "npm test"), step("+", "npm test -- --coverage")],
    [step("-", "npm test"), step("+", "pnpm test")],
    [step("-", "pytest"), step("+", "tox")],
    [step("-", "pnpm lint"), step("+", "pnpm turbo lint")],
    [step("-", "npm ci && npm test"), step("+", "|"), "+          npm ci", "+          npm test"],
    [step("-", "npm run test:unit"), step("-", "npm run test:e2e"), step("+", "npm run test:unit && npm run test:e2e")],
    [step("-", "cargo test"), step("+", "RUSTFLAGS=\"-D warnings\" cargo test")],
    [step("-", "yarn jest"), step("+", "yarn run jest")],
    [step("-", "pnpm lint"), step("-", "pnpm test"), step("+", "pnpm turbo run lint test")],
    [step("-", "mvn test"), step("+", "mvn install")],
    [step("-", "golangci-lint run"), use("+", "golangci/golangci-lint-action@v6")],
    ["-      - name: Test", "+      - name: Unit tests", step(" ", "npm test").replace("- run", "  run")],
  ]) assert.deepEqual(found(inJob(...lines)), [], lines.join("\n"));
});

test("a task dropped from a command and tests switched off are removals", () => {
  assert.deepEqual(found(inJob(step("-", "turbo run lint test"), step("+", "turbo run lint"))), [[ci, "test", "turbo"]]);
  assert.deepEqual(found(inJob(step("-", "make lint test"))), [[ci, "lint", "make"], [ci, "test", "make"]]);
  assert.deepEqual(found(inJob(step("-", "./gradlew test"), step("+", "./gradlew build -x test"))), [[ci, "test", "gradle"]]);
  assert.deepEqual(found(inJob(step("-", "mvn verify"), step("+", "mvn verify -DskipTests"))), [[ci, "test", "mvn"]]);
});

test("a reusable scanner workflow is read at job level", () => {
  const uses = "    uses: google/osv-scanner-action/.github/workflows/osv-scanner-reusable.yml@v2.0.0";
  assert.deepEqual(found(edit(ci, [" jobs:", "   build:", "     runs-on: ubuntu-latest", "-  scan:", `-${uses}`])), [[ci, "security scan", "osv-scanner"]]);
});

test("jobs merged into a matrix are not a removal, a tool that is gone is", () => {
  const matrix = ["+    strategy:", "+      matrix:", "+        os: [ubuntu-latest, macos-latest]"];
  const merge = (...lines) => edit(ci, [" jobs:", "   test:", ...matrix, "     steps:", "       - uses: actions/checkout@v4", ...lines]);
  const before = [step("-", "pytest -q"), step("-", "pytest -q tests"), step("-", "npm test")];
  assert.deepEqual(found(merge(...before, step("+", "pytest"))), [[ci, "test", "npm"]]);
  assert.deepEqual(found(merge(...before, step("+", "pytest"), step("+", "npm test"))), []);
  const bump = edit(ci, [" jobs:", "   test:", "     strategy:", "       matrix:", "-        python: ['3.11']", "+        python: ['3.12']", "     steps:",
    step("-", "pytest unit"), step("-", "pytest integration"), step("+", "pytest unit -q")]);
  assert.deepEqual(found(bump), [[ci, "test", "pytest"]]);
  assert.deepEqual(found(inJob(step("-", "pytest -q"), step("-", "pytest --slow"), step("+", "pytest"))), [[ci, "test", "pytest"]]);
});

test("a commented-out check and one check fewer in a script are removals", () => {
  assert.deepEqual(found(inJob(step("-", "npm test"), "+      # - run: npm test")), [[ci, "test", "npm"]]);
  assert.deepEqual(found(inJob(step(" ", "|"), "           npm ci", "-          npm test", "+          # npm test")), [[ci, "test", "npm"]]);
  assert.deepEqual(found(inJob(step(" ", "|"), "-          npm test", "-          pytest", "+          npm test -- --ci")), [[ci, "test", "pytest"]]);
});

test("arguments on continuation lines are not commands", () => {
  assert.deepEqual(found(inJob(step(" ", "|"), "           pip install \\", "-            pytest \\", "-            mypy", "+            tox")), []);
  assert.deepEqual(found(inJob(step(" ", ">-"), "           pip install", "-          pytest")), []);
  assert.deepEqual(found(inJob(step(" ", "|"), "           npm ci && \\", "-            npm test", "+            true")), [[ci, "test", "npm"]]);
  assert.deepEqual(found(inJob(step(" ", ">-"), "           npm ci &&", "-          npm test")), [[ci, "test", "npm"]]);
});

test("one finding per kind lists the tools of a deleted workflow", () => {
  const lines = ["on: push", "jobs:", "  a:", "    steps:", "      - run: npm test", "      - run: pytest", "      - run: npx eslint .",
    "      - uses: github/codeql-action/analyze@v3"];
  assert.deepEqual(found(deleted(ci, lines)), [[ci, "lint", "eslint"], [ci, "test", "npm, pytest"], [ci, "security scan", "codeql"]]);
  assert.deepEqual(found(deleted("ci/steps.yml", lines)), []);
});

test("a check that moves to another workflow or a composite action is not a removal", () => {
  const removed = inJob(step("-", "npm test"));
  const workflow = (command) => added(".github/workflows/test.yml", ["jobs:", "  t:", "    steps:", `      - run: ${command}`]);
  const action = added(".github/actions/test/action.yml", ["runs:", "  using: composite", "  steps:", "    - run: npm test", "      shell: bash"]);
  for (const target of [workflow("npm test"), workflow("pnpm run test:ci"), action]) {
    assert.deepEqual(found(removed + target), []);
    assert.deepEqual(found(target + removed), []);
  }
  assert.deepEqual(found(removed + workflow("cargo test")), [[ci, "test", "npm"]]);
  // One new step cannot stand in for two removed ones.
  const other = edit(".github/workflows/web.yml", [...job, step("-", "npm test")]);
  assert.deepEqual(found(removed + other + workflow("npm test")), [[".github/workflows/web.yml", "test", "npm"]]);
});

test("reports name known tools only and the rule can be configured", () => {
  const diff = inJob(step("-", "API_KEY=private-value npm run test:private-name"));
  const markdown = toMarkdown(analyzeDiff(diff));
  assert.match(markdown, /A CI test command was removed/);
  assert.doesNotMatch(markdown, /private/);
  // Without this rule the general workflow prompt is still there.
  const { findings } = analyzeDiff(diff, { rules: { "ci-check-removed": "off" } });
  assert.deepEqual(findings.map(({ rule }) => rule), ["workflow"]);
});

test("long scripts and lines are read in linear time", () => {
  const start = performance.now();
  found(inJob(step(" ", "|"), ...Array.from({ length: 40_000 }, () => "-          npm run -a -b x")));
  found(inJob(step(" ", "|"), ...Array.from({ length: 20 }, () => `-          ${";".repeat(60_000)}`)));
  const long = ["\"'".repeat(30_000), "a\"".repeat(30_001), "a=1 ".repeat(15_000) + "npm test", "(".repeat(60_000), "x --".repeat(15_000), `./${"/bin/".repeat(12_000)}`, `x${" ".repeat(60_000)}x`, "; ".repeat(30_000)];
  for (const command of long) found(inJob(...Array.from({ length: 20 }, () => step("-", command))));
  assert.ok(performance.now() - start < 5_000);
});
