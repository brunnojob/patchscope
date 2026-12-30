import { isWorkflow, workflowEntries } from "./review-context.js";

// Names come from these lists only, so a finding never repeats text from the patch.
const programs = {
  lint: ["eslint", "stylelint", "shellcheck", "golangci-lint", "actionlint", "ruff", "flake8", "pylint", "biome", "pre-commit"],
  typecheck: ["tsc", "vue-tsc", "pyright", "basedpyright", "mypy"],
  test: ["jest", "vitest", "mocha", "ava", "karma", "playwright", "cypress", "pytest", "unittest", "tox", "nox", "rspec", "phpunit", "ctest"],
  scan: ["codeql", "semgrep", "trivy", "snyk", "gitleaks", "trufflehog", "pip-audit", "bandit", "govulncheck", "gosec", "osv-scanner", "checkov", "tfsec", "zizmor", "grype", "brakeman", "patchscope"],
};
const kindOf = new Map(Object.entries(programs).flatMap(([kind, names]) => names.map((name) => [name, kind])));

// Without one of these arguments the program installs, formats or prints something.
const requiredArgument = {
  ruff: /^check$/, biome: /^(?:check|ci|lint)$/, "pre-commit": /^run$/,
  playwright: /^test$/, cypress: /^run$/, karma: /^start$/,
  codeql: /^analyze$/, semgrep: /^(?:scan|ci|--config(?:=.*)?)$/, snyk: /^(?:test|monitor|code|container|iac)$/,
  trivy: /^(?:fs|filesystem|image|i|config|conf|repo|repository|rootfs|sbom|k8s)$/,
};
// Programs with many jobs, where an argument tells which check they run.
const testTask = /^(?:.*:)?(?:tests?|check|verify|integration-?test|\w+Tests?)$/;
const subcommands = {
  go: [["test", /^test$/], ["lint", /^vet$/]],
  cargo: [["test", /^(?:test|nextest|llvm-cov)$/], ["lint", /^clippy$/], ["scan", /^(?:audit|deny)$/]],
  dotnet: [["test", /^test$/]], swift: [["test", /^test$/]], flutter: [["test", /^test$/]], dart: [["test", /^test$/]],
  deno: [["test", /^test$/], ["lint", /^lint$/], ["typecheck", /^check$/]],
  mix: [["test", /^test$/]], bazel: [["test", /^test$/]], rails: [["test", /^test(?::.*)?$/]], composer: [["test", /^test(?::.*)?$/], ["scan", /^audit$/]],
  gradle: [["test", testTask]], mvn: [["test", testTask]],
  make: [["test", /^(?:check|tests?(?:[-_].*)?)$/], ["lint", /^lint(?:[-_].*)?$/], ["typecheck", /^type-?check$/]],
  node: [["test", /^--test$/]],
};
// Names of package scripts and of tox and nox environments, such as `check:lint`.
const names = [
  ["typecheck", /(?:^|[:_-])(?:type-?check|check-types|types?:check|check:types|tsc|mypy)(?:[:_-]|$)/],
  ["lint", /(?:^|[:_-])lint(?:ing|ers?)?(?:[:_-]|$)/],
  ["test", /^(?:t|tst|tests?|unit|e2e|integration)(?:[:_-]|$)/],
];
const kindOfName = (name = "") => names.find(([, pattern]) => pattern.test(name))?.[0];
const packageManager = /^(?:npm|pnpm|yarn|bun)$/;

const actions = [
  ["test", "cypress", /^cypress-io\/github-action$/],
  ["lint", "golangci-lint", /^golangci\/golangci-lint-action$/],
  ["lint", "pre-commit", /^pre-commit\/action$/],
  ["lint", "ruff", /^(?:astral-sh|chartboost)\/ruff-action$/],
  ["lint", "super-linter", /^(?:super-linter|github)\/super-linter(?:\/slim)?$/],
  ["scan", "codeql", /^github\/codeql-action\/analyze$/],
  ["scan", "patchscope", /^brunnojob\/patchscope$/],
  ["scan", "semgrep", /^(?:semgrep|returntocorp)\/semgrep-action$/],
  ["scan", "trivy", /^aquasecurity\/trivy-action$/],
  ["scan", "snyk", /^snyk\/actions(?:\/(?!setup$).+)?$/],
  ["scan", "gitleaks", /^(?:gitleaks|zricethezav)\/gitleaks-action$/],
  ["scan", "trufflehog", /^trufflesecurity\/trufflehog$/],
  ["scan", "dependency-review", /^actions\/dependency-review-action$/],
  ["scan", "scorecard", /^ossf\/scorecard-action$/],
  ["scan", "osv-scanner", /^google\/osv-scanner-action(?:\/.+)?$/],
  ["scan", "pip-audit", /^pypa\/gh-action-pip-audit$/],
  ["scan", "gosec", /^securego\/gosec$/],
  ["scan", "govulncheck", /^golang\/govulncheck-action$/],
  ["scan", "checkov", /^bridgecrewio\/checkov-action$/],
  ["scan", "grype", /^anchore\/scan-action$/],
  ["scan", "zizmor", /^zizmorcore\/zizmor-action$/],
  ["scan", "sonar", /^sonarsource\/(?:sonarqube|sonarcloud)[\w-]*$/],
];

const unquote = (value) => value.replace(/^(['"])(.*)\1$/, "$2");
const valueOption = /^(?:-[CFpw]|--(?:filter|workspace|prefix|dir|cwd|group|only-group|extra|with|package|python|project|directory|env-file|manifest-path))$/;

function skipOptions(words) {
  let index = 0;
  while (index < words.length && words[index].startsWith("-")) index += valueOption.test(words[index]) ? 2 : 1;
  return words.slice(index);
}

// Remove what runs a command without changing which command it is, such as `CI=1 uv run`.
function unwrap(words) {
  for (;;) {
    const [first = "", second = ""] = words;
    if (/^(?:if|then|else|do|!|time|sudo|env|exec|xvfb-run|cross-env|c8|nyc|npx|bunx|uvx)$/.test(first) || /^\w+=/.test(first))
      words = skipOptions(words.slice(1));
    else if (/^(?:uv|poetry|pdm|hatch|pipenv|rye|coverage)$/.test(first) && second === "run" ||
      /^(?:pnpm|yarn|npm)$/.test(first) && /^(?:exec|dlx)$/.test(second) || first === "bundle" && second === "exec" || first === "bun" && second === "x")
      words = first === "coverage" && words[2] === "-m" ? words.slice(3) : skipOptions(words.slice(2));
    else if (/^(?:python[\d.]*|py)$/.test(first) && second === "-m") words = words.slice(2);
    else return words;
  }
}

function packageScript(words) {
  let rest = skipOptions(words);
  if (rest[0] === "workspace") rest = skipOptions(rest.slice(2));
  else if (rest[0] === "workspaces") rest = skipOptions(rest.slice(rest[1] === "foreach" ? 2 : 1));
  if (rest[0] === "audit") return "scan";
  const named = /^run(?:-script)?$/.test(rest[0]);
  if (named) rest = skipOptions(rest.slice(1));
  // `yarn jest` runs the program of that name.
  if (!named && kindOf.has(rest[0])) return rest;
  return kindOfName(rest[0]) ?? (named ? null : rest);
}

function commandCheck(command) {
  const words = unwrap(command.trim().replace(/^\(|\)$/g, "").trim().split(/\s+/, 64).map(unquote));
  if (!words.length || words.slice(1).some((word) => /^(?:--version|--help)$/.test(word))) return null;
  let args = words.slice(1);
  let program = words[0].replace(/^.*\/(?:\.bin|bin)\/|^\.\//, "").replace(/^@\w[\w-]*\//, "").replace(/(?!^)@.*$/, "");
  if (/^(?:github:)?brunnojob\/patchscope(?:#|$)/.test(words[0])) program = "patchscope";
  if (packageManager.test(program)) {
    const found = packageScript(args);
    // One key for all of them, so changing the package manager is not a removal.
    if (typeof found === "string") return { kind: found, tool: "npm", label: program };
    if (!found?.length) return null;
    [program, ...args] = found;
  }
  program = { "py.test": "pytest", gradlew: "gradle", mvnw: "mvn" }[program] ?? program;
  let known = kindOf.get(program);
  if (known) {
    const needed = Object.hasOwn(requiredArgument, program) ? requiredArgument[program] : null;
    if (needed && !args.some((word) => needed.test(word))) return null;
    if (program === "tox" || program === "nox") {
      const flag = args.findIndex((word) => /^(?:-e|-s|--sessions?)$/.test(word));
      const environment = flag < 0 ? "" : args[flag + 1];
      if (/^(?:docs?|release|build|publish|package)(?:[-_]|$)/.test(environment)) return null;
      known = kindOfName(environment) ?? known;
    }
    return { kind: known, tool: program, label: program };
  }
  // These run package scripts, so they share the key of the package managers.
  if (/^(?:turbo|nx|lerna)$/.test(program)) {
    const kind = args.filter((word) => !word.startsWith("-")).map((word) => kindOfName(word.split(":").at(-1))).find(Boolean);
    return kind ? { kind, tool: "npm", label: program } : null;
  }
  if (!Object.hasOwn(subcommands, program)) return null;
  const kind = subcommands[program].find(([, pattern]) => args.some((word) => pattern.test(word)))?.[0];
  return kind ? { kind, tool: program, label: program } : null;
}

function actionCheck(value) {
  const name = unquote(value).replace(/@.*$/, "").toLowerCase();
  const [kind, tool] = actions.find(([, , pattern]) => pattern.test(name)) ?? [];
  return kind ? { kind, tool, label: tool } : null;
}

// Commands on the changed lines of a script. A line that continues the one
// before it holds arguments: `pip install \` and then `pytest`.
function changedCommands({ script, value }) {
  const folded = value.startsWith(">");
  const commands = [];
  let continues = false;
  for (const { text, changed } of script) {
    const line = text.trim();
    if (!line || line.startsWith("#")) continue;
    const parts = unquote(line).split(/&&|\|\||;/);
    if (changed) commands.push(...parts.slice(continues ? 1 : 0));
    continues = (folded || line.endsWith("\\")) && !/(?:&&|\|\||;)\s*\\?$/.test(line);
  }
  return commands;
}

function changedChecks(entries) {
  const checks = [];
  for (const entry of entries) {
    // A hunk can start in the middle of a step, where its dash is not visible.
    const parent = entry.path.at(-2);
    if (parent !== undefined && !parent.startsWith("@")) continue;
    if (entry.key === "run") checks.push(...changedCommands(entry).map(commandCheck));
    else if (entry.key === "uses" && entry.changed) checks.push(actionCheck(entry.value));
  }
  return checks.filter(Boolean);
}

const compositeAction = (path) => /(?:^|\/)action\.ya?ml$/i.test(path);
const count = (checks, tool) => checks.filter((check) => check.tool === tool).length;

/**
 * Checks that the workflows of a patch lose, by workflow path. A check that
 * another tool of its kind replaces in the same file, or that the same tool
 * gains in another workflow or composite action, is not lost.
 */
export function removedCiChecks(files) {
  const lost = [], gained = [];
  for (const file of files) {
    const workflow = isWorkflow(file.path);
    if (!workflow && !compositeAction(file.path)) continue;
    const entries = workflowEntries(file, "new");
    const added = changedChecks(entries);
    // One step of a matrix can do what several jobs did before.
    const matrix = entries.some(({ changed, path }) => changed && path.includes("matrix"));
    // The source of a copy stays as it was, so lines left out of the copy are not removals.
    const removed = workflow && file.status !== "copied" ? changedChecks(workflowEntries(file, "old")) : [];
    for (const kind of Object.keys(programs)) {
      const before = removed.filter((check) => check.kind === kind);
      const after = added.filter((check) => check.kind === kind);
      let missing = before.length - after.length;
      if (missing > 0) {
        const tools = new Map(before.map(({ tool, label }) => [tool, label]));
        for (const tool of tools.keys()) {
          const fewer = count(before, tool) - count(after, tool);
          if (matrix && fewer > 0 && count(after, tool)) missing -= fewer;
          else if (fewer > 0) continue;
          tools.delete(tool);
        }
        lost.push({ path: file.path, kind, missing, tools, before, after });
      } else for (const tool of new Set(after.map((check) => check.tool)))
        gained.push({ kind, tool, left: count(after, tool) - count(before, tool) });
    }
  }
  const byPath = new Map();
  for (const { path, kind, tools, before, after, ...item } of lost) {
    let { missing } = item;
    for (const tool of [...tools.keys()]) {
      let needed = count(before, tool) - count(after, tool);
      for (const other of gained) {
        if (other.kind !== kind || other.tool !== tool || other.left <= 0) continue;
        const moved = Math.min(needed, other.left);
        other.left -= moved; needed -= moved; missing -= moved;
      }
      if (needed <= 0) tools.delete(tool);
    }
    if (missing > 0) byPath.set(path, [...(byPath.get(path) ?? []), { kind, tools: [...new Set(tools.values())] }]);
  }
  return byPath;
}
