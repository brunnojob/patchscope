import { isTest, isWorkflow, movedTestFiles, workflowReview } from "./review-context.js";
import { validateConfig, configureFindings, matchesPath } from "./config.js";
import { branchPoints, breakingChanges, criticalPath, moduleFor, secretRule, severityRank } from "./change-risk.js";
import { dependencyMismatches } from "./dependencies.js";
import { unpinnedDependency } from "./unpinned-dependencies.js";
import { cloudExposure } from "./cloud-exposure.js";
import { addsSlowPythonRegex, addsSlowRegex } from "./regex-backtracking.js";
import { addedAppGuards, removedGuards } from "./route-guards.js";
import { removedCiChecks } from "./ci-checks.js";
import { findingMarkdown, markdownLiteral, markdownText } from "./markdown.js";

export const limits = Object.freeze({
  bytes: 2_000_000,
  files: 500,
  lines: 60000,
});
const defaultPrefix = /^[ab]\//;
// With diff.mnemonicPrefix, Git names the compared sides instead of writing
// a/ and b/: commit, index, worktree, object, or 1 and 2 for --no-index. The
// sides always differ, so a directory called i/ in a prefixless patch is kept.
const mnemonicPrefix = /^[ciow12]\//;
const mnemonicHeader = /^"?([ciow12])\/.* "?(?!\1)[ciow12]\//;
function pathName(raw, prefix) {
  let value = raw;
  if (value.startsWith('"')) {
    const end = value.lastIndexOf('"');
    value = value
      .slice(1, end > 0 ? end : undefined)
      .replace(/((?:\\[0-7]{3})+)|\\(.)/g, (_, sequence, char) => sequence
        ? new TextDecoder().decode(
          Uint8Array.from(sequence.match(/[0-7]{3}/g), (oct) =>
            parseInt(oct, 8),
          ),
        ) : ({ a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" })[char] || char);
  } else value = value.split("\t")[0];
  if (value === "/dev/null") return null;
  return (prefix ? value.replace(prefix, "") : value).replace(
    /[\r\n\x00-\x1f]/g,
    " ",
  );
}
// With diff.noprefix, the header repeats the same path. Prefixed sides always differ.
function prefixlessPath(header) {
  const half = (header.length - 1) / 2;
  return header[half] === " " && header.slice(0, half) === header.slice(half + 1) ? header.slice(0, half) : null;
}
function gitPath(header, prefix) {
  // Git leaves spaces unquoted in some headers. Mode-only and binary changes
  // may have no ---/+++ lines, so recover the repeated path from the header.
  if (prefix.test(header)) {
    const half = (header.length - 1) / 2;
    if (header[half] === " " && prefix.test(header.slice(half + 1)) && header.slice(2, half) === header.slice(half + 3))
      return pathName(header.slice(half + 1), prefix);
  }
  const names = header.match(/"(?:\\.|[^"\\])*"|\S+/g) || [];
  return pathName(names[1] || names[0] || "untitled", prefix);
}
const binarySizes = new WeakMap();
const withoutNewline = new WeakSet();

export function parseDiff(input) {
  if (typeof input !== "string")
    throw new Error("Paste a unified Git diff or open a .diff / .patch file.");
  if (input.length > limits.bytes || new TextEncoder().encode(input).length > limits.bytes)
    throw new Error(
      "This patch exceeds the 2 MB limit. Split it into smaller patches.",
    );
  if (input.includes("\0") || /^PK(?:\x03\x04|\x05\x06|\x07\x08)/.test(input))
    throw new Error("Binary or ZIP input is not supported.");
  if (!input.trim()) throw new Error("Paste a unified Git diff or open a .diff / .patch file.");
  const lines = input.replace(/\r\n/g, "\n").split("\n", limits.lines + 1);
  if (lines.length > limits.lines)
    throw new Error("This patch exceeds the 60,000-line limit.");
  if (lines.some((line) => line.length > 65_536)) throw new Error("Patch line exceeds 65,536 characters.");
  const files = [];
  let current = null,
    prefix = defaultPrefix,
    hunk = false,
    incomplete = false,
    oldLine = 0,
    newLine = 0,
    oldRemaining = 0,
    newRemaining = 0;
  const start = (path = "untitled") => {
    if (files.length >= limits.files)
      throw new Error("This patch exceeds the 500-file limit.");
    current = {
      path: path || "untitled",
      previousPath: null,
      status: "modified",
      binary: false,
      additions: 0,
      deletions: 0,
      lines: [],
      hunks: 0,
    };
    files.push(current);
    hunk = false;
  };
  for (let index = 0; index < lines.length; index++) {
    const line = lines[index];
    if (line.startsWith("diff --git ")) {
      if (hunk) incomplete = true;
      const header = line.slice(11);
      const repeated = prefixlessPath(header);
      prefix = repeated ? null : mnemonicHeader.test(header) ? mnemonicPrefix : defaultPrefix;
      start(repeated ? pathName(repeated, null) : gitPath(header, prefix));
      continue;
    }
    if (
      !hunk &&
      line.startsWith("--- ") &&
      lines[index + 1]?.startsWith("+++ ")
    ) {
      if (!current || current.hunks || current.binary) {
        prefix = defaultPrefix;
        start();
      }
      // The rename or copy headers already gave both paths, and Git never adds a prefix there.
      if (current.previousPath) {
        index++;
        continue;
      }
      const oldPath = pathName(line.slice(4), prefix),
        newPath = pathName(lines[++index].slice(4), prefix);
      current.path = newPath || oldPath || current.path;
      current.previousPath = oldPath;
      if (!oldPath) current.status = "added";
      else if (!newPath) current.status = "deleted";
      else if (oldPath !== newPath && current.status !== "copied") current.status = "renamed";
      continue;
    }
    if (!current) continue;
    if (line.startsWith("\\ No newline")) {
      const preceding = current.lines.at(-1);
      if (preceding?.kind === "add") withoutNewline.add(preceding);
      continue;
    }
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (header) {
      if (hunk) incomplete = true;
      oldLine = Number(header[1]);
      newLine = Number(header[3]);
      oldRemaining = Number(header[2] ?? 1);
      newRemaining = Number(header[4] ?? 1);
      if (![oldLine, newLine, oldRemaining, newRemaining].every(Number.isSafeInteger) ||
          (!oldLine && oldRemaining) || (!newLine && newRemaining) ||
          oldLine + oldRemaining > Number.MAX_SAFE_INTEGER || newLine + newRemaining > Number.MAX_SAFE_INTEGER) {
        incomplete = true;
        hunk = false;
        continue;
      }
      current.hunks++;
      hunk = oldRemaining > 0 || newRemaining > 0;
      current.lines.push({ kind: "hunk", text: line, old: null, new: null });
      continue;
    }
    if (hunk) {
      if (line.startsWith("+")) {
        current.additions++;
        newRemaining--;
        current.lines.push({
          kind: "add",
          text: line.slice(1),
          old: null,
          new: newLine++,
        });
      } else if (line.startsWith("-")) {
        current.deletions++;
        oldRemaining--;
        current.lines.push({
          kind: "remove",
          text: line.slice(1),
          old: oldLine++,
          new: null,
        });
      } else if (line.startsWith(" ") || (line === "" && index < lines.length - 1)) {
        // With diff.suppressBlankEmpty, Git writes a blank context line without
        // its space. The last item only marks the end of the input.
        oldRemaining--;
        newRemaining--;
        current.lines.push({
          kind: "context",
          text: line.slice(1),
          old: oldLine++,
          new: newLine++,
        });
      } else {
        incomplete = true;
        hunk = false;
      }
      if (oldRemaining < 0 || newRemaining < 0) incomplete = true;
      if (oldRemaining <= 0 && newRemaining <= 0) hunk = false;
      continue;
    }
    if (line.startsWith("new file mode")) current.status = "added";
    if (line.startsWith("deleted file mode")) current.status = "deleted";
    if (line.startsWith("rename from ")) {
      current.previousPath = pathName(line.slice(12), null);
      current.status = "renamed";
    }
    if (line.startsWith("rename to "))
      current.path = pathName(line.slice(10), null) || current.path;
    if (line.startsWith("copy from ")) {
      current.previousPath = pathName(line.slice(10), null);
      current.status = "copied";
    }
    if (line.startsWith("copy to ")) current.path = pathName(line.slice(8), null) || current.path;
    if (/^(Binary files |GIT binary patch)/.test(line)) current.binary = true;
    // The first block of a binary patch gives the size of the new content.
    if (line === "GIT binary patch") {
      const size = /^literal (\d+)$/.exec(lines[index + 1] ?? "");
      if (size && Number.isSafeInteger(Number(size[1]))) binarySizes.set(current, Number(size[1]));
    }
  }
  if (!files.length)
    throw new Error(
      "No unified diff found. Try: git diff --no-ext-diff --no-color HEAD",
    );
  if (files.some((file) => file.path?.length > 4096 || file.previousPath?.length > 4096))
    throw new Error("Patch path exceeds 4,096 characters.");
  const unsupported = files.filter(
    (file) => !file.hunks && !file.binary && file.status === "modified",
  );
  return {
    files,
    incomplete: incomplete || hunk,
    warnings: [
      ...(unsupported.length ? ["Some file sections contain no supported hunks. Their content could not be inspected."] : []),
      ...(incomplete || hunk ? ["Some hunks are incomplete or malformed. Review the complete patch."] : []),
    ],
  };
}
const encoder = new TextEncoder();
const assetLimit = 1_000_000;
const compareText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const breakingRules = {
  signature: ["A public callable may break callers", "A visible public declaration was removed or its signature changed.", "Check existing callers and preserve compatibility or document the migration."],
  route: ["A public route may break clients", "A visible HTTP method or path was removed or replaced.", "Check consumers and document or phase in the route change."],
  schema: ["A schema change may break clients", "A visible schema type, field, or constraint was removed or changed.", "Check compatibility with existing clients and stored data before release."],
};

// A bare, case-insensitive TRUNCATE needs SQL context to avoid CSS and prose.
const explicitDestructiveSql = /\b(?:drop\s+(?:table|database|schema)\b|truncate\s+table\s+(?:[a-z_][\w$]*(?![\w$-])|["`][^"`]+["`]|\[[^\]]+\]))/i;
const uppercaseTruncate = /\bTRUNCATE\s+(?:[A-Za-z_]|["`\[])/;
const sqlFileTruncate = /\btruncate\s+(?:[a-z_]|["`\[])/i;
const inlineSqlTruncate = /\b(?:(?:query|execute|executemany|executescript)\s*\(\s*['"`]|sql(?:\s*\(\s*['"`]|\s*`))\s*truncate\s+(?:[a-z_]|["`\[])/i;
const sqlFile = (path) => /\.sql$/i.test(path);
// "Drop column" is also a UI label, so outside .sql files it needs SQL casing or context.
const dropColumn = /\bDROP\s+COLUMN\b|\balter\s+table\b.*\b[Dd][Rr][Oo][Pp]\s+[Cc][Oo][Ll][Uu][Mm][Nn]\b/;
const sqlFileDropColumn = /\bdrop\s+column\b/i;
// COLUMN is optional in ALTER TABLE. What DROP removes here is not a column.
const notColumn = "(?:constraint|index|key|primary|foreign|check|partition|subpartition|period|system|projection|statistics|row)\\b";
const bareDropColumn = new RegExp(
  `(["'\`]\\s*)?\\balter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?[^\\s;]*[^\\s;,](?:\\s[^;]{0,200},)?\\s+drop\\s+(?!${notColumn})(?:if\\s+exists\\s+)?[\\w"\`\\[(\\\\]`, "i");
const dropsBareColumn = (text) => {
  const match = bareDropColumn.exec(text);
  return match != null && (match[1] != null || match[0].startsWith("ALTER"));
};
const destructiveSql = (text, path) =>
  explicitDestructiveSql.test(text) || uppercaseTruncate.test(text) ||
  inlineSqlTruncate.test(text) || dropColumn.test(text) ||
  (sqlFile(path) && (sqlFileTruncate.test(text) || sqlFileDropColumn.test(text))) ||
  (!sqlFile(path) && dropsBareColumn(text));

const sqlFileTokens = /--.*|\/\*|'(?:[^']|'')*(?:'|$)|"[^"]*(?:"|$)|`[^`]*(?:`|$)|\[[^\]]*\]|[();]|(?:[^\s();'"`[/\-]|\/(?!\*)|-(?!-))+/g;

const notColumnName = new RegExp(`^(?:if$|${notColumn})`, "i");
const tableName = /^(?:IF EXISTS )?(?:ONLY )?(?:[^.\s"`[]+|"[^"]*"|`[^`]*`|\[[^\]]*\])(?: ?\. ?(?:\. ?)?(?:[^.\s"`[]+|"[^"]*"|`[^`]*`|\[[^\]]*\]))*(?: \*)?$/i;

// Read the statements of a .sql file from the visible lines. Returns the added
// lines without comments, the first added line of each DELETE or UPDATE that
// ends inside its hunk without a WHERE clause, and the added lines on which an
// ALTER TABLE drops a column without the word COLUMN.
function readSqlFile(file) {
  const code = new Map();
  const unfiltered = new Set();
  const droppedColumns = new Set();
  let statement = [];
  let comment = false;
  let line = null;
  const end = () => {
    const words = statement.filter((token) => token.depth === 0).map((token) => token.text.toUpperCase());
    if (words[0] === "BEGIN") words.shift();
    const rewritesRows = (words[0] === "DELETE" && words[1] === "FROM") ||
      (words[0] === "UPDATE" && words.includes("SET"));
    // A join can limit the rows too.
    if (rewritesRows && !words.includes("WHERE") && !words.includes("JOIN")) {
      const added = statement.find((token) => token.line != null);
      if (added) unfiltered.add(added.line);
    }
    statement = [];
  };
  // Called with the token after DROP, or after DROP IF EXISTS, in place.
  const markDroppedColumn = () => {
    const word = (index) => statement[index]?.text.toUpperCase();
    if (word(0) !== "ALTER" || word(1) !== "TABLE") return;
    let drop = statement.length - 2;
    if (word(drop) === "EXISTS" && word(drop - 1) === "IF") drop -= 2;
    if (word(drop) !== "DROP" || statement[drop].depth > 0 || notColumnName.test(statement.at(-1).text)) return;
    const first = drop <= 12 && tableName.test(statement.slice(2, drop).map((token) => token.text).join(" "));
    if (!first && !statement[drop - 1].text.endsWith(",")) return;
    if (statement[drop].line != null) droppedColumns.add(statement[drop].line);
  };
  let depth = 0;
  for (const { kind, text, new: number } of file.lines) {
    if (kind === "remove") continue;
    if (kind === "hunk") {
      statement = [];
      depth = 0;
      comment = false;
      continue;
    }
    line = kind === "add" ? number : null;
    let visible = "";
    let start = 0;
    if (comment) {
      const close = text.indexOf("*/");
      if (close >= 0) start = close + 2;
      comment = close < 0;
    }
    const tokens = new RegExp(sqlFileTokens);
    tokens.lastIndex = start;
    for (let match; !comment && (match = tokens.exec(text));) {
      const [token] = match;
      if (token.startsWith("--")) break;
      if (token === "/*") {
        const close = text.indexOf("*/", tokens.lastIndex);
        comment = close < 0;
        tokens.lastIndex = close + 2;
        continue;
      }
      visible += (visible ? " " : "") + (token[0] === "'" ? "''" : token);
      if (token === ";") {
        end();
        depth = 0;
      } else {
        if (token === ")") depth = Math.max(0, depth - 1);
        statement.push({ text: token, depth, line });
        markDroppedColumn();
        if (token === "(") depth++;
      }
    }
    if (line != null) code.set(line, visible);
  }
  // Nothing follows the only hunk of an added file.
  if (file.status === "added") end();
  return { code, unfiltered, droppedColumns };
}

// A whole DELETE or UPDATE in one string literal, passed to a query call or
// written with SQL casing.
const unfilteredStatement = /^\s*(?:DELETE\s+FROM\s+[^\s;]+|UPDATE\s+[^\s;]+\s+SET\s(?:(?!\b(?:WHERE|JOIN)\b).)*)\s*;?\s*$/i;
const sqlCasing = /^\s*(?:DELETE\s+FROM|UPDATE\s.*\sSET)\s/;
function writesEveryRow(text, path) {
  if (!/\b(?:delete|update)\b/i.test(text)) return false;
  const tokens = [...text.matchAll(sqlTokens[todoSyntax(path) === "hash" ? "hash" : "c"])];
  return tokens.some((token) => {
    const [literal] = token;
    if (!/^["'`]/.test(literal) || literal.length < 2 || literal.at(-1) !== literal[0]) return false;
    const before = text.slice(0, token.index);
    // More SQL may be joined to the string, or chained as in knex.raw(...).where().
    if (/\+\s*$/.test(before) || /^\s*(?:\+|\\|$|["'`])/.test(text.slice(token.index + literal.length))) return false;
    const sql = literal.slice(1, -1);
    return unfilteredStatement.test(sql) && (sqlCasing.test(sql) || queryCall.test(before));
  });
}

const localUrl = /\b[a-z][a-z\d+.-]*:\/\/(?:[^\s/@]+@)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?![.\w-])/i;
const localServiceHost = /(?:^|[\s"'`{,])[\w-]+_(?:HOST|HOSTNAME|ENDPOINT)["']?\s*[:=]\s*["']?(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?![.\w-])/i;
// An nginx upstream member such as `server 127.0.0.1:8080;` names a backend
// without a URL scheme. A `listen 127.0.0.1:8080;` bind address is not one.
const localUpstream = /^\s*server\s+(?:localhost|127\.0\.0\.1|0\.0\.0\.0)(?![.\w-])(?::\d+)?(?:\s|;|$)/i;
const nginxConfigPath = (path) => /(?:^|\/)nginx[^/]*\.conf$/i.test(path);
const localConfigName = /(?:^|[._-])(?:dev|development|local|test|override)(?:[._-]|$)/i;
function netlifyDevLines(file) {
  const lines = new Set();
  if (!/(?:^|\/)netlify\.toml$/i.test(file.path)) return lines;
  let development = false;
  for (const {kind, text, new: line} of file.lines) {
    if (kind === "hunk") development = false;
    else if (kind !== "remove") {
      if (/^\s*\[/.test(text)) development = /^\s*\[+dev(?:[.\]]|$)/i.test(text);
      if (development && kind === "add") lines.add(line);
    }
  }
  return lines;
}
const productionConfigPath = (path) =>
  !isTest(path) &&
  !localConfigName.test(path.split("/").at(-1)) &&
  !/(^|\/)(?:docs?|examples?)(\/|$)/i.test(path) &&
  !/(^|\/)readme(?:\.[^/]*)?$/i.test(path) &&
  !/\.(?:md|mdx)$/i.test(path) &&
  (/^Dockerfile[^/]*$/i.test(path.split("/").pop()) ||
    isWorkflow(path) ||
    /(?:^|\/)(?:docker-)?compose[^/]*\.ya?ml$/i.test(path) ||
    /(?:^|\/)\.env\.prod[^/]*$/i.test(path) ||
    nginxConfigPath(path) ||
    /(?:^|\/)(?:\.gitlab-ci|azure-pipelines)\.ya?ml$/i.test(path) ||
    /(?:^|\/)\.circleci\/config\.ya?ml$/i.test(path) ||
    /(?:^|\/)(?:netlify\.toml|vercel\.json)$/i.test(path));

// RFC 1918 hosts. A CIDR range such as 10.0.0.0/16 describes a network, not a host.
const ipv4Octet = String.raw`(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)`;
const privateIpv4 = new RegExp(String.raw`(?<![\w.])(?:10(?:\.${ipv4Octet}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.${ipv4Octet}){2}|192\.168(?:\.${ipv4Octet}){2})(?![\w.]|\/\d)`);
const exampleMarker = /(?:^|[^a-z])(?:examples?|samples?|placeholders?|dummy)(?![a-z])|\be\.g\./i;
const privateIpConfigPath = (path) => {
  const name = path.split("/").at(-1);
  if (isTest(path) || documentationOrFixturePath(path) || /(^|\/)examples?(\/|$)/i.test(path) ||
      localConfigName.test(name) || /(?:^|[._-])(?:example|sample|template|dist)(?:[._-]|$)/i.test(name)) return false;
  return productionConfigPath(path) || /(?:^|\/)\.env(?:\.[^/]+)?$/i.test(path) ||
    (/\.(?:ya?ml|json|toml|ini|cfg|conf|properties|tf|tfvars|hcl)$/i.test(name) &&
      /(?:^|\/)(?:config|configs|deploy|deployment|infra|k8s|kubernetes|helm|charts|terraform|ansible)\//i.test(path));
};

// The range of the first private address on a configuration line, ignoring comments and example lines.
function privateIpRange(text, path) {
  if (/^\s*;/.test(text) || exampleMarker.test(text)) return null;
  const code = /\.json$/i.test(path) ? text : text.replace(/(?:^|\s)#.*$/, "");
  const address = privateIpv4.exec(code)?.[0];
  if (!address) return null;
  return address.startsWith("10.") ? "10.0.0.0/8" : address.startsWith("172.") ? "172.16.0.0/12" : "192.168.0.0/16";
}

const graphqlFlagName = /^(?:GRAPHQL_)?(?:ENABLE_)?(?:INTROSPECTION|PLAYGROUND|GRAPHIQL)$/i;
const graphqlProperty = /(?:^|[,{])\s*(?:(?:enable_?)?introspection|playground|graphiql)\s*:\s*true(?=\s*(?:[,}]|$))/i;
function graphqlLiteralProperty(text, path) {
  if (!/(?:introspection|playground|graphiql)["']?\s*:/i.test(text)) return false;
  const yaml = /\.ya?ml$/i.test(path);
  const python = /\.py$/i.test(path);
  const tokens = yaml || python ? pythonPathTokens : jsPathTokens;
  const code = text.replace(tokens, (token, offset) => {
    if (token.startsWith("//") || token.startsWith("/*") || ((yaml || python) && token.startsWith("#"))) return " ";
    if (/^(["'])(?:(?:enable_?)?introspection|playground|graphiql)\1$/i.test(token) &&
        /^\s*:/.test(text.slice(offset + token.length))) return token.slice(1, -1);
    return "_";
  });
  return graphqlProperty.test(code);
}
function graphqlDeploymentSetting(file) {
  const yaml = /\.ya?ml$/i.test(file.path);
  const dockerfile = /^Dockerfile[^/]*$/i.test(file.path.split("/").at(-1));
  if (!yaml && !dockerfile) return null;
  let envIndent = null;
  let envItem = null;
  let inConfigMap = false;
  let configMapDataIndent = null;
  const enabled = (name, value) =>
    graphqlFlagName.test(name || "") &&
    /^true$/i.test(String(value ?? "").replace(/^(['"])(.*)\1$/, "$2").trim());
  const finishItem = () => envItem && enabled(envItem.name, envItem.value) &&
    (envItem.nameAdded || envItem.valueAdded)
    ? { line: envItem.nameAdded ? envItem.nameLine : envItem.valueLine }
    : null;
  if (dockerfile) {
    for (const entry of file.lines) {
      if (entry.kind !== "add") continue;
      const instruction = /^\s*ENV\s+(.+?)\s*$/i.exec(entry.text);
      if (!instruction) continue;
      const value = instruction[1].replace(/\s+#.*$/, "");
      const assignments = /(?:^|\s)([A-Z0-9_]+)=(?:"([^"]*)"|'([^']*)'|([^\s]+))/g;
      for (const match of value.matchAll(assignments)) {
        if (enabled(match[1], match[2] ?? match[3] ?? match[4]))
          return { line: entry.new };
      }
      const legacy = /^([A-Z0-9_]+)\s+(?:"([^"]*)"|'([^']*)'|(\S+))$/.exec(value);
      if (legacy && enabled(legacy[1], legacy[2] ?? legacy[3] ?? legacy[4]))
        return { line: entry.new };
    }
    return null;
  }
  for (const entry of file.lines) {
    if (entry.kind === "hunk") {
      // Git may put the unchanged env: opener in the hunk heading when its
      // three context lines no longer include the opener itself.
      const heading = entry.text.slice(entry.text.lastIndexOf("@@") + 2).trim();
      if (/^(?:env|environment):\s*$/i.test(heading)) envIndent = 0;
      continue;
    }
    if (entry.kind === "remove") continue;
    const { text } = entry;
    const indent = text.search(/\S/);
    if (indent < 0) continue;

    if (/^\s*---\s*(?:#.*)?$/.test(text)) {
      inConfigMap = false;
      configMapDataIndent = null;
    }
    const kind = /^\s*kind:\s*["']?([A-Za-z]+)["']?\s*(?:#.*)?$/i.exec(text);
    if (kind) {
      inConfigMap = kind[1].toLowerCase() === "configmap";
      configMapDataIndent = null;
    }
    if (inConfigMap && /^\s*data:\s*(?:#.*)?$/i.test(text)) {
      configMapDataIndent = indent;
      continue;
    }
    if (configMapDataIndent !== null && indent <= configMapDataIndent) {
      configMapDataIndent = null;
    }
    if (inConfigMap && configMapDataIndent !== null) {
      const dataEntry = /^\s*(["']?)([A-Z0-9_]+)\1\s*:\s*(.+?)\s*(?:#.*)?$/i.exec(text);
      if (entry.kind === "add" && dataEntry && enabled(dataEntry[2], dataEntry[3]))
        return { line: entry.new };
    }

    const inline = /^\s*(?:env|environment)\s*:\s*([\[{])(.*)([\]}])\s*(?:#.*)?$/i.exec(text);
    if (entry.kind === "add" && inline) {
      if (inline[1] === "{") {
        const settings = /(?:^|,)\s*["']?([A-Z0-9_]+)["']?\s*:\s*(["'][^"']*["']|[^,}]+)\s*(?=,|$)/ig;
        for (const match of inline[2].matchAll(settings)) {
          if (enabled(match[1], match[2])) return { line: entry.new };
        }
      } else {
        for (const item of inline[2].split(",")) {
          const scalar = item.trim().replace(/^(['"])(.*)\1$/, "$2");
          const match = /^([A-Z0-9_]+)\s*=\s*(.+)$/.exec(scalar);
          if (match && enabled(match[1], match[2])) return { line: entry.new };
        }
      }
    }

    if (/^\s*(?:env|environment):\s*(?:#.*)?$/i.test(text)) {
      const prior = finishItem();
      if (prior) return prior;
      envIndent = indent;
      envItem = null;
      continue;
    }
    if (envIndent === null) continue;
    if (indent <= envIndent) {
      const prior = finishItem();
      if (prior) return prior;
      envIndent = null;
      envItem = null;
      continue;
    }

    const list = /^\s*-\s*(.*)$/.exec(text);
    if (list) {
      const prior = finishItem();
      if (prior) return prior;
      envItem = null;
      const scalar = list[1].trim().replace(/^(['"])(.*)\1$/, "$2");
      const compose = /^([A-Z0-9_]+)\s*=\s*(.+)$/.exec(scalar);
      if (entry.kind === "add" && compose && enabled(compose[1], compose[2]))
        return { line: entry.new };
      const name = /^name:\s*["']?([A-Z0-9_]+)["']?\s*(?:#.*)?$/i.exec(scalar);
      const value = /^value:\s*(.+?)\s*(?:#.*)?$/i.exec(scalar);
      if (name || value) envItem = {
        indent, name: name?.[1], value: value?.[1],
        nameAdded: !!name && entry.kind === "add",
        valueAdded: !!value && entry.kind === "add",
        nameLine: name && entry.kind === "add" ? entry.new : null,
        valueLine: value && entry.kind === "add" ? entry.new : null,
      };
      continue;
    }

    if (envItem && indent <= envItem.indent) {
      const prior = finishItem();
      if (prior) return prior;
      envItem = null;
    }
    const itemName = /^\s*name:\s*["']?([A-Z0-9_]+)["']?\s*(?:#.*)?$/i.exec(text);
    const itemValue = /^\s*value:\s*(.+?)\s*(?:#.*)?$/i.exec(text);
    if (envItem && itemName) {
      envItem.name = itemName[1];
      envItem.nameAdded = entry.kind === "add";
      envItem.nameLine = entry.kind === "add" ? entry.new : null;
    } else if (envItem && itemValue) {
      envItem.value = itemValue[1];
      envItem.valueAdded = entry.kind === "add";
      envItem.valueLine = entry.kind === "add" ? entry.new : null;
    }

    const mapping = /^\s*(["']?)([A-Z0-9_]+)\1\s*:\s*(.+?)\s*(?:#.*)?$/i.exec(text);
    if (entry.kind === "add" && mapping && enabled(mapping[2], mapping[3]))
      return { line: entry.new };
  }
  return finishItem();
}
function graphqlPythonViewSetting(file) {
  if (!/\.py$/i.test(file.path)) return null;
  let inCall = false;
  let depth = 0;
  let callWasAdded = false;
  let callStartLine = null;
  for (const entry of file.lines) {
    if (entry.kind === "hunk") {
      // Git may put the opening call in the hunk heading instead of the body.
      inCall = /@@\s+[^#"'\n]*\bGraphQLView\s*\.\s*as_view\s*\(\s*$/.test(entry.text);
      depth = inCall ? 1 : 0;
      callWasAdded = false;
      callStartLine = null;
      continue;
    }
    if (entry.kind === "remove") continue;
    const text = entry.text.replace(pythonPathTokens, (token) => token.startsWith("#") ? "" : "_");
    if (!inCall) {
      const start = /\bGraphQLView\s*\.\s*as_view\s*\(/i.exec(text);
      if (!start) continue;
      inCall = true;
      callWasAdded = entry.kind === "add";
      callStartLine = entry.new ?? null;
      const call = text.slice(start.index + start[0].length - 1);
      depth = (call.match(/\(/g) || []).length - (call.match(/\)/g) || []).length;
    } else {
      depth += (text.match(/\(/g) || []).length - (text.match(/\)/g) || []).length;
    }
    if (inCall && /\bgraphiql\s*=\s*True\b/i.test(text) &&
        (entry.kind === "add" || callWasAdded)) {
      return { line: entry.kind === "add" ? entry.new : callStartLine };
    }
    if (inCall && depth <= 0) {
      inCall = false;
      depth = 0;
      callWasAdded = false;
      callStartLine = null;
    }
  }
  return null;
}

const disabledTlsVerification = /\b(?:rejectUnauthorized\s*:\s*false|verify\s*=\s*False|NODE_TLS_REJECT_UNAUTHORIZED\s*=\s*["']?0)/;
const goDisablesVerification = /\bInsecureSkipVerify\s*(?::|=(?!=))\s*true\b/;
const curlArgumentOption = /^--(?:config|cookie(?:-jar)?|data(?:-ascii|-binary|-raw|-urlencode)?|form(?:-string)?|header|output|proxy|proxy-header|request|upload-file|url|user|user-agent|write-out)$/;
const curlShortOption = /^-[#012346aBfgGiIjJlLMnNOpqRsSvVZ]*([A-Za-z])(.*)$/;
const curlShortArgumentOption = /^[AbcCdDeEFHKmoPQrtTuUwxXyYz]$/;

// Inspect simple command lines. Quoted arguments are kept together so text in
// a header, command description, or other argument does not become a flag.
function curlDisablesVerification(text) {
  if (!/\bcurl(?:\.exe)?\b/i.test(text)) return false;
  const command = text.trimStart().replace(/^(?:RUN\s+|(?:-\s+)?run:\s*|-\s+)/, "");
  const tokens = command.match(/(?:[^\s;&|"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|[;&|]+/g) ?? [];
  let atCommand = true;
  let inCurl = false;
  let consumeValue = false;
  for (const token of tokens) {
    if (/^[;&|]+$/.test(token)) {
      atCommand = true;
      inCurl = consumeValue = false;
      continue;
    }
    if (token.startsWith("#")) break;
    const argument = token.replace(/^("|')(.*)\1$/, "$2");
    if (atCommand) {
      if (/^(?:if|then|do|!|command|exec|sudo)$|^[A-Za-z_][A-Za-z_0-9]*=/.test(argument)) continue;
      inCurl = /(?:^|[/\\])curl(?:\.exe)?$/i.test(argument);
      atCommand = false;
    } else if (inCurl) {
      if (consumeValue) {
        consumeValue = false;
        continue;
      }
      if (argument === "--") inCurl = false;
      const shortOption = curlShortOption.exec(argument);
      if (argument === "--insecure" || shortOption?.[1] === "k") return true;
      consumeValue = curlArgumentOption.test(argument) ||
        (shortOption?.[2] === "" && curlShortArgumentOption.test(shortOption[1]));
    }
  }
  return false;
}

// wget has no short form of --no-check-certificate, so the long flag is enough.
function wgetDisablesVerification(text) {
  if (!/\bwget(?:\.exe)?\b/i.test(text)) return false;
  const command = text.trimStart().replace(/^(?:RUN\s+|(?:-\s+)?run:\s*|-\s+)/, "");
  const tokens = command.match(/(?:[^\s;&|"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|[;&|]+/g) ?? [];
  let atCommand = true;
  let inWget = false;
  for (const token of tokens) {
    if (/^[;&|]+$/.test(token)) {
      atCommand = true;
      inWget = false;
      continue;
    }
    if (token.startsWith("#")) break;
    const argument = token.replace(/^("|')(.*)\1$/, "$2");
    if (atCommand) {
      if (/^(?:if|then|do|!|command|exec|sudo)$|^[A-Za-z_][A-Za-z_0-9]*=/.test(argument)) continue;
      inWget = /(?:^|[/\\])wget(?:\.exe)?$/i.test(argument);
      atCommand = false;
    } else if (inWget) {
      if (argument === "--") inWget = false;
      else if (argument === "--no-check-certificate") return true;
    }
  }
  return false;
}

const shellScriptPath = (path) =>
  /\.(?:sh|bash)$/i.test(path) || /(?:^|\/)Dockerfile[^/]*$/i.test(path) || isWorkflow(path);
const downloadCommand = /(?:^|[/\\])(?:curl|wget)(?:\.exe)?$/i;
const pipedShell = /^(?:\S*\/)?(?:ba|da|z|k)?sh$/;
// sh -c "$(curl ...)" and bash <(curl ...) run a download without a pipe.
const substitutedDownload = /^(?:"?\$\(|`|<\()\s*(?:\S*\/)?(?:curl|wget)(?:\s|$)/;

// Inspect simple command lines for a download that a shell runs as it arrives,
// either through a pipe or through command or process substitution.
function pipesDownloadToShell(text) {
  if (!/\b(?:curl|wget)\b/.test(text)) return false;
  const command = text.trimStart()
    .replace(/^(?:RUN\s+|(?:-\s+)?run:\s*|-\s+)/, "")
    .replace(/^(["'])(.*)\1\s*$/, "$2");
  const tokens = command.match(/(?:[^\s;&|"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|[;&|]+/g) ?? [];
  let atCommand = true;
  let downloading = false;
  let inShell = false;
  for (const token of tokens) {
    if (/^[;&|]+$/.test(token)) {
      // Only a plain pipe carries the download into the next command.
      if (token !== "|") downloading = false;
      atCommand = true;
      inShell = false;
      continue;
    }
    if (token.startsWith("#")) break;
    const argument = token.replace(/^("|')(.*)\1$/, "$2");
    if (atCommand) {
      if (/^(?:if|then|else|do|!|command|exec|sudo|env|time)$|^[A-Za-z_][A-Za-z_0-9]*=|^-/.test(argument)) continue;
      atCommand = false;
      if (downloadCommand.test(argument)) downloading = true;
      else if (pipedShell.test(argument)) {
        if (downloading) return true;
        inShell = true;
      }
    } else if (inShell && substitutedDownload.test(token)) return true;
  }
  return false;
}
const worldWritableMode = /^(?:0*(?:777|666)|(?:a|ugo)[+=]rwx?)$/;
// Permission bits written as an octal literal in code, such as
// fs.chmodSync(path, 0o777) or os.chmod(path, 0o666).
const permissiveModeLiteral = /^(?:0o0*|0)(?:777|666)$/i;
const modeAssignment = /\b(?:[\w$]*mode|permissions?)\s*[:=]\s*(?:0o0*|0)(?:777|666)\s*(?=[,;}\n]|$)/i;
const modeCall = /\b(chmod|fchmod|lchmod|mkdir|mkdirAll|mkfifo|openFile|writeFile)(?:Sync)?\s*\(/gi;

function assignsWorldWritableMode(text, path) {
  if (!/0(?:o0*)?(?:777|666)/i.test(text)) return false;
  const code = text.replace(pythonPath(path) || rubyPath(path) ? pythonTokens : jsPathTokens, '""');
  if (modeAssignment.test(code)) return true;
  for (const match of code.matchAll(modeCall)) {
    const args = callArguments(code, match.index + match[0].length);
    const index = /^(openFile|writeFile)$/i.test(match[1]) ? 2 : 1;
    if (permissiveModeLiteral.test(args[index]?.trim() ?? "")) return true;
  }
  return false;
}

// Inspect simple chmod commands, including those run by find or xargs. A
// sticky mode such as 1777 is left alone because shared folders like /tmp use it.
function makesWorldWritable(text) {
  if (!/\bchmod\b/.test(text)) return false;
  const command = text.trimStart()
    .replace(/^(?:RUN\s+|(?:-\s+)?run:\s*|-\s+)/, "")
    .replace(/^(["'])(.*)\1\s*$/, "$2");
  const tokens = command.match(/(?:[^\s;&|"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|[;&|]+/g) ?? [];
  let atCommand = true;
  let runsCommand = false;
  let inChmod = false;
  for (const token of tokens) {
    if (/^[;&|]+$/.test(token)) {
      atCommand = true;
      runsCommand = inChmod = false;
      continue;
    }
    if (token.startsWith("#")) break;
    if (inChmod) {
      if (token.startsWith("-")) continue;
      if (worldWritableMode.test(token.replace(/^("|')(.*)\1$/, "$2"))) return true;
      inChmod = false;
    } else if (atCommand && /^(?:if|then|else|do|!|command|exec|sudo)$|^[A-Za-z_][A-Za-z_0-9]*=|^-/.test(token)) {
      continue;
    } else if ((atCommand || runsCommand) && /^(?:\S*\/)?chmod$/.test(token)) {
      inChmod = true;
    } else if (atCommand) {
      runsCommand = /^(?:\S*\/)?(?:find|xargs)$/.test(token);
    }
    atCommand = false;
  }
  return false;
}

// Pod and container settings that grant more access than a workload needs.
// Kept to literal YAML lines; Helm expressions, anchors and aliases are not resolved.
const kubernetesEscalations = [
  [
    "high",
    /^\s*(?:-\s+)?privileged\s*:\s*(?:true|True|TRUE)(?:\s+#.*)?\s*$/,
    "A container runs in privileged mode",
    "An added line sets privileged: true, which gives the container access to all host devices and kernel capabilities.",
    "Remove privileged mode, or grant only the specific capabilities the workload needs.",
  ],
  [
    "high",
    /^\s*(?:-\s+)?hostNetwork\s*:\s*(?:true|True|TRUE)(?:\s+#.*)?\s*$/,
    "A pod shares the host network namespace",
    "An added line sets hostNetwork: true, so the pod uses the node's network interfaces and ports.",
    "Remove hostNetwork and expose the workload through a Service or ingress instead.",
  ],
  [
    "high",
    /^\s*(?:-\s+)?hostPID\s*:\s*(?:true|True|TRUE)(?:\s+#.*)?\s*$/,
    "A pod shares the host process namespace",
    "An added line sets hostPID: true, so the pod can see and signal processes on the node.",
    "Remove hostPID unless the workload has a reviewed reason to inspect node processes.",
  ],
  [
    "medium",
    /^\s*(?:-\s+)?allowPrivilegeEscalation\s*:\s*(?:true|True|TRUE)(?:\s+#.*)?\s*$/,
    "A container allows privilege escalation",
    "An added line sets allowPrivilegeEscalation: true, so a process can gain more privileges than its parent.",
    "Set allowPrivilegeEscalation: false unless the container is reviewed and needs setuid or setgid binaries.",
  ],
  [
    "medium",
    /^\s*(?:-\s+)?runAsUser\s*:\s*0(?:\s+#.*)?\s*$/,
    "A container runs as the root user",
    "An added line sets runAsUser: 0, which runs the container process as root.",
    "Run as a non-root numeric user, for example with runAsNonRoot: true and a non-zero runAsUser.",
  ],
];

const kubernetesPath =
  /(?:^|\/)(?:\.?k8s|\.?kube|kubernetes|manifests?|kustomize|helm|overlays?|templates?|deploy(?:ments?)?|infra)\//i;
const kubernetesName =
  /(?:^|\/)(?:[\w.-]*[-_.])?(?:deployment|statefulset|daemonset|replicaset|replicationcontroller|cronjob|deploymentconfig|rollout|pod)(?:[-_.][\w.-]*)?\.ya?ml$/i;
const kubernetesExcluded = (path) =>
  /^(?:docker-)?compose[^/]*\.ya?ml$/i.test(path.split("/").pop()) ||
  /^values(?:[-_.][\w.-]*)?\.ya?ml$/i.test(path.split("/").pop());
const kubernetesKind = /^kind\s*:\s*(?:Pod|Deployment|StatefulSet|DaemonSet|ReplicaSet|ReplicationController|CronJob|Job|DeploymentConfig|Rollout|PodTemplate)(?:\s+#.*)?\s*$/;

// YAML manifests under the usual Kubernetes or Helm paths, files named after a
// workload kind, and YAML files whose visible lines show a Kubernetes resource header.
function kubernetesManifest(file) {
  if (!/\.ya?ml$/i.test(file.path) || kubernetesExcluded(file.path)) return false;
  if (kubernetesPath.test(file.path) || kubernetesName.test(file.path)) return true;
  let apiVersion = false;
  let kind = false;
  for (const line of file.lines) {
    if (line.kind === "remove") continue;
    if (/^apiVersion\s*:/.test(line.text)) apiVersion = true;
    else if (kubernetesKind.test(line.text)) kind = true;
  }
  return apiVersion && kind;
}

// Report one finding per file for the most severe added escalation.
function kubernetesEscalation(file) {
  let found = null;
  for (const { kind, text, new: line } of file.lines) {
    if (kind !== "add") continue;
    for (const [severity, pattern, title, reason, action] of kubernetesEscalations) {
      if (!pattern.test(text)) continue;
      if (!found || severityRank[severity] > severityRank[found.severity])
        found = { severity, line, title, reason, action };
      break;
    }
  }
  return found;
}

const k8sEmptyResources = /^\s*(?:resources|limits)\s*:\s*\{\s*\}(?:\s+#.*)?$/;
const k8sContainerList = /^(\s*)(?:containers|initContainers)\s*:(?:\s+#.*)?$/;
const k8sLimitEntry = /^\s*(?:cpu|memory|ephemeral-storage|nvidia\.com\/\S+)\s*:\s*\S+/;
const k8sInlineLimits = /\blimits\s*:\s*\{[^}]*\S[^}]*\}/;

function missingKubernetesResourceLimits(file) {
  if (file.status === "deleted") return null;
  // Ephemeral containers cannot specify resources. A path alone (e.g. infra/)
  // also does not establish that an empty map belongs to a workload.
  let workload = false;
  let ephemeral = false;
  let resourceBlock = false;
  const scoped = [];
  for (const entry of file.lines) {
    const { kind, text, new: line } = entry;
    if (kind === "hunk") {
      workload = ephemeral = resourceBlock = false;
      scoped.push(entry);
      continue;
    }
    if (/^\s*ephemeralContainers\s*:/.test(text)) ephemeral = true;
    if (k8sContainerList.test(text)) {
      workload = true;
      ephemeral = false;
    }
    if (/^\s*resources\s*:/.test(text)) resourceBlock = true;
    if (ephemeral || !(workload || resourceBlock)) continue;
    scoped.push(entry);
    if (kind === "add" && workload && k8sEmptyResources.test(text)) {
      return {
        line,
        title: "A Kubernetes container sets empty resource limits",
        reason: "An added line sets resources: {} or limits: {}, leaving CPU and memory unbounded.",
        action: "Set CPU and memory limits under resources.limits so a single container cannot exhaust node resources.",
      };
    }
  }

  let removedLimitsLine = null;
  let addedLimits = false;
  let deletedItemIndent = null;
  for (const { kind, text, old: oldLine, new: newLine } of scoped) {
    // A removed list item takes its nested resources with it. Keep the
    // outer indentation even when a child (such as env) is itself a list.
    const indent = text.search(/\S/);
    if (kind === "remove" && deletedItemIndent !== null && (indent < 0 || indent > deletedItemIndent)) continue;
    deletedItemIndent = kind === "remove" && /^\s*-\s+/.test(text) ? indent : null;
    if (kind === "remove" && /^\s*limits\s*:(?:\s+#.*)?$/.test(text) && removedLimitsLine === null)
      removedLimitsLine = newLine ?? oldLine;
    if (kind === "add" && (/^\s*limits\s*:(?!\s*\{\s*\})/.test(text) || k8sInlineLimits.test(text)))
      addedLimits = true;
  }
  if (removedLimitsLine !== null && !addedLimits) {
    return {
      line: removedLimitsLine,
      title: "Kubernetes resource limits were removed",
      reason: "A removed limits block leaves the container without CPU or memory bounds in this patch.",
      action: "Keep CPU and memory limits under resources.limits, or confirm they are set by a LimitRange or overlay.",
    };
  }

  const isNewFile = file.status === "added";
  let listIndent = -1;
  let container = null;

  const checkContainer = (complete) => {
    if (!container || !complete || !container.added || !container.hasImage || container.hasLimits) return null;
    return {
      line: container.line,
      title: "A Kubernetes container has no resource limits",
      reason: "An added container definition specifies an image without resources.limits, so it can consume unbounded node CPU or memory.",
      action: "Add resources.limits (cpu and memory) to the container, or confirm defaults are enforced by a namespace LimitRange.",
    };
  };

  for (const entry of file.lines) {
    if (entry.kind === "remove") continue;
    if (entry.kind === "hunk") {
      const found = checkContainer(isNewFile);
      if (found) return found;
      container = null;
      listIndent = -1;
      continue;
    }
    const text = entry.text;
    const trimmed = text.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = text.search(/\S/);

    const listMatch = k8sContainerList.exec(text);
    if (listMatch) {
      const found = checkContainer(true);
      if (found) return found;
      container = null;
      listIndent = listMatch[1].length;
      continue;
    }

    if (listIndent >= 0 && indent <= listIndent && !trimmed.startsWith("-")) {
      const found = checkContainer(true);
      if (found) return found;
      container = null;
      listIndent = -1;
      continue;
    }

    if (listIndent >= 0) {
      const itemMatch = /^(\s*)-\s+(.*)$/.exec(text);
      if (itemMatch && (!container || itemMatch[1].length <= container.indent)) {
        const found = checkContainer(true);
        if (found) return found;
        container = {
          indent: itemMatch[1].length,
          line: entry.new,
          added: entry.kind === "add",
          hasImage: /^image\s*:\s*\S+/.test(itemMatch[2]),
          hasLimits: false,
          inResources: false,
          resourcesIndent: -1,
          inLimits: false,
          limitsIndent: -1,
        };
        continue;
      }
      if (container) {
        if (/^\s*image\s*:\s*\S+/.test(text)) container.hasImage = true;
        if (k8sInlineLimits.test(text)) container.hasLimits = true;
        if (/^\s*resources\s*:/.test(text)) {
          container.inResources = true;
          container.resourcesIndent = indent;
          container.inLimits = false;
          if (/\{\{/.test(text)) container.hasLimits = true;
        } else if (container.inResources) {
          if (indent <= container.resourcesIndent) {
            container.inResources = false;
            container.inLimits = false;
          } else if (/\{\{/.test(text)) {
            container.hasLimits = true;
          } else if (/^\s*limits\s*:(?!\s*\{\s*\})/.test(text)) {
            container.inLimits = true;
            container.limitsIndent = indent;
          } else if (container.inLimits) {
            if (indent <= container.limitsIndent) container.inLimits = false;
            else if (k8sLimitEntry.test(text)) container.hasLimits = true;
          }
        }
      }
    }
  }
  return checkContainer(isNewFile);
}

const rubyPath = (path) => /\.rb$/i.test(path);
const jvmPath = (path) => /\.(?:java|kt)$/i.test(path);
const jsCsrfDisabled = /(?<![\w$.])(?:csrf(?:Protection|_protection)?|enableCsrf)\s*:\s*false\b/i;
const pyCsrfDisabled = /\bWTF_CSRF_(?:ENABLED|CHECK_DEFAULT)\b(?:\s*\])?\s*=\s*False\b|(?<![\w.])@\s*csrf(?:_|\.)exempt\b|(?<![\w.])csrf_exempt\s*\(/;
const rbCsrfSkip = /(?<![\w.])skip_before_(?:action|filter)\s+:verify_authenticity_token\b/;
const jvmCsrfDisabled = /\.csrf\s*\(\s*\)\s*\.\s*disable\s*\(|\.csrf\s*\([^()]{0,200}(?:\.\s*disable\s*\(\s*\)|::\s*disable)\s*\)|\.csrf\s*\{[^{}]{0,200}\.\s*disable\s*\(\s*\)[^{}]{0,40}\}/;

function disabledCsrf(file) {
  const path = file.path;
  const isJs = dynamicCodePath(path);
  const isPy = pythonPath(path);
  const isRb = rubyPath(path);
  const isJvm = jvmPath(path);
  if (!isJs && !isPy && !isRb && !isJvm) return null;

  let removedLine = null;
  let restoredProtection = false;

  for (const { kind, text, old: oldLine, new: newLine } of file.lines) {
    if (kind === "hunk") continue;
    if (isJs && kind === "add" && /csrf/i.test(text)) {
      const code = text.replace(jsPathTokens, (token) => {
        if (/^(?:\/\/|\/\*)/.test(token)) return "";
        return /^(["'])(?:csrf(?:Protection|_protection)?|enableCsrf)\1$/i.test(token) ? "csrf" : '""';
      });
      if (jsCsrfDisabled.test(code)) return { line: newLine, removed: false };
    }
    if (isPy && /csrf/i.test(text)) {
      if (kind === "remove" && /CsrfViewMiddleware/.test(text) && !/^\s*#/.test(text)) {
        if (removedLine === null) removedLine = newLine ?? oldLine;
      } else if (kind === "add") {
        if (/CsrfViewMiddleware/.test(text) && !/^\s*#/.test(text)) restoredProtection = true;
        const code = text.replace(pythonTokens, (token) => {
          if (token[0] === "#") return "";
          return /^(["'])WTF_CSRF_(?:ENABLED|CHECK_DEFAULT)\1$/.test(token) ? token.slice(1, -1) : '""';
        });
        if (pyCsrfDisabled.test(code)) return { line: newLine, removed: false };
      }
    }
    if (isRb && /(?:protect_from_forgery|verify_authenticity_token)/.test(text)) {
      const code = text.replace(pythonTokens, (token) => (token[0] === "#" ? "" : '""'));
      if (kind === "remove" && /\bprotect_from_forgery\b/.test(code)) {
        if (removedLine === null) removedLine = newLine ?? oldLine;
      } else if (kind === "add") {
        if (/\bprotect_from_forgery\b/.test(code)) restoredProtection = true;
        if (rbCsrfSkip.test(code)) return { line: newLine, removed: false };
      }
    }
    if (isJvm && kind === "add" && /csrf/i.test(text)) {
      const code = text.replace(javaCommentOrString, (token) => (token[0] === "/" ? "" : '""'));
      if (jvmCsrfDisabled.test(code)) return { line: newLine, removed: false };
    }
  }

  if (removedLine !== null && !restoredProtection) return { line: removedLine, removed: true };
  return null;
}

const taskMarker = /\b(?:TODO|FIXME|HACK)\b/i;
const taskReference = /#\d+\b|\b[A-Z][A-Z0-9_]*-\d+\b/;

// Some comment delimiters are ordinary operators or arguments in other languages.
function todoSyntax(path) {
  if (/\.(?:py|pyi|sh|bash|zsh|fish|rb|ya?ml|toml)$/i.test(path) || /(?:^|\/)Dockerfile(?:$|\.)/i.test(path)) return "hash";
  if (/\.(?:[cm]?[jt]sx?|java|c|h|cc|cpp|hpp|cs|go|rs|swift|kt)$/i.test(path)) return "c";
  if (/\.(?:sql|lua)$/i.test(path)) return "dash";
  return "mixed";
}

function hasUntrackedTodo(text, syntax) {
  if (!taskMarker.test(text)) return false;
  // Only consider references in the comment, not a string earlier on the line.
  let quote = "";
  const first = text.search(/\S/);
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === "\\") i++;
      else if (char === quote) quote = "";
    } else if (char === "'" || char === '"' || char === "`") {
      quote = char;
    } else if ((syntax !== "hash" && text.startsWith("/*", i)) ||
               (syntax === "mixed" && text.startsWith("<!--", i))) {
      const end = char === "/" ? "*/" : "-->";
      const close = text.indexOf(end, i + 2);
      const comment = text.slice(i, close < 0 ? undefined : close);
      if (taskMarker.test(comment) && !taskReference.test(comment)) return true;
      if (close < 0) return false;
      i = close + end.length - 1;
    } else {
      const spaced = i === 0 || /\s/.test(text[i - 1]);
      const slashComments = syntax === "c" || syntax === "mixed";
      const hashComment = (syntax === "hash" || syntax === "mixed") && char === "#" && spaced;
      const dashComment = text.startsWith("--", i) &&
        (syntax === "dash" || (syntax === "mixed" && spaced && /\s/.test(text[i + 2] ?? "")));
      if ((slashComments && text.startsWith("//", i)) ||
          (syntax !== "hash" && char === "*" && i === first) || hashComment || dashComment) {
        const comment = text.slice(i);
        return taskMarker.test(comment) && !taskReference.test(comment);
      }
    }
  }
  return false;
}

const dynamicCodePath = (path) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);
const legacyDynamicCode = /\b(?:eval|exec)\s*\(/;
const dynamicCodeJs = /\bnew\s+Function\s*\(|(?:\bshell|["']shell["'])\s*:\s*true\b/;
// A timer whose first argument is a string runs it as code. Strings are already reduced to ''.
const timerString = /(?:(?<![\w$.])|(?<=\b(?:window|globalThis|self)\s*\.\s*))set(?:Timeout|Interval)\s*\(\s*''\s*[,)+]/;
const debugLeftover = /(?<![\w$.])(?:debugger\s*(?:;|$|\/[/*]|\})|console\s*\.\s*log\s*\()/;

function debugLeftoverCheck(path) {
  if (isTest(path) || /(^|\/)bin\//.test(path)) return null;
  if (dynamicCodePath(path)) return (text) => debugLeftover.test(text);
  if (pythonPath(path))
    return (text) => /(?<![\w.])(?:pdb\s*\.\s*set_trace|(?=breakpoint)(?<!\bdef\s+)breakpoint)\s*\(\s*\)/.test(text.replace(pythonTokens, "_"));
  if (/\.rb$/i.test(path) && !/_spec\.rb$/i.test(path))
    return (text) => /(?<![\w.$@:])binding\s*\.\s*pry(?![\w!?])/.test(text.replace(pythonTokens, "_"));
  return null;
}

function runsDynamicJavaScript(text) {
  if (!/\b(?:eval|exec|execSync|Function|shell|setTimeout|setInterval)\b/.test(text)) return false;
  let interpolatedExecSync = false;
  let previousTokenEnd = 0;
  const code = text.replace(/\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    (token, offset) => {
      const precedingCode = text.slice(previousTokenEnd, offset);
      previousTokenEnd = offset + token.length;
      if (token.startsWith("/")) return " ";
      if (token.startsWith("`") && /(?<!\\)(?:\\\\)*\$\{/.test(token) &&
          /\bexecSync\s*\(\s*$/.test(precedingCode)) interpolatedExecSync = true;
      return /^["']shell["']$/.test(token) ? token : "''";
    });
  return interpolatedExecSync || legacyDynamicCode.test(code) || dynamicCodeJs.test(code) || timerString.test(code);
}

const prototypeWrite = /(?:\.\s*__proto__|\[\s*["']__proto__["']\s*\]|\bconstructor\s*\.\s*prototype)(?:\s*\.\s*[\w$]+|\s*\[[^\]]*\])*\s*=(?![=>])/;
const requestMergeCall = /(?<![\w$.])(?:Object\s*\.\s*assign|(?:[\w$]+\s*\.\s*)?(?:merge|mergeWith|deepMerge|deepmerge|mergeDeep|defaultsDeep|deepExtend)|(?:_|lodash)\s*\.\s*(?:set|setWith))\s*\(/g;
const directRequestArg = /^\s*(?:req|request|ctx(?:\s*\.\s*(?:req|request))?)\s*\.\s*(?:body|query|params)(?:\s*\.\s*[\w$]+)*\s*$/;
const nullProtoTarget = /^\s*Object\s*\.\s*create\s*\(\s*null\s*\)\s*$/;

function pollutesPrototype(text) {
  if (!/__proto__|\bprototype\b|\b(?:assign|merge\w*|deep\w*|defaultsDeep|set(?:With)?)\s*\(/.test(text)) return false;
  // Blank comments and strings, except the "__proto__" key of a bracket write.
  const code = text.replace(/\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    (token) => /^["']__proto__["']$/.test(token) ? token : " ");
  if (prototypeWrite.test(code)) return true;
  for (const match of code.matchAll(requestMergeCall)) {
    const args = callArguments(code, match.index + match[0].length);
    if (args.length < 2) continue;
    if (/\bassign\s*\($/.test(match[0]) && nullProtoTarget.test(args[0])) continue;
    if (/\bset(?:With)?\s*\($/.test(match[0])) {
      if (directRequestArg.test(args[1])) return true;
      continue;
    }
    if (args.slice(1).some((arg) => directRequestArg.test(arg))) return true;
  }
  return false;
}

const cookiePath = (path) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(path);
const cookieCodeToken = /\/\/.*|\/\*.*?(?:\*\/|$)|(["'`])(?:\\.|(?!\1)[^\\])*?(?:\1|$)/g;
const pythonCookieToken = /#.*|(["'])(?:\\.|(?!\1)[^\\])*?(?:\1|$)/g;

const insecureCookieAttributes = (literals, index) => {
  const attributes = literals[index]?.split(";").slice(1).map(value => value.trim());
  if (!attributes) return false;
  if (attributes.some(value => /^(?:httponly|secure)\s*=\s*false$/i.test(value))) return true;
  return attributes.some(value => /^samesite\s*=\s*none$/i.test(value)) &&
    !attributes.some(value => /^secure(?:\s*=.*)?$/i.test(value));
};

// Helmet options, with their older and newer names.
const disabledHeader = /(?<![\w$.])(?:contentSecurityPolicy|frameguard|xFrameOptions|hsts|strictTransportSecurity|noSniff|xContentTypeOptions|xssFilter|xXssProtection)\s*:\s*false\b/;
const helmetCall = /(?<![\w$.])(?:helmet|fastifyHelmet)\s*\(|\.register\s*\(\s*(?:helmet|fastifyHelmet)\b/;
const withoutLiterals = (text) => text.replace(cookieCodeToken, (token) => token.startsWith("/") ? " " : '""');

function removedHelmet(file) {
  const calls = file.lines.filter(({ kind, text }) => kind !== "hunk" && /helmet/i.test(text) &&
    !/^\s*\*/.test(text) && helmetCall.test(withoutLiterals(text)));
  return calls.every(({ kind }) => kind === "remove") ? calls[0] : undefined;
}

function insecureCookie(text) {
  if (!/cookie/i.test(text) || text.includes("\0")) return false;
  // Keep string boundaries while allowing only whole literal arguments to be read.
  const literals = [];
  const code = text.replace(cookieCodeToken, (token) => {
    if (token.startsWith("/")) return " ";
    const literal = token.length > 1 && token[0] === token.at(-1) && !token.includes("\\") &&
      !(token[0] === "`" && token.includes("${")) ? token.slice(1, -1) : undefined;
    return "\0" + (literals.push(literal) - 1) + "\0";
  });
  for (const match of code.matchAll(/\b(?:setHeader|header|append|set)\s*\(\s*\x00(\d+)\x00\s*,\s*\x00(\d+)\x00\s*\)/gi)) {
    if (literals[match[1]]?.toLowerCase() !== "set-cookie") continue;
    if (insecureCookieAttributes(literals, match[2])) return true;
  }
  for (const match of code.matchAll(/\bres\s*\.\s*cookie\s*\(/g)) {
    const start = match.index + match[0].length;
    const args = callArguments(code, start);
    if (args.length < 3 || code[start + args.join(",").length] !== ")") continue;
    const optionArg = args[2].trim();
    if (!optionArg.startsWith("{") || !optionArg.endsWith("}")) continue;
    const options = new Map();
    let complete = true;
    for (const field of callArguments(optionArg.slice(1, -1), 0).filter((value) => value.trim())) {
      const property = /^\s*(?:([\w$]+)|\x00(\d+)\x00)\s*:\s*(.*?)\s*$/.exec(field);
      if (!property) {
        complete = false;
        options.clear();
        continue;
      }
      options.set(property[1] ?? literals[property[2]], property[3]);
    }
    if (options.get("httpOnly") === "false" || options.get("secure") === "false") return true;
    if (!complete) continue;
    const sameSite = /^\x00(\d+)\x00$/.exec(options.get("sameSite"));
    if (sameSite && literals[sameSite[1]]?.toLowerCase() === "none" && !options.has("secure")) return true;
  }
  return false;
}

function insecurePythonCookie(text) {
  if (!/cookie/i.test(text) || text.includes("\0")) return false;
  const literals = [];
  const code = text.replace(pythonCookieToken, (token) => {
    if (token.startsWith("#")) return " ";
    const literal = token.length > 1 && token[0] === token.at(-1) && !token.includes("\\")
      ? token.slice(1, -1) : undefined;
    return "\0" + (literals.push(literal) - 1) + "\0";
  });
  for (const match of code.matchAll(/\bset_cookie\s*\(/g)) {
    const start = match.index + match[0].length;
    const args = callArguments(code, start);
    if (code[start + args.join(",").length] !== ")") continue;
    const options = new Map();
    let complete = true;
    for (const field of args.filter((value) => value.trim())) {
      if (/^\s*\*\*/.test(field)) {
        complete = false;
        options.clear();
        continue;
      }
      const keyword = /^\s*([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(field);
      if (keyword) options.set(keyword[1].toLowerCase(), keyword[2]);
    }
    if (options.get("httponly") === "False" || options.get("secure") === "False") return true;
    if (!complete) continue;
    const sameSite = /^\x00(\d+)\x00$/.exec(options.get("samesite") ?? "");
    if (sameSite && literals[sameSite[1]]?.toLowerCase() === "none" && options.get("secure") !== "True") return true;
  }
  const headerPair = /\x00(\d+)\x00\s*(?:\]\s*=|:)\s*\x00(\d+)\x00|\.\s*(?:append|set|add)\s*\(\s*\x00(\d+)\x00\s*,\s*\x00(\d+)\x00/gi;
  for (const match of code.matchAll(headerPair)) {
    if (literals[match[1] ?? match[3]]?.toLowerCase() !== "set-cookie") continue;
    if (insecureCookieAttributes(literals, match[2] ?? match[4])) return true;
  }
  return false;
}

const javaPath = (path) => /\.java$/i.test(path);
const javaCommentOrString = /"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|\/\/.*|\/\*.*?(?:\*\/|$)/g;
const jsUnsafeXmlOption = /(?<![\w$.])(?:noent|resolveEntities|dtdload|loadExternalDtd)\s*:\s*true\b/;
const jsXmlOptionKey = /^(['"])(noent|resolveEntities|dtdload|loadExternalDtd)\1$/;
const pythonUnsafeXmlOption = /(?<![\w.])resolve_entities\s*=\s*True\b|\bfeature_external_(?:ges|pes)\s*,\s*True\b/;
const javaXmlOption = /^"(?:[^"\\]*\/)?(?:disallow-doctype-decl|external-(?:general|parameter)-entities)"$/;
const javaUnsafeXmlFeature = /\.\s*setFeature\s*\(\s*"(?:[^"\\]*\/)?(?:disallow-doctype-decl"\s*,\s*(?:false|Boolean\.FALSE)|external-(?:general|parameter)-entities"\s*,\s*(?:true|Boolean\.TRUE))\b|\.\s*setProperty\s*\(\s*(?:XMLInputFactory\s*\.\s*)?(?:SUPPORT_DTD|IS_SUPPORTING_EXTERNAL_ENTITIES)\s*,\s*(?:true|Boolean\.TRUE)\b/;

function parsesUnsafeXml(text, path) {
  if (dynamicCodePath(path)) {
    if (!/(?:noent|resolveEntities|dtdload|loadExternalDtd)/.test(text)) return false;
    const code = text.replace(jsPathTokens, (token) => jsXmlOptionKey.exec(token)?.[2] ?? '""');
    return jsUnsafeXmlOption.test(code);
  }
  if (pythonPath(path)) {
    if (!/(?:resolve_entities|feature_external_)/.test(text)) return false;
    return pythonUnsafeXmlOption.test(text.replace(pythonTokens, '""'));
  }
  if (javaPath(path)) {
    if (!/(?:doctype|external-|SUPPORT_DTD|IS_SUPPORTING_EXTERNAL_ENTITIES)/.test(text)) return false;
    const code = text.replace(javaCommentOrString, (token) => javaXmlOption.test(token) ? token : '""');
    return javaUnsafeXmlFeature.test(code);
  }
  return false;
}

const pythonPath = (path) => /\.py$/i.test(path);
const pythonTokens = /#.*|("""|'''|["'])(?:\\.|(?!\1)[^\\])*?(?:\1|$)/g;
const pickleLoad = /(?<![\w.])c?pickle\s*\.\s*loads?\s*\(/i;
const yamlLoad = /(?<![\w.])yaml\s*\.\s*(?:(?:unsafe|full)_load(?:_all)?\s*\(|load(?:_all)?\s*(?=\())/g;
const safeYamlLoader = /^\s*(?:\w+\.)*\w*(?:Safe|Base)Loader\s*$/;
function usesRuamel(file) {
  const lines = file.lines.filter(({ kind }) => kind !== "remove").map(({ text }) => text.trim());
  return lines.some(line => /^from ruamel\.yaml import YAML(?:\s*#.*)?$/.test(line)) &&
    lines.some(line => /^yaml\s*=\s*YAML\(\s*(?:typ\s*=\s*(?:"safe"|'safe')\s*)?\)(?:\s*#.*)?$/.test(line)) &&
    !lines.some(line => /^import yaml\b/.test(line));
}

function deserializesObjects(text, ruamel) {
  if (!/pickle|yaml/i.test(text)) return false;
  const code = text.replace(pythonTokens, (token) => (token[0] === "#" ? "" : '""'));
  if (pickleLoad.test(code)) return true;
  for (const match of code.matchAll(yamlLoad)) {
    if (match[0].endsWith("(")) return true;
    if (ruamel) continue;
    const start = match.index + match[0].length;
    const call = code.slice(start, start + 2000);
    let depth = 0, argumentStart = 1;
    const args = [];
    for (let index = 0; index < call.length; index++) {
      const char = call[index];
      if ("([{".includes(char)) depth++;
      if ((char === "," || char === ")") && depth === 1) {
        args.push(call.slice(argumentStart, index).trim());
        argumentStart = index + 1;
      }
      // A call that continues on the next line may still name its loader there.
      if (")]}".includes(char) && --depth === 0) {
        const named = args.find(arg => /^Loader\s*=/.test(arg));
        const loader = named ? named.replace(/^Loader\s*=\s*/, "") : args[1];
        if (!loader || !safeYamlLoader.test(loader)) return true;
        break;
      }
    }
  }
  return false;
}

const phpPath = (path) => /\.(?:php\d?|phtml)$/i.test(path);
// #[ starts an attribute, not a comment.
const phpTokens = /\/\/.*|#(?!\[).*|\/\*.*?(?:\*\/|$)|(["'`])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g;
const phpUnserialize = /(?<![\w$\\]|->|::|\bfunction\s)\\?unserialize\s*\(/gi;
const limitedPhpClasses = /"allowed_classes"\s*=>\s*(?:false\b|\[|array\s*\()/i;

function unserializesPhpObjects(text) {
  if (!/unserialize/i.test(text)) return false;
  const code = text.replace(phpTokens, (token) => (/^["'`]/.test(token)
    ? token.slice(1, -1) === "allowed_classes" ? '"allowed_classes"' : '""' : ""));
  for (const match of code.matchAll(phpUnserialize)) {
    const start = match.index + match[0].length;
    const args = callArguments(code, start);
    // A call that continues on the next line may still limit the classes there.
    if (code[start + args.join(",").length] !== ")") continue;
    // unserialize(serialize($x)) only copies a value.
    if (!/^\s*\\?serialize\s*\(/i.test(args[0]) && !args.slice(1).some((value) => limitedPhpClasses.test(value))) return true;
  }
  return false;
}

// Files that usually hold secrets. An ignore pattern that covers one of them protects it.
const secretFiles = [
  ".env", ".env.local", ".env.production", ".envrc", "server.pem", "server.key", "private.key", "keystore.p12", "keystore.pfx",
  "release.jks", "release.keystore", "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519", "credentials.json", "secrets.json",
  "secrets.yml", "secrets.yaml", "service-account.json", "terraform.tfstate", "terraform.tfvars", ".npmrc", ".netrc", ".pypirc", ".htpasswd",
];

// SSH keys and the login files of common tools, by their exact name, so id_rsa.pub and credentials.example.json do not match.
const credentialFile = /(?:^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:_sk)?|credentials\.json|service-account\.json|\.aws\/credentials|\.netrc|\.pypirc|\.htpasswd)$/;
// Here credentials.json holds interface texts or a schema.
const translationOrSchemaPath = /(?:^|\/)(?:locales?|i18n|l10n|lang|languages?|translations?|messages|schemas?)\//i;
// Local databases, dumps and backups, then key stores. The patch has no readable content for most of them.
const localDataFile = /(?:\.(sqlite3?|db3?|dump|bak|sql\.(?:gz|bz2|xz|zip))|\.(p12|pfx|jks|keystore|pem))$/i;

function addedDataFile(file) {
  if (file.status !== "added") return null;
  if (credentialFile.test(file.path) && !(/\.json$/.test(file.path) && translationOrSchemaPath.test(file.path)))
    return { credential: file.path.endsWith(".aws/credentials") ? ".aws/credentials" : file.path.split("/").at(-1) };
  const match = localDataFile.exec(file.path);
  if (!match) return null;
  const text = file.lines.map((line) => line.text).join("\n");
  // Certificates and public keys are meant to be shared.
  if (/^pem$/i.test(match[2]) && /-----BEGIN (?:TRUSTED |X509 )?(?:CERTIFICATE|(?:RSA |EC )?PUBLIC KEY)/.test(text) &&
      !/PRIVATE KEY-----/.test(text)) return null;
  return { extension: (match[1] ?? match[2]).toLowerCase(), keyStore: Boolean(match[2]) };
}

// Match * and ? without building a regular expression from the patch.
function matchesGlob(glob, name) {
  let part = 0, index = 0, star = -1, retry = 0;
  while (index < name.length) {
    if (glob[part] === "*") { star = part++; retry = index; }
    else if (glob[part] === "?" || glob[part] === name[index]) { part++; index++; }
    else if (star !== -1) { part = star + 1; index = ++retry; }
    else return false;
  }
  while (glob[part] === "*") part++;
  return part === glob.length;
}

function ignorePattern(text) {
  const pattern = text.trim();
  if (!pattern || pattern[0] === "#") return null;
  const negated = pattern[0] === "!";
  const segments = pattern.slice(negated ? 1 : 0).split("/").filter((segment) => segment && segment !== "**");
  // A trailing slash names a directory, and * alone names no file in particular.
  const name = segments.at(-1);
  // Skip directories, and names such as * or *.json that say nothing about secrets.
  if (pattern.endsWith("/") || !name || !/[^*?.]/.test(name) || /^\*+\.(?:json|ya?ml)$/.test(name)) return null;
  const directory = segments.slice(0, -1).join("/") || (pattern.startsWith("/") ? "/" : "");
  return { negated, name, directory };
}

// Find a removed .gitignore pattern for a secret that no kept or added pattern covers.
function unignoredSecret(file) {
  const kept = [];
  const removed = [];
  for (const line of file.lines) {
    if (line.kind === "hunk") continue;
    const pattern = ignorePattern(line.text);
    if (pattern && !pattern.negated) (line.kind === "remove" ? removed : kept).push({ ...pattern, line });
  }
  return removed.find(({ name, directory }) => {
    const protects = secretFiles.filter((secret) => matchesGlob(name, secret));
    // A literal name such as deploy.pem is a secret too.
    if (!protects.length && !/[*?]/.test(name) &&
        /\.(?:pem|key|p12|pfx|jks|keystore)$|^\.env\.(?!example$|sample$|template$)/.test(name)) protects.push(name);
    return protects.some((secret) => !kept.some((other) =>
      matchesGlob(other.name, secret) && (!other.directory || other.directory === directory)));
  })?.line;
}

// Split the arguments of a call that starts right after its opening parenthesis.
function callArguments(code, start) {
  const call = code.slice(start, start + 2000);
  const args = [];
  let depth = 0;
  let argumentStart = 0;
  for (let index = 0; index <= call.length; index++) {
    const char = call[index];
    if (!char || (!depth && char === ")")) {
      args.push(call.slice(argumentStart, index));
      break;
    }
    if (!depth && char === ",") {
      args.push(call.slice(argumentStart, index));
      argumentStart = index + 1;
    } else if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) depth--;
  }
  return args;
}

// File calls whose first argument is a path. Short names such as open need the fs object in front.
const fsNames = "readFile|writeFile|appendFile|createReadStream|createWriteStream|readdir|unlink|rmdir|mkdir|copyFile|readFileSync|writeFileSync|appendFileSync|readdirSync|unlinkSync|rmSync|rmdirSync|mkdirSync|copyFileSync|openSync";
const jsFileCall = new RegExp(String.raw`(?<![\w$.])(?:(?:fs|fsp|fse|fsPromises)\s*\.\s*(?:promises\s*\.\s*)?(?:${fsNames}|open|rm|cp|rename)|(?:${fsNames})|(?:res|reply|response)\s*\.\s*(sendFile|download))\s*\(`, "g");
const jsRequestValue = /(?<![\w$.])(?:req|request|ctx(?:\s*\.\s*(?:req|request))?)\s*\.\s*(?:params|query|body)\b/;
const pythonFileCall = /(?<![\w.])(?:open|send_file|FileResponse|Path|os\s*\.\s*(?:remove|unlink|listdir|makedirs)|shutil\s*\.\s*(?:rmtree|copy|copyfile|move))\s*\(/g;
const pythonRequestValue = /(?<![\w.])(?:self\s*\.\s*)?request\s*\.\s*(?:args|form|values|json|get_json|view_args|GET|POST|query_params|path_params)\b/;
const plainName = /\b(?:basename|secure_filename|sanitize(?:Filename|_filename)?)\s*\([^()]*\)/g;
const jsPathTokens = /\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$)|`(?:\\.|[^`\\])*(?:`|$)/g;
const pythonPathTokens = /#.*|[a-z]{0,2}(?:"(?:\\.|[^"\\])*(?:"|$)|'(?:\\.|[^'\\])*(?:'|$))/gi;

function opensRequestPath(text, path) {
  const python = pythonPath(path);
  if (!python && !dynamicCodePath(path)) return false;
  if (!/\breq(?:uest)?\b|\bctx\b/.test(text)) return false;
  // Blank comments and strings, but keep the values that a template literal or an f-string inserts.
  const code = text.replace(python ? pythonPathTokens : jsPathTokens, (token) => {
    const values = token[0] === "`" ? token.match(/\$\{[^{}]*\}/g) : python && /^r?f/i.test(token) ? token.match(/\{[^{}]*\}/g) : null;
    return values ? `(${values.map((value) => value.replace(/^\$?\{|\}$/g, "")).join("+")})` : '""';
  });
  for (const match of code.matchAll(python ? pythonFileCall : jsFileCall)) {
    const args = callArguments(code, match.index + match[0].length);
    const target = args[0].replace(plainName, "");
    if (!(python ? pythonRequestValue : jsRequestValue).test(target)) continue;
    // Express accepts an options object after the path or download name.
    if (match[1] && args.slice(1).some((arg) => /^\s*\{(?:[^{}]*?,\s*)?\s*root\s*[:,}]/.test(arg))) continue;
    return true;
  }
  return false;
}

// Matched per name style, so that "sessionId" and "API_TOKEN" count but "tokenizer" does not.
const secretName = /(?:[Tt]oken|TOKEN|[Pp]assword|PASSWORD|[Ss]ession|SESSION|[Ss]ecret|SECRET)(?:s|S)?(?![a-z])/;

const logCall = /(?<![\w$])(?:console|_?logger|logging)\s*\.\s*(?:log|trace|debug|verbose|info|warn|warning|error|critical|fatal|exception|dir|table)\s*\(/g;
const sensitiveName = /(?:^|_)(?:password|passwd|secret|token|api_?key|authorization|cookie)$/;
const stateName = /^_*(?:is|has|had|needs|requires|require|show|hide|use|uses|valid|invalid|missing)_/;
const snakeCase = (name) => name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").replace(/([A-Z])([A-Z][a-z])/g, "$1_$2").replaceAll("-", "_").toLowerCase();

// Blank comments and strings, but keep inserted values and mark strings that name a header or key.
// Inserted values over 200 characters are skipped to keep long lines fast.
function logValues(text, python) {
  return text.replace(python ? pythonPathTokens : jsPathTokens, (token) => {
    const values = token[0] === "`" ? token.match(/\$\{[^{}]{0,200}\}/g) : python && /^r?f/i.test(token) ? token.match(/\{[^{}]{0,200}\}/g) : null;
    if (values) return `(${values.map((value) => {
      const code = value.replace(/^\$?\{|\}$/g, "");
      return logValues(python ? code.replace(/\s*=?(?:![rsa])?(?::[^\]]*)?$/, "") : code, python);
    }).join("+")})`;
    const key = /^(["'])([\w-]+)\1$/.exec(token);
    return key ? `@${snakeCase(key[2])}` : '""';
  });
}

function logsSensitiveValue(text, path) {
  const python = pythonPath(path);
  if (!python && !dynamicCodePath(path)) return false;
  if (!/console|logg/.test(text)) return false;
  const code = logValues(text, python)
    .replace(/\[\s*@(\w+)\s*\]/g, ".$1")
    .replace(/\.\s*(?:get|header)\s*\(\s*@(\w+)\s*(?:,[^()]*)?\)/g, ".$1");
  // Read the first 50 calls on a line, so that minified input stays fast.
  for (const match of [...code.matchAll(logCall)].slice(0, 50)) {
    let args = callArguments(code, match.index + match[0].length).join(",");
    // A nested call may redact or derive its value, so its arguments and result do not count.
    for (let previous = ""; previous !== args;) {
      previous = args;
      args = args.replace(/([\w$\])])\s*\([^()]*\)/g, "$1_call");
    }
    const values = args.replace(/([{,]\s*)[\w$]+\s*:/g, "$1").split(/[,+%{}():]|\|\||\?\?/);
    for (const value of values) {
      const name = /^(?:[\w$]+(?:\[[^\][]*\])*\s*\??\.\s*)*([\w$]+)!?$/.exec(value.trim())?.[1];
      if (name && sensitiveName.test(snakeCase(name)) && !stateName.test(snakeCase(name))) return true;
    }
  }
  return false;
}

function weakCryptoJs(text) {
  if (!/createHash|Math/.test(text)) return false;
  // Blank comments and strings, except a weak algorithm name and the code inside a template literal.
  const code = text.replace(cookieCodeToken, (token) => {
    if (token.startsWith("/")) return " ";
    if (/^(["'`])(?:md5|sha-?1)\1$/i.test(token)) return "WEAK_HASH";
    return token[0] === "`" ? ` ${(token.match(/\$\{[^}]*\}/g) ?? []).join(" ")} ` : '""';
  });
  return /\bcreateHash\s*\(\s*WEAK_HASH\s*[,)]/.test(code) ||
    (/(?<![\w$.])Math\s*\.\s*random\s*\(/.test(code) && secretName.test(code));
}

// Node's createCipher and createDecipher. node-forge has a safe method with the same name, so another
// receiver is not reported, and a call without a receiver needs a literal algorithm name.
const legacyCipherCall = /(?:(?<![\w$])[\w$]*[Cc]rypto|(?<![\w$.])require\s*\(\s*"crypto"\s*\))\s*(?:\?\s*)?\.\s*create(?:Cipher|Decipher)\s*\(|(?<![\w$.])create(?:Cipher|Decipher)\s*\(\s*""/;
function legacyCipherJs(text) {
  if (!/create(?:Cipher|Decipher)\b/.test(text)) return false;
  const code = text.replace(cookieCodeToken, (token) => {
    if (token.startsWith("/")) return " ";
    return /^(["'`])(?:node:)?crypto\1$/.test(token) ? '"crypto"' : '""';
  });
  return legacyCipherCall.test(code);
}

function weakCryptoPython(text) {
  if (!text.includes("hashlib")) return false;
  const code = text.replace(pythonTokens, (token) => (token[0] === "#" ? "" : '""'));
  return /(?<![\w.])hashlib\s*\.\s*(?:md5|sha1)\s*\(/.test(code) && !/\busedforsecurity\s*=\s*False\b/.test(code);
}

// Outbound HTTP calls. In request and stream calls of Python clients the URL is the second argument.
const jsHttpCall = /(?<![\w$.])(?:fetch|(?:axios|got)(?:\s*\.\s*(?:get|post|put|patch|delete|head|options|request|stream))?|(?:superagent|needle)\s*\.\s*(?:get|post|put|patch|delete|head)|https?\s*\.\s*(?:get|request)|undici\s*\.\s*(?:fetch|request))\s*\(/g;
const pythonHttpCall = /(?<![\w.])(?:(?:requests|httpx)\s*\.\s*(?:get|post|put|patch|delete|head|options|(request|stream))|(?:urllib\s*\.\s*request\s*\.\s*)?(?:urlopen|Request))\s*\(/g;
// Match built-in encoders without assuming custom functions validate the URL.
const encodedUrl = /\b(?:encodeURIComponent|quote_plus)\s*\([^()]*\)/g;
// A literal that fixes the host: a full URL with a path, or a path of its own.
const fixedUrlStart = /^(?:https?:\/\/[^/?#@\s]+[/?#]|\/(?!\/))/i;
const fixedUrl = /^\s*\(*\s*(?:(?!(?:req|request|ctx)\b|self\s*\.\s*request\b)[\w$]+(?:\s*\.\s*[\w$]+)*\s*\+\s*)?"\/"/;

// Blank comments and strings. A literal that fixes the host becomes "/", and
// inserted values of template literals and f-strings are kept as concatenation.
function urlCode(text, python, fixedStart = fixedUrlStart) {
  const literal = (part) => fixedStart.test(part) ? '"/"' : '""';
  return text.replace(python ? pythonPathTokens : jsPathTokens, (token) => {
    if (/^(?:#|\/\/|\/\*)/.test(token)) return "";
    const [, prefix, body] = /^([a-z]*)["'`]([\s\S]*?)["'`]?$/i.exec(token);
    if (token[0] !== "`" && !(python && /f/i.test(prefix))) return literal(body);
    const parts = body.split(token[0] === "`" ? /\$\{([^{}]*)\}/ : /\{([^{}]*)\}/);
    return `(${parts.map((part, index) => index % 2 ? part : part && literal(part)).filter(Boolean).join("+")})`;
  });
}

function requestsRequestUrl(text, path) {
  const python = pythonPath(path);
  if (!python && !dynamicCodePath(path)) return false;
  if (!/\breq(?:uest)?\b|\bctx\b/.test(text)) return false;
  const code = urlCode(text, python);
  for (const match of code.matchAll(python ? pythonHttpCall : jsHttpCall)) {
    const args = callArguments(code, match.index + match[0].length);
    let target = (python && args.find((arg) => /^\s*url\s*=/.test(arg))?.replace(/^\s*url\s*=/, "")) ||
      args[match[1] ? 1 : 0] || "";
    // In an options object, only the keys that choose the server count.
    if (/^\s*\{/.test(target))
      target = /(?<![\w$])(?:url|baseURL|host|hostname)\s*(?::\s*([^,}]*)|(?=[,}]))/.exec(target)?.[1] ?? "";
    target = target.replace(encodedUrl, "");
    if (!fixedUrl.test(target) && (python ? pythonRequestValue : jsRequestValue).test(target)) return true;
  }
  return false;
}

// Redirects. Express and Fastify accept a status code beside the URL, and the
// Location header is matched by its name, which redirectsToRequestUrl keeps as LOCATION.
const jsRedirectCall = /(?<![\w$.])(?:(?:res|response|reply|ctx(?:\s*\.\s*response)?)\s*\.\s*(redirect|location)|(?:res|response|ctx)\s*\.\s*(?:setHeader|set|header|append|writeHead))\s*\(/g;
const pythonRedirectCall = /(?<![\w.])(?:(?:flask|shortcuts)\s*\.\s*)?(?:redirect|HttpResponse(?:Permanent)?Redirect|RedirectResponse)\s*\(/g;
const locationKey = /(?<![\w$])location\s*:\s*([^,}]*)/i;
// A browser reads //host and /\host as another site, so a lone "/" does not fix the host.
const fixedRedirectStart = /^(?:https?:\/\/[^/?#@\s\\]+[/?#]|\/[^/\\])/i;
// URLs that Flask and Django build from a view name stay on this site.
const internalUrl = /(?<![\w.])(?:url_for|reverse)\s*\((?:[^()]|\([^()]*\))*\)/g;

function redirectsToRequestUrl(text, path) {
  const python = pythonPath(path);
  if (!python && !dynamicCodePath(path)) return false;
  if (!/\breq(?:uest)?\b|\bctx\b/.test(text)) return false;
  const code = urlCode(text.replace(/(["'`])location\1/gi, "LOCATION"), python, fixedRedirectStart);
  for (const match of code.matchAll(python ? pythonRedirectCall : jsRedirectCall)) {
    const args = callArguments(code, match.index + match[0].length);
    let targets;
    if (python) {
      const named = args.find((arg) => /^\s*(?:location|to|url|redirect_to)\s*=/.test(arg));
      targets = [named ? named.replace(/^\s*\w+\s*=/, "") : args[0]];
    } else if (match[1] === "redirect") targets = args;
    else if (match[1] === "location") targets = [args[0]];
    else targets = /^\s*LOCATION\s*$/.test(args[0]) ? [args[1]] : args.map((arg) => locationKey.exec(arg)?.[1]);
    for (const value of targets) {
      const target = (value ?? "").replace(encodedUrl, "").replace(internalUrl, "");
      if (!fixedUrl.test(target) && (python ? pythonRequestValue : jsRequestValue).test(target)) return true;
    }
  }
  return false;
}

// Calls that hand a command to a shell. The subprocess functions captured here need shell=True.
const pythonShellCall = /(?<![\w.])(?:os\s*\.\s*(?:system|popen)|subprocess\s*\.\s*(?:getoutput|getstatusoutput|(run|call|check_call|check_output|Popen)))\s*\(/g;
const goShellCall = /(?<![\w.])exec\s*\.\s*Command(Context)?\s*\(/g;
// child_process exec and execSync always hand their command to a shell. A method on
// another name, such as RegExp.exec, is not a command.
const jsShellCall = /(?<![\w$.])(?:(?:child_process|childProcess|cp)\s*\.\s*)?exec(?:Sync)?\s*\(/g;
const jsChildProcessImport = /\brequire\s*\(\s*(["'])(?:node:)?child_process\1\s*\)/g;
const pythonShellTokens = /#.*|([a-z]{0,2})("""|'''|["'])((?:\\.|(?!\2)[^\\])*?)(?:\2|$)/gi;
const shellProgram = /^(?:\S*\/)?(?:(?:ba|da|z|k)?sh|(?:cmd|powershell|pwsh)(?:\.exe)?)$/i;
const shellFlag = /^(?:-[a-z]*c|\/c|-command)$/i;
const shellQuote = /(?<![\w.])(?:shlex|pipes)\s*\.\s*quote\s*\((?:[^()]|\([^()]*\))*\)/g;
const formatCall = /^(?:fmt\s*\.\s*Sprintf|""\s*\.\s*format)\s*\(([\s\S]*)\)$/;
// Literals and numbers carry no input.
const fixedShellPart = /^(?:""|[\d.]+)?$/;

// Blank comments and strings, and keep the values of an f-string as concatenation.
function pythonShellCode(text) {
  const code = text.replace(pythonShellTokens, (token, prefix, quote, body) => {
    if (token[0] === "#") return "";
    const values = /f/i.test(prefix) ? body.replace(/\{\{|\}\}/g, "").match(/\{[^{}]+\}/g) : null;
    if (!values) return '""';
    return `(""+${values.map((value) => value.slice(1, -1)
      .replace(/"[^"]*"|'[^']*'/g, '""')
      .replace(/^.*:[\d,.]*[df]$/, "0")
      .replace(/(?:![rsa])?(?::[^\]):]*)?$/, "")).join("+")})`;
  });
  // Adjacent literals are one string in Python.
  return code.replace(/(""|\))\s*(?=\(?"")/g, "$1+");
}

// Blank comments and strings, and keep the values of a template literal as concatenation.
function jsShellCode(text) {
  return text.replace(jsChildProcessImport, "child_process").replace(jsPathTokens, (token) => {
    if (token[0] === "/") return " ";
    const values = token[0] === "`" ? token.replace(/\\./g, "").match(/\$\{[^{}]*\}/g) : null;
    return values ? `(""+${values.map((value) => value.slice(2, -1)).join("+")})` : '""';
  });
}

// Split an expression at the operators that build a string, outside brackets.
function joinedParts(expression) {
  const parts = [];
  let depth = 0;
  let start = 0;
  let grouped = 0;
  for (let index = 0; index < expression.length; index++) {
    const char = expression[index];
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char)) {
      if (!--depth && !grouped) grouped = index + 1;
    } else if (!depth && "+%,".includes(char)) {
      parts.push(expression.slice(start, index).trim());
      start = index + 1;
    }
  }
  // An outer pair of parentheses only groups its content.
  if (expression[0] === "(" && grouped === expression.length) return joinedParts(expression.slice(1, -1).trim());
  return [...parts, expression.slice(start).trim()];
}

// A command held in one variable is not reported, only a value that is joined to it.
function insertsValue(expression, joined = false) {
  if (!joined && !/[+%]|format|Sprintf/.test(expression)) return false;
  const parts = joinedParts(expression.trim());
  if (parts.length > 1) return parts.some((part) => insertsValue(part, true));
  const format = formatCall.exec(parts[0]);
  if (format) return callArguments(format[1], 0).some((part) => insertsValue(part.replace(/^\s*\w+\s*=/, ""), true));
  return joined && !fixedShellPart.test(parts[0]);
}

function buildsShellCommand(text, path) {
  const python = pythonPath(path);
  const js = dynamicCodePath(path);
  if (python ? !/\b(?:os|subprocess)\b/.test(text)
    : js ? !/\bexec/.test(text)
    : !/\.go$/i.test(path) || !/\bexec\b/.test(text)) return false;
  const code = (python ? pythonShellCode(text)
    : js ? jsShellCode(text)
    : text.replace(jsPathTokens, (token) => {
      if (token[0] === "/") return " ";
      const value = token.slice(1, -1);
      return shellProgram.test(value) ? "SHELL" : shellFlag.test(value) ? "SHELL_FLAG" : '""';
    })).replace(shellQuote, '""').replace(numericCall, "0");
  for (const match of code.matchAll(python ? pythonShellCall : js ? jsShellCall : goShellCall)) {
    const args = callArguments(code, match.index + match[0].length);
    if (python) {
      if (match[1] && !args.some((arg) => /^\s*shell\s*=\s*True\s*$/.test(arg))) continue;
      const named = args.find((arg) => /^\s*(?:args|cmd|command)\s*=/.test(arg));
      if (insertsValue(named ? named.replace(/^\s*\w+\s*=/, "") : args[0])) return true;
    } else if (js) {
      if (insertsValue(args[0] ?? "")) return true;
    } else {
      const [program, flag, script] = args.slice(match[1] ? 1 : 0).map((arg) => arg.trim());
      if (program === "SHELL" && flag === "SHELL_FLAG" && script && insertsValue(script)) return true;
    }
  }
  return false;
}

// Languages that join strings with +. Template literals are read in JS and TS only.
const sqlConcatPath = (path) => /\.(?:[cm]?[jt]s|[jt]sx|py|rb|go|java|kt|cs|scala|swift)$/i.test(path);
const sqlKeyword = /\b(?:select|insert|update|delete)\b/i;
// An unclosed string runs to the end of the line, which also keeps matching linear.
const sqlTokens = {
  c: /\/\/.*|\/\*.*?(?:\*\/|$)|(["'`])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g,
  hash: /#.*|(["'])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g,
  python: /#.*|("""|'''|["'])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g,
};
// Uppercase keywords read as SQL. Other casing needs more structure, or a query
// call around it, because prose such as "Select a file from" looks similar.
const uppercaseSql = /^\s*(?:SELECT\b.*\bFROM\b|WITH\b.*\bSELECT\b|INSERT\s+(?:OR\s+\w+\s+|IGNORE\s+)?INTO\b|UPDATE\s.*\sSET\b|DELETE\s+FROM\b)/;
const structuredSql = /^\s*(?:select\s+\*\s+from\b|select\s.*\sfrom\s+\S+\s+(?:where|(?:inner |left |right )?join|order by|group by|limit)\b|insert\s+(?:or\s+\w+\s+|ignore\s+)?into\s+\S+\s*(?:\(|values\b|select\b)|update\s+\S+\s+set\s+\S+\s*=|delete\s+from\s+\S+\s+where\b)/i;
const queryCall = /\b(?:query|execute|executemany|raw|prepare|\$(?:query|execute)RawUnsafe)\s*\(\s*$/i;
const templateTag = /(?:[\w$)\]]|[^=]>)\s*$/;
const templateKeyword = /(?<![\w$.])(?:return|await|yield|case|default|throw)\s*$/;
// Numbers, CONSTANT_CASE names and placeholder lists carry no input. In a.b.NAME
// each owner must be capitalized: Tables.USERS is a constant, user.ID a value.
const fixedSqlPart = /^[\s()]*$|^[\s()]*(?:[\d.]+|(?:[A-Z][\w$]*\.)*_*[A-Z][A-Z\d_]+|placeholders?)[\s()]*$/;
const placeholderList = /(?<![\w$.])[\w$]+(?:\.[\w$]+)*\.map\(\(\)\s*=>\s*(["'])\?\1\)\.join\((["']),\s*\2\)/g;
// Conversions that always give a number.
const numericCall = /(?<![\w$.])(?:str\(\s*int\([^()]*\)\s*\)|(?:Number|parseInt|parseFloat|int|strconv\.Itoa|Integer\.parseInt)\([^()]*\))/g;
// "$" + index writes a numbered placeholder, "$" + req.query.id does not.
const inputField = /^[\s()]*[\w$]+(?:\.[\w$]+)*(?:\[|\.(?![\w$]*(?:length|index|idx|count)\b)[\w$]+[\s()]*$)/i;

const pythonPrefix = /(?<!\w)[bfrtu]{1,2}$/i;
// ",".join("?" * len(ids)), ",".join(["%s"] * n) and ",".join("?" for _ in ids).
const pythonPlaceholderList = /(?:"[^"]*"|'[^']*')\.join\(\s*[[(]?\s*(["'])(?:\?|%s)\1\s*(?:,?\s*[\])]\s*)?(?:\*\s*(?:\w+\([^()]*\)|[\w.]+)|for\s+\w+\s+in\s+(?:\w+\([^()]*\)|[\w.]+))\s*\]?\s*\)/g;
const pythonLength = /(?<![\w.])len\([^()]*\)/g;
// A class constant, a table name of SQLAlchemy, a placeholder list, a literal or a choice between two literals.
const pythonFixedPart = /^(?:(?:self|cls)\._*[A-Z][A-Z\d_]+|(?:\w+\.)*__tablename__|(?:\w+_)?placeholders?|(["'])[^"']*\1(?:\s+if\s.+\selse\s+(["'])[^"']*\2)?)$/;
const fixedPythonSqlPart = (value) => fixedSqlPart.test(value) || pythonFixedPart.test(value.trim());

// Whether % or .format() after a SQL string puts a value into it. In
// execute("... %s", (id,)) a comma follows the string, and the driver binds the value.
function formatsPythonSql(sql, rest) {
  let fields;
  let values;
  if (/^\s*%(?!=)/.test(rest)) {
    fields = [...sql.matchAll(/%(?:\(\w*\))?[-+ #\d.]*([a-z%])/gi)].map((field) => field[1]).filter((type) => type !== "%")
      .map((type) => /[sra]/.test(type));
    const right = rest.replace(/^\s*%\s*/, "");
    values = right[0] === "(" ? callArguments(right, 1) : callArguments(right, 0).slice(0, 1);
  } else if (/^\s*\.format\(/.test(rest)) {
    fields = [...sql.replace(/\{\{|\}\}/g, "").matchAll(/\{([^{}]*)\}/g)].map((field) => !/:[\d,.]*[df]$/.test(field[1]));
    values = callArguments(rest, rest.indexOf("(") + 1).map((value) => value.replace(/^\s*\w+\s*=(?!=)/, ""));
  } else return false;
  values = values.filter((value) => value.trim());
  // With as many values as fields, a value for %d does not count.
  const paired = rest.trimStart()[0] === "%" && fields.length === values.length;
  return fields.includes(true) && values.some((value, index) => (!paired || fields[index]) && !fixedPythonSqlPart(value));
}

// Follow each string and the values joined to it on one line. Tagged templates
// are skipped because tags such as sql`...` normally bind values as parameters.
function buildsSqlFromValues(text, path) {
  if (!sqlKeyword.test(text)) return false;
  text = text.replace(placeholderList, "placeholders").replace(numericCall, "0");
  const python = pythonPath(path);
  if (python) text = text.replace(pythonPlaceholderList, "placeholders").replace(pythonLength, "0");
  const syntax = python ? "python" : todoSyntax(path) === "hash" ? "hash" : "c";
  const tokens = [...text.matchAll(sqlTokens[syntax])];
  const isString = (token) => token && /^["'`]/.test(token[0]);
  // The code between two tokens. The f of an f-string belongs to the string.
  const codeBetween = (start, next) => {
    const code = text.slice(start, next?.index);
    return python && isString(next) ? code.replace(pythonPrefix, "") : code;
  };
  for (let i = 0; i < tokens.length; i++) {
    if (!isString(tokens[i])) continue;
    const before = codeBetween(i ? tokens[i - 1].index + tokens[i - 1][0].length : 0, tokens[i]);
    let sql = "";
    let dynamic = false;
    for (let token = tokens[i]; ; token = tokens[++i]) {
      const quote = token[1];
      let body = token[0].slice(quote.length);
      if (body.endsWith(quote)) body = body.slice(0, -quote.length);
      if (token[0][0] === "`" && dynamicCodePath(path)) {
        const code = text.slice(Math.max(0, token.index - 80), token.index);
        const tagged = templateTag.test(code) && !templateKeyword.test(code) && !/\bString\.raw\s*$/.test(code);
        body = body.replace(/\\.|(\$?)\$\{([^}]*)\}?/g, (match, dollar, value) => {
          if (value === undefined) return " ";
          // $${index} writes a numbered placeholder such as $1.
          if (!tagged && (dollar ? inputField.test(value) : !fixedSqlPart.test(value))) dynamic = true;
          return "?";
        });
      } else body = body.replace(/\\[nrt]/g, " ");
      if (python && /f/i.test(pythonPrefix.exec(text.slice(Math.max(0, token.index - 3), token.index))?.[0] ?? ""))
        body = body.replace(/\{\{|\}\}|\{([^{}]*)\}?/g, (match, value) => {
          if (value === undefined) return " ";
          // A format such as :d only accepts a number.
          if (!/:[\d,.]*[df]$/.test(value) &&
              !fixedPythonSqlPart(value.replace(/=$/, "").replace(/(?:![rsa])?(?::[^\]):'"]*)?$/, ""))) dynamic = true;
          return "?";
        });
      sql += body;
      const next = tokens[i + 1];
      const end = token.index + token[0].length;
      const gap = codeBetween(end, next);
      if (python && formatsPythonSql(sql, text.slice(end))) dynamic = true;
      // Python joins a list with ",".join(ids).
      const list = sql !== body && /^\.join\(\s*(\w[^)]*)/.exec(gap);
      if (list && !fixedSqlPart.test(list[1])) dynamic = true;
      // Python also joins two strings that stand next to each other.
      const adjacent = python && isString(next) && !gap.trim();
      if (!adjacent && !/^\s*\+/.test(gap)) break;
      const joined = adjacent || (isString(next) && /\+\s*$/.test(gap));
      const values = (joined ? gap : gap.split(/[,;]/)[0].replace(/^([\s+\w$.]*)\).*/, "$1")).split("+");
      // "$" + index writes a numbered placeholder; later values are not part of it.
      if (sql.endsWith("$") && !inputField.test(values[1])) values.splice(1, 1);
      if (values.some((value) => !fixedSqlPart.test(value))) dynamic = true;
      if (!joined) break;
      if (values.some((value) => value.trim())) sql += "?";
    }
    if (dynamic && (uppercaseSql.test(sql) || structuredSql.test(sql) ||
        (queryCall.test(before) && uppercaseSql.test(sql.toUpperCase())))) return true;
  }
  return false;
}

const markupPath = (path) => /\.(?:vue|svelte|html?)$/i.test(path);
const htmlSinkWord = /innerHTML|outerHTML|document\s*\.\s*write|__html|v-html|\{\s*@html/i;
const htmlSinks = /\.\s*(?:innerHTML|outerHTML)\s*\+?=(?!=)|\bdocument\s*\.\s*write(?:ln)?\s*\(|(?<![\w$])["']?__html["']?\s*:|\bdangerouslySetInnerHTML\s*(?:=\s*\{(?!\s*\{)|:(?!\s*\{))/g;
const templateSinks = /(?<![\w:-])v-html\s*=\s*(["'])(.*?)\1|\{\s*@html\s+([^}]*)\}?/g;
const sanitizerCall = /^(?:await\s+)?(?:(?:window\.)?DOMPurify\s*\.\s*sanitize|purify\.sanitize|sanitizeHtml|sanitizeHTML|xss|filterXSS)\s*\(/i;

// The value is quiet when it is one fixed string or one sanitizer call.
function safeHtmlValue(value) {
  const fixed = /^\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|\$(?!\{)|[^`\\$])*`|null)\s*(.*)$/.exec(value);
  if (fixed) return !fixed[1] || /^(?:[;,)}\]]|\/\/|\/\*)/.test(fixed[1]);
  const call = sanitizerCall.exec(value.trimStart());
  if (!call) return false;
  let depth = 0;
  const rest = value.trimStart().replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g, (string) => " ".repeat(string.length));
  for (let i = call[0].length - 1; i < rest.length; i++) {
    if (rest[i] === "(") depth++;
    else if (rest[i] === ")" && --depth === 0) return !/^\s*(?:[+?|&.[]|as\b.*\+)/.test(rest.slice(i + 1));
  }
  // The call goes on in the next lines.
  return true;
}

// document.write accepts multiple independent HTML arguments.
function safeWriteArguments(text) {
  let start = 0, depth = 0;
  for (const match of text.matchAll(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[()[\]{},]/g)) {
    const token = match[0];
    if (token === ")" && depth === 0) return safeHtmlValue(text.slice(start, match.index));
    if (token === "," && depth === 0) {
      if (!safeHtmlValue(text.slice(start, match.index))) return false;
      start = match.index + 1;
    } else if ("([{".includes(token)) depth++;
    else if (")]}".includes(token)) depth--;
  }
  return safeHtmlValue(text.slice(start));
}

function writesUnsafeHtml(text, path) {
  if (!htmlSinkWord.test(text)) return false;
  const markup = markupPath(path);
  if (markup) {
    const visible = text.replace(/<!--.*?(?:-->|$)/g, " ");
    for (const [, , directive, expression] of visible.matchAll(templateSinks))
      if (!safeHtmlValue(directive ?? expression)) return true;
  }
  // Blank strings and comments, so that only code can name a sink.
  const code = text.replace(/<!--.*?(?:-->|$)|\/\/.*|\/\*.*?(?:\*\/|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/g,
    (token) => /^["']__html["']$/.test(token) ? token : " ".repeat(token.length));
  for (const sink of code.matchAll(htmlSinks)) {
    const value = text.slice(sink.index + sink[0].length);
    // A value on the next line cannot be judged here, so it is reported.
    if (!(sink[0].startsWith("document") ? safeWriteArguments(value) : safeHtmlValue(value))) return true;
  }
  return false;
}

const androidManifest = /(?:^|\/)AndroidManifest\.xml$/i;
const gradleScript = /\.gradle(?:\.kts)?$/i;
const infoPlist = /(?:^|\/)[^/]*Info[^/]*\.plist$/i;
// These manifests and property lists are not part of a release build.
const debugOnlyPath = /(?:^|\/)src\/(?:[^/]*debug|androidTest[^/]*)\/|debug[^/]*\.plist$/i;
const mobileSettings = {
  debuggable: ["high", "An Android build is marked debuggable",
    "An added line sets debuggable to true. Anyone with the device can attach a debugger to the app and read its private data, and Google Play rejects debuggable releases.",
    "Remove the setting. The debug build type is already debuggable, and release builds should not be."],
  cleartext: ["medium", "An Android app allows cleartext traffic",
    "An added line sets usesCleartextTraffic to true, so the app may send data over unencrypted HTTP to any host.",
    "Use HTTPS. If one host needs HTTP, allow only that host in a network security config, or move the setting to the debug source set."],
  arbitraryLoads: ["medium", "An iOS app turns off App Transport Security",
    "NSAllowsArbitraryLoads is set to true, so the app may use insecure connections to any host. App Store review can ask for a justification.",
    "Remove the key and use HTTPS. If one host needs an exception, list only that host under NSExceptionDomains."],
};
const manifestSettings = {
  debuggable: /\bandroid:debuggable\s*=\s*(["'])true\1/,
  cleartext: /\bandroid:usesCleartextTraffic\s*=\s*(["'])true\1/,
};
const gradleSettings = {
  debuggable: /\b(?:debuggable|isDebuggable|setDebuggable)\b\s*(?:[=(]\s*)?true\b/,
  // A manifest placeholder, written as a map entry, an index or a call.
  cleartext: /\busesCleartextTraffic["']?\]?\s*(?:[:=,]|to\b)\s*["']?true\b/,
};
// An unclosed string runs to the end of the line, which keeps matching linear.
const gradleTokens = /\/\/.*|\/\*.*?(?:\*\/|$)|(["'])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g;
const plistTokens = /<key>([^<]*)<\/key>|<(true)\s*\/?>|<[^<>]*>|[^<\s]+/g;

// Find the first added line of each mobile setting in the visible lines.
function mobileConfig(file) {
  const found = new Map();
  const report = (setting, line) => { if (!found.has(setting)) found.set(setting, line); };
  const gradle = gradleScript.test(file.path);
  const manifest = androidManifest.test(file.path);
  if (!gradle && !manifest && !infoPlist.test(file.path)) return found;
  const [open, close] = gradle ? ["/*", "*/"] : ["<!--", "-->"];
  let comment = false;
  let blocks = [];
  let key = null;
  for (const { kind, text, new: number } of file.lines) {
    if (kind === "remove") continue;
    if (kind === "hunk") {
      comment = false;
      blocks = [];
      key = null;
      continue;
    }
    const added = kind === "add" ? number : null;
    let code = text;
    if (comment) {
      const end = code.indexOf(close);
      if (end < 0) continue;
      code = code.slice(end + close.length);
      comment = false;
    }
    if (gradle) {
      code = code.replace(gradleTokens, (token) => {
        if (!token.startsWith("/")) return token.replace(/[{};]/g, " ");
        if (token.startsWith(open) && (token.length < 4 || !token.endsWith(close))) comment = true;
        return " ";
      });
      // Each part is a statement, or the name of the block that "{" opens.
      let debug = blocks.at(-1) ?? false;
      for (const [, part, end] of code.matchAll(/([^{};]*)([{};]|$)/g)) {
        const debugBlock = end === "{" &&
          /^\s*(?:\w*debug|(?:getByName|named|maybeCreate|create)\s*\(\s*["']\w*debug["']\s*\))\s*$/i.test(part);
        const inDebug = debug || debugBlock;
        const debugAssignment = /^\s*buildTypes\s*\.\s*\w*debug\s*\./i.test(part);
        if (added != null && !inDebug && !debugAssignment) {
          for (const [setting, pattern] of Object.entries(gradleSettings))
            if (pattern.test(part)) report(setting, added);
        }
        if (end === "{") blocks.push(inDebug);
        else if (end === "}") blocks.pop();
        debug = blocks.at(-1) ?? false;
      }
      continue;
    }
    code = code.replace(/<!--.*?(?:-->|$)/g, (token) => {
      if (token.length < 7 || !token.endsWith(close)) comment = true;
      return " ";
    });
    if (manifest) {
      if (added != null) {
        for (const [setting, pattern] of Object.entries(manifestSettings))
          if (pattern.test(code)) report(setting, added);
      }
      continue;
    }
    // The value usually follows its key on the next line, and either can be new.
    for (const [, name, value] of code.matchAll(plistTokens)) {
      if (value && key && (added ?? key.added) != null) report("arbitraryLoads", added ?? key.added);
      key = name?.trim() === "NSAllowsArbitraryLoads" ? { added } : null;
    }
  }
  return found;
}

function bareSuppression(text, path) {
  if (/\.(?:py|pyi)$/i.test(path))
    return /#\s*(?:noqa|type:\s*ignore)\s*$/i.test(text);
  if (/\.(?:[cm]?[jt]sx?|vue|svelte)$/i.test(path))
    return /(?:\/\/|\/\*)\s*(?:@ts-ignore|@ts-nocheck|eslint-disable(?:-next-line|-line)?)\s*(?:\*\/\s*)?$/.test(text);
  return false;
}

// Only same-line comments in a supported syntax can opt out of an enabled rule.
const inlineHashTokens = /(?:^|\s)#.*|(["'])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g;
const inlineHtmlTokens = /<!--.*?-->|(["'])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)/g;

function inlineIgnoreRules(text, path, allowed) {
  if (!text.includes("patchscope-ignore")) return [];
  const syntax = todoSyntax(path);
  const tokens = syntax === "c" ? sqlTokens.c : syntax === "hash" ? inlineHashTokens :
    /\.(?:html?|md|markdown|mdx)$/i.test(path) ? inlineHtmlTokens : null;
  if (!tokens) return [];
  const rules = new Set();
  for (const [token] of text.matchAll(tokens)) {
    if (/^["'`]/.test(token)) continue;
    if (token.startsWith("/*") && !token.endsWith("*/")) continue;
    const comment = token.trimStart().replace(/^(?:\/\/|\/\*|#|<!--)\s*|\s*(?:\*\/|-->)$/g, "");
    const directive = /^patchscope-ignore\s+([a-z0-9,-]+(?:\s+[a-z0-9,-]+)*)\s+--\s+(\S.{0,499})$/u.exec(comment.trim());
    if (!directive) continue;
    const ids = directive[1].split(/[\s,]+/);
    if (ids.every((id) => allowed.has(id))) for (const rule of ids) rules.add(rule);
  }
  return [...rules];
}

const documentationOrFixturePath = (path) =>
  /(^|\/)(?:docs?|documentation)(\/|$)/i.test(path) ||
  /(^|\/)readme(?:\.[^/]*)?$/i.test(path) ||
  /\.(?:md|mdx|markdown|rst|adoc)$/i.test(path) ||
  /(^|\/)(?:__fixtures__|fixtures?|testdata|test-data|test_data)(\/|$)/i.test(path);

const corsHeaderSeparator = String.raw`(?:\s*[:=,]\s*|\s+)`;
const corsWildcardHeader = new RegExp(String.raw`\bAccess-Control-Allow-Origin\b["']?${corsHeaderSeparator}["']?\*(?=["']?(?:\s|;|$|\)|\}|,|\]))`, "gi");
const corsCredentialsHeader = new RegExp(String.raw`\bAccess-Control-Allow-Credentials\b["']?${corsHeaderSeparator}["']?true\b`, "gi");
const corsWildcardOption = /(?<![\w$.-])["']?(?:(?:allow(?:ed)?_?)?origins?|CORS_ALLOW(?:ED)?_ORIGINS?)["']?\s*[:=]\s*(?:\[\s*|\[\]string\{\s*)?["']\*["']/gi;
const corsReflectiveOrigin = /(?<![\w$.-])["']?origin["']?\s*[:=]\s*true\b/gi;
const corsCredentialsOption = /(?<![\w$.-])["']?(?:allow(?:ed)?_?)?credentials["']?\s*[:=]\s*true\b/gi;
const corsTokens = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\*|<!--|\/\/|(?:^|\s)#|[{}()]/g;
const corsSyntax = [
  [corsWildcardHeader, "header", "wildcard"],
  [corsCredentialsHeader, "header", "credentials"],
  [corsWildcardOption, "option", "wildcard"],
  [corsReflectiveOrigin, "option", "reflection"],
  [corsCredentialsOption, "option", "credentials"],
];

function corsCode(raw, comment) {
  const tokens = new RegExp(corsTokens);
  let start = 0, code = "";
  while (true) {
    if (comment.end) {
      const close = raw.indexOf(comment.end, start);
      if (close === -1) return code;
      start = close + comment.end.length;
      tokens.lastIndex = start;
      comment.end = "";
    }
    const token = tokens.exec(raw);
    if (!token) return code + raw.slice(start);
    if (token[0] === "/*" || token[0] === "<!--") {
      code += raw.slice(start, token.index) + " ";
      comment.end = token[0] === "/*" ? "*/" : "-->";
      start = tokens.lastIndex;
    } else if (token[0] === "//" || token[0].endsWith("#")) {
      return code + raw.slice(start, token.index);
    }
  }
}

function installScriptLine(file) {
  let depth = 0, scripts = false, key = "", previous = "", keyLine = null;
  for (const line of file.lines) {
    if (line.kind === "remove") continue;
    if (line.kind === "hunk") {
      depth = 0;
      scripts = false;
      previous = key = "";
      keyLine = null;
      continue;
    }
    // Treat quoted commands as single tokens, even when they contain braces.
    for (const [token] of line.text.matchAll(/"(?:[^"\\]|\\.)*"|\S/g)) {
      // A hunk can start at a top-level property without the opening brace.
      if (!previous && token !== "{") depth = 1;
      if (token === "{") {
        if (depth === 1 && previous === ":" && key === '"scripts"') scripts = true;
        depth++;
      } else if (token === "}") {
        depth = Math.max(1, depth - 1);
        if (depth === 1) scripts = false;
      } else if (token === ":") {
        key = previous;
      } else if (scripts && depth === 2 && previous === ":" && /^"(?:(?:pre|post)?install|prepare)"$/.test(key) &&
                 token.startsWith('"') && token !== '""') {
        if (keyLine || line.kind === "add") return keyLine || line.new;
      }
      previous = token;
      if (token.startsWith('"')) keyLine = line.kind === "add" ? line.new : null;
    }
  }
  return null;
}

// Pair settings in the same block and hunk. Keep the last context line and
// the last added line for each setting so an unchanged pair stays quiet.
function permissiveCors(file) {
  let wildcardLine = null;
  let credentialLine = null;
  let root = new Map();
  const scopes = [];
  const yamlScopes = [];
  const yaml = /\.ya?ml$/i.test(file.path);
  const comment = { end: "" };
  for (const entry of file.lines) {
    if (entry.kind === "hunk") {
      scopes.length = yamlScopes.length = 0;
      root = new Map();
      comment.end = "";
      continue;
    }
    if (entry.kind === "remove") continue;
    const code = corsCode(entry.text, comment);
    const added = entry.kind === "add";
    const indent = code.search(/\S/);
    if (indent === -1) continue;
    if (yaml) {
      while (yamlScopes.length && yamlScopes.at(-1).indent >= indent) yamlScopes.pop();
    }
    const rootScope = yamlScopes.at(-1)?.scope ?? root;
    const tokens = [...code.matchAll(corsTokens)];
    const settings = corsSyntax.flatMap(([pattern, family, kind]) =>
      [...code.matchAll(pattern)].map((match) => ({ index: match.index, family, kind })));
    settings.sort((a, b) => a.index - b.index);

    let next = 0;
    let quoted = null;
    const advance = (index) => {
      while (next < tokens.length && tokens[next].index < index) {
        const token = tokens[next++];
        if (token[0] === "(" || token[0] === "{") scopes.push(new Map());
        else if (token[0] === ")" || token[0] === "}") scopes.pop();
        else if (/^["'`]/.test(token[0])) quoted = token;
      }
    };
    for (const setting of settings) {
      advance(setting.index);
      if (quoted && setting.index < quoted.index + quoted[0].length &&
          (setting.family !== "header" || !/^["']access-control-allow-(?:origin|credentials)["']$/i.test(quoted[0]))) continue;
      if (added && setting.kind === "wildcard") wildcardLine ??= entry.new;
      const setter = setting.family === "header"
        ? /\b([\w$.]+)\.(?:setHeader|set|header|append)\s*\(\s*["']?$/i.exec(code.slice(0, setting.index))
        : null;
      const scope = scopes.at(setter ? -2 : -1) ?? rootScope;
      const prefix = setter ? `header:${setter[1]}` : setting.family;
      const isCredentials = setting.kind === "credentials";
      const key = `${prefix}:${isCredentials ? "credentials" : "origin"}`;
      const opposite = scope.get(`${prefix}:${isCredentials ? "origin" : "credentials"}`);
      const nearby = [opposite?.added, added ? opposite?.context : null]
        .find((line) => line != null && entry.new - line <= 8);
      if (nearby != null) credentialLine ??= added ? entry.new : nearby;
      const previous = scope.get(key) ?? {};
      previous[added ? "added" : "context"] = entry.new;
      scope.set(key, previous);
    }
    advance(Infinity);
    if (yaml && /^\s*[\w.-]+:\s*$/.test(code)) yamlScopes.push({ indent, scope: new Map() });
  }
  if (credentialLine !== null)
    return {
      severity: "high",
      line: credentialLine,
      title: "Permissive CORS configuration allows credentials",
      reason: "An added CORS setting pairs a wildcard or reflected origin with credentials.",
      action: "Restrict allowed origins to an explicit allowlist before enabling credentials.",
    };
  if (wildcardLine !== null)
    return {
      severity: "medium",
      line: wildcardLine,
      title: "Permissive CORS wildcard was added",
      reason: "An added line sets Access-Control-Allow-Origin or a CORS origin option to a wildcard.",
      action: "Restrict CORS to explicit trusted origins unless this endpoint is intentionally public without credentials.",
    };
  return null;
}

export function analyzeDiff(input, options = {}, { allowEmpty = false, exclude = [], matchesGlob } = {}) {
  const config = validateConfig(options);
  const parsed = allowEmpty && typeof input === "string" && input.length <= limits.bytes && !input.trim() && new TextEncoder().encode(input).length <= limits.bytes
    ? { files: [], warnings: [], incomplete: false } : parseDiff(input);
  if (exclude.length) {
    parsed.files = parsed.files.filter((file) => !exclude.some((pattern) => matchesGlob(file.path, pattern)));
  }
  const findings = [];
  const movedTests = movedTestFiles(parsed.files);
  const removedChecks = config.rules["ci-check-removed"] === "off" ? new Map() : removedCiChecks(parsed.files);
  let appGuards = null;
  const readAppGuards = () => appGuards ??= addedAppGuards(parsed.files.filter(({ path }) => !isTest(path) && !documentationOrFixturePath(path)));
  let helmetAdded = null;
  const addsHelmet = () => helmetAdded ??= parsed.files.some(({ path, lines }) => dynamicCodePath(path) && !isTest(path) &&
    !documentationOrFixturePath(path) && lines.some(({ kind, text }) => kind === "add" && helmetCall.test(withoutLiterals(text))));
  let findingPathSize = 0;
  const emit = (rule, severity, file, line, title, reason, action) => {
    findingPathSize += file.path.length;
    if (findingPathSize > 4_000_000) throw new Error("Report paths exceed the output limit.");
    findings.push({
      id: `finding-${findings.length + 1}`,
      rule,
      severity,
      path: file.path,
      line,
      title,
      reason,
      action,
    });
  };
  for (const file of parsed.files) {
    const additions = file.lines.filter((line) => line.kind === "add");
    file.module = moduleFor(file.path);
    const paths = [file.path, file.previousPath].filter(Boolean);
    const configuredPath = paths.some((path) => matchesPath(path, config.criticalPaths));
    const builtInPath = paths.some(criticalPath);
    // The source of a copy stays as it was, so lines left out of the copy are not removals.
    const reviewed = file.status !== "copied" ? file
      : { ...file, deletions: 0, lines: file.lines.filter(({ kind }) => kind !== "remove") };
    const breaking = breakingChanges(reviewed, config.criticalRoutes);
    file.critical = configuredPath || builtInPath || Boolean(breaking.criticalRoute);
    file.branchPoints = branchPoints(file);
    if (configuredPath || (builtInPath && !isWorkflow(file.path)))
      emit("critical-file", "medium", file, null,
        "A critical path changed", "The path matches a built-in or configured critical path.",
        "Review with the owning team and exercise the affected behavior before merging.");
    if (!isTest(file.path) && file.branchPoints.added - file.branchPoints.removed >= 5)
      emit("branch-complexity", "medium", file, null,
        "Branching increased in the changed code", "The diff adds at least five net branch points to one source file.",
        "Review the new decision paths and cover boundary cases with tests.");
    for (const [kind, wording] of Object.entries(breakingRules)) {
      if (breaking[kind]) emit(`breaking-${kind}`, "high", file, breaking[kind].line, ...wording);
    }
    if (breaking.criticalRoute)
      emit("critical-route", "high", file, breaking.criticalRoute.line,
        "A configured critical HTTP route changed", "An added or removed route declaration matches criticalRoutes.",
        "Verify behavior with the route owner and exercise affected clients before merging.");
    const addedBytes = file.status !== "added" ? 0
      : binarySizes.get(file) ?? additions.reduce((size, line) =>
        size + encoder.encode(line.text).length + Number(!withoutNewline.has(line)), 0);
    const oversized = addedBytes > assetLimit;
    const dataFile = config.rules["local-data-file"] !== "off" && !isTest(file.path) && !documentationOrFixturePath(file.path)
      ? addedDataFile(file) : null;
    if (dataFile?.credential)
      emit(
        "local-data-file",
        "high",
        file,
        null,
        "A credential file was added",
        "Files with this name usually hold a private key, password or access token, and a commit keeps it in the Git history.",
        `Check what it holds. If it has a real credential, remove the file, add ${dataFile.credential} to .gitignore and replace the credential.`,
      );
    else if (dataFile)
      emit(
        "local-data-file",
        dataFile.keyStore ? "high" : "medium",
        file,
        null,
        dataFile.keyStore ? "A key store or key file was added" : "A local database, dump or backup was added",
        dataFile.keyStore
          ? "The file extension is used for private keys and certificates. The patch does not show whether it holds a private key."
          : "The file extension is used for databases, dumps and backups, which can hold real data and stay in the Git history.",
        dataFile.keyStore
          ? `Check what it holds. If it has a private key, remove the file, add *.${dataFile.extension} to .gitignore and replace the key.`
          : `Remove it from the branch and add *.${dataFile.extension} to .gitignore, or confirm that it is sample data that belongs in the repository.`,
      );
    if (file.binary && file.status === "added" && dataFile && !oversized) {
      // The prompt above already covers it.
    } else if (file.binary && file.status === "added")
      emit(
        "binary",
        oversized ? "medium" : "low",
        file,
        null,
        oversized ? "A binary file larger than 1 MB was added" : "A binary file was added",
        "Git keeps every version of a binary file in the history, and the patch does not contain readable content for it.",
        "Check its source, size and intended use. Add build output to .gitignore, or track an asset that must be versioned with Git LFS.",
      );
    else if (file.binary)
      emit(
        "binary",
        "low",
        file,
        null,
        "Binary content needs a separate review",
        "The patch does not contain readable content for this file.",
        "Open the original asset and check its source, size and intended use.",
      );
    if (file.status === "deleted" && isTest(file.path))
      emit(
        "deleted-tests",
        "medium",
        file,
        null,
        "A test file was removed",
        "Removing tests can hide a regression or reduce coverage.",
        "Check whether equivalent tests were moved or replaced.",
      );
    const environmentPaths = paths.filter((path) => /(?:^|\/)\.env[^/]*$/.test(path));
    if (environmentPaths.length)
      emit(
        "environment",
        environmentPaths.some((path) => !/(?:^|[._-])(?:example|sample|template)(?:[._-]|$)/i.test(path)) ? "high" : "low",
        file,
        null,
        "An environment file changed",
        "Environment files can contain deployment-specific or private values.",
        "Verify the version-control policy and inspect the affected configuration.",
      );
    if (oversized && !file.binary)
      emit(
        "large-file",
        "medium",
        file,
        null,
        "A file larger than 1 MB was added",
        "The added file increases the size of Git history.",
        "Confirm that it belongs in the repository. Add generated files to .gitignore, or track a large asset with Git LFS.",
      );
    else if (file.additions + file.deletions >= 400)
      emit(
        "large-file",
        "medium",
        file,
        null,
        "Large change in one file",
        "At least 400 added or removed lines increase the review surface.",
        "Separate mechanical changes from behavior changes, or review the file in smaller passes.",
      );
    if (/(?:^|\/)\.gitignore$/.test(file.previousPath ?? file.path) && !isTest(file.path) && !documentationOrFixturePath(file.path)) {
      const removedPattern = unignoredSecret(reviewed);
      if (removedPattern)
        emit(
          "gitignore-secret",
          "high",
          file,
          removedPattern.old,
          "An ignore rule for secret files was removed",
          "A removed .gitignore line covered files such as .env, private keys or credentials, and no other line in the patch covers them.",
          "Restore the pattern or add an equivalent one, and check that no secret file is staged or already tracked.",
        );
    }
    const workflowFindings = workflowReview(reviewed, {
      checkActionPins: config.rules["unpinned-action"] !== "off",
      checkPrivilege: config.rules["workflow-privilege"] !== "off", removedChecks: removedChecks.get(file.path),
    });
    for (const { rule, severity, line, title, reason, action } of workflowFindings)
      emit(rule, severity, file, line, title, reason, action);
    const productionConfig = productionConfigPath(file.path);
    const goSource = /\.go$/i.test(file.path);
    const hasDebugLeftover = debugLeftoverCheck(file.path);
    const sourceFile = !documentationOrFixturePath(file.path);
    const nonTestSource = sourceFile && !isTest(file.path);
    if (nonTestSource && config.rules["permissive-cors"] !== "off" &&
        additions.some(({ text }) => /origin|credentials/i.test(text))) {
      const corsFinding = permissiveCors(file);
      if (corsFinding)
        emit("permissive-cors", corsFinding.severity, file, corsFinding.line, corsFinding.title, corsFinding.reason, corsFinding.action);
    }
    if (nonTestSource && !debugOnlyPath.test(file.path)) {
      for (const [setting, line] of mobileConfig(file)) {
        const [severity, title, reason, action] = mobileSettings[setting];
        emit("mobile-config", severity, file, line, title, reason, action);
      }
    }
    if (nonTestSource && file.status !== "deleted" && dynamicCodePath(file.path) && config.rules["security-headers"] !== "off") {
      const removed = removedHelmet(reviewed);
      if (removed && !addsHelmet())
        emit(
          "security-headers",
          "medium",
          file,
          removed.old,
          "Helmet middleware was removed",
          "A removed line set up Helmet, and no other Helmet call is visible in the patch.",
          "Confirm that a proxy or other middleware sets the security headers, and compare the response headers before and after.",
        );
    }
    if (nonTestSource && config.rules["route-guard-removed"] !== "off") {
      for (const { kind, shared, line } of removedGuards(reviewed, readAppGuards)) {
        const auth = kind === "auth";
        emit(
          "route-guard-removed",
          "medium",
          file,
          line,
          auth ? "An authentication check was removed from a route" : "A rate limit was removed from a route",
          `${shared ? "A removed line registered middleware" : "A route lost middleware"} whose name looks like ${auth ? "an authentication or authorization check" : "a rate limit"}, and no similar middleware takes its place in the patch.`,
          auth
            ? "Confirm that the affected routes are meant to be public or are protected elsewhere, and test them without credentials."
            : "Confirm that the affected routes are limited elsewhere, for example by a gateway, or restore the limit.",
        );
      }
    }
    const jsDynamicCode = dynamicCodePath(file.path);
    const sqlSource = nonTestSource && config.rules["sql-injection"] !== "off" && sqlConcatPath(file.path);
    const pythonSource = nonTestSource && config.rules["unsafe-deserialization"] !== "off" && pythonPath(file.path);
    const ruamel = pythonSource && usesRuamel(file);
    const phpSource = nonTestSource && phpPath(file.path);
    const xxeSource = nonTestSource && config.rules.xxe !== "off" &&
      (jsDynamicCode || pythonPath(file.path) || javaPath(file.path));
    const sqlStatements = sqlFile(file.path) ? readSqlFile(file) : null;
    const sqlLiterals = nonTestSource && sqlConcatPath(file.path);
    const htmlSource = nonTestSource && (dynamicCodePath(file.path) || markupPath(file.path));
    const shellCommandFile = shellScriptPath(file.path) && sourceFile;
    const permissionSource = nonTestSource && (dynamicCodePath(file.path) || pythonPath(file.path) || rubyPath(file.path) || goSource || /\.(?:c|cc|cpp|rs)$/i.test(file.path));
    const commentSyntax = todoSyntax(file.path);
    const devLines = productionConfig ? netlifyDevLines(file) : new Set();
    const privateIpConfig = privateIpConfigPath(file.path);
    const seen = new Set();
    if (nonTestSource && config.rules["csrf-disabled"] !== "off") {
      const csrf = disabledCsrf(file);
      if (csrf)
        emit(
          "csrf-disabled",
          "medium",
          file,
          csrf.line,
          csrf.removed ? "CSRF protection was removed" : "CSRF protection was disabled",
          csrf.removed
            ? "A removed line drops CSRF middleware or protect_from_forgery without a visible replacement in this patch."
            : "An added line disables CSRF checks on a route or application configuration; context determines whether the endpoint uses cookie authentication.",
          "Keep CSRF protection enabled for cookie-authenticated routes, or confirm the endpoint uses bearer tokens or an explicit webhook signature check.",
        );
    }
    if (nonTestSource && kubernetesManifest(file)) {
      const escalation = kubernetesEscalation(file);
      if (escalation)
        emit("kubernetes-privileged", escalation.severity, file, escalation.line, escalation.title, escalation.reason, escalation.action);
      const limits = missingKubernetesResourceLimits(file);
      if (limits)
        emit("kubernetes-resource-limits", "medium", file, limits.line, limits.title, limits.reason, limits.action);
    }
    if (nonTestSource) {
      for (const { severity, line, title, reason, action } of cloudExposure(file))
        emit("cloud-exposure", severity, file, line, title, reason, action);
    }
    if (nonTestSource && /(?:^|\/)package\.json$/.test(file.path)) {
      const installLine = installScriptLine(file);
      if (installLine)
        emit("install-script", "medium", file, installLine,
          "An npm install script changed",
          "A preinstall, install, postinstall or prepare hook can run automatically when the package is installed or prepared.",
          "Review the command and any scripts it calls before installing the package.");
    }
    const unpinned = unpinnedDependency(file);
    if (unpinned)
      emit("unpinned-dependency", "medium", file, unpinned.line,
        `A ${unpinned.ecosystem} dependency uses a floating version`,
        `An added ${unpinned.ecosystem} dependency declaration or install command does not select a fixed version.`,
        "Pin the dependency to an exact version, or use and commit the ecosystem's lockfile so CI installs a reviewed version.");
    for (const line of additions) {
      const text = line.text;
      const addOnce = (rule, severity, title, reason, action) => {
        if (seen.has(rule)) return;
        seen.add(rule);
        emit(rule, severity, file, line.new, title, reason, action);
      };
      const secret = secretRule(text, file.path);
      if (secret === "private-key")
        addOnce(
          "private-key",
          "critical",
          "Private-key material may be present",
          "An added line matches a private-key header. The value is omitted from reports.",
          "Verify the source. If a real key was exposed, remove it and rotate it through your provider.",
        );
      if (secret === "credential")
        addOnce(
          "credential",
          "high",
          "A possible credential was added",
          "An added line matches a credential format or a high-entropy or credential-like literal. The value is omitted from reports.",
          "Replace real credentials with a secret reference. Verify and rotate any exposed value.",
        );
      if (/(?:^|\/)Dockerfile[^/]*$/i.test(file.path)) {
        if (/^\s*USER\s+root(?::\S*)?\s*$/i.test(text))
          addOnce(
            "dockerfile-root-user",
            "medium",
            "A Dockerfile switches to root",
            "An added USER instruction runs the image's following steps or container as root.",
            "Run as a non-root numeric user unless root is required, and document why it is needed.",
          );
        if (/^\s*FROM\s+(?:--\S+\s+)*\S+:latest(?:\s+AS\s+\S+)?\s*$/i.test(text))
          addOnce(
            "dockerfile-latest-tag",
            "medium",
            "A Dockerfile base image uses the latest tag",
            "An added FROM instruction uses a mutable :latest tag, so the base image can change without a diff.",
            "Pin the base image to a specific version tag or digest that has been reviewed.",
          );
      }
      if (sourceFile && hasUntrackedTodo(text, commentSyntax))
        addOnce(
          "untracked-todo",
          "low",
          "Untracked follow-up comment",
          "An added TODO, FIXME or HACK comment has no issue reference on the same line.",
          "Link the follow-up to an issue such as #123 or PROJ-45, or resolve it in this change.",
        );
      if (sourceFile && bareSuppression(text, file.path))
        addOnce(
          "linter-suppression",
          "low",
          "A linter or type-checker directive was added without a reason",
          "An added line disables lint or type checking and says nothing after the directive, so the exception cannot be reviewed.",
          "Name the rule being silenced and why on the same line, or fix the underlying problem.",
        );
      if (/^\s*(?:#|\/\/|\*)/.test(text)) continue;
      const graphqlDebugSetting =
        graphqlLiteralProperty(text, file.path) ||
        (/(?:^|\/)\.env(?:[._-][^/]*)?$/i.test(file.path) &&
          /^\s*(?:export\s+)?(?:graphql_)?(?:enable_)?(?:introspection|playground|graphiql)\s*=\s*["']?true["']?(?:\s*(?:#.*)?)?$/i.test(text));
      if (nonTestSource && !debugOnlyPath.test(file.path) &&
          !/(?:^|\/)(?:dev|development|local|examples?)(?:\/|$)/i.test(file.path) &&
          !localConfigName.test(file.path.split("/").at(-1)) &&
          graphqlDebugSetting) {
        const productionGraphqlConfig = productionConfig ||
          /(?:^|[._/-])(?:prod|production|release)(?:[._/-]|$)/i.test(file.path);
        addOnce(
          "graphql-debug",
          productionGraphqlConfig ? "medium" : "low",
          "GraphQL introspection or browser IDE is enabled",
          "An added line explicitly enables schema introspection, GraphQL Playground or GraphiQL outside a test or development-only file.",
          "Disable introspection and browser IDEs in production unless required; if they must remain enabled, protect the endpoint with authentication and network restrictions.",
        );
      }
      if (productionConfig && !devLines.has(line.new) &&
          !/^\s*(?:HEALTHCHECK\b|test\s*:)/i.test(text) &&
          (localUrl.test(text) || localServiceHost.test(text) ||
            (nginxConfigPath(file.path) && localUpstream.test(text))))
        addOnce(
          "localhost-config",
          "medium",
          "A local endpoint is hardcoded in a production config",
          "An added line in a deployment or production configuration points to localhost, 127.0.0.1, or 0.0.0.0.",
          "Use the production service hostname or an environment variable, and keep local defaults in development-only configuration.",
        );
      const privateRange = privateIpConfig && !devLines.has(line.new) && privateIpRange(text, file.path);
      if (privateRange)
        addOnce(
          "private-ip",
          "low",
          "A private IPv4 address is hardcoded in a config",
          `An added line in a configuration or deployment file contains an address in the private range ${privateRange}. The address is omitted from reports.`,
          "Confirm that this environment should reach that internal host, or read the address from an environment variable or service discovery.",
        );
      if (sqlStatements?.droppedColumns.has(line.new) ||
          destructiveSql(sqlStatements?.code.get(line.new) ?? text, file.path))
        addOnce(
          "destructive-sql",
          "high",
          "Potentially destructive SQL",
          "An added line contains a DROP or TRUNCATE operation.",
          "Confirm target environment, backups, migration sequencing and a recovery plan.",
        );
      if (nonTestSource && (sqlStatements?.unfiltered.has(line.new) || (sqlLiterals && writesEveryRow(text, file.path))))
        addOnce(
          "destructive-sql",
          "high",
          "Potentially destructive SQL",
          "An added DELETE or UPDATE statement has no WHERE clause, so it applies to every row.",
          "Add a WHERE clause, or confirm that every row is meant and that a backup and a recovery plan exist.",
        );
      if (
        isTest(file.path) && !/^\s*(?:\/\/|#|\*)/.test(text) && /\b(?:it|test|describe|suite|specify|context)\s*\.\s*(?:skip|only|skipIf|skipUnless)\b|@pytest\.mark\.skip(?:if)?\b|\b(?:pytest\.skip|t\.Skip(?:f|Now)?|(?:xit|xtest|xdescribe|fit|ftest|fdescribe))\s*\(/.test(
          text,
        )
      )
        addOnce(
          "test-scope",
          "medium",
          "Test execution scope changed",
          "An added skip or exclusive-test marker can change which tests run.",
          "Remove temporary focus markers and explain any intentional skips.",
        );
      if (sourceFile && (disabledTlsVerification.test(text) || curlDisablesVerification(text) ||
          wgetDisablesVerification(text) ||
          (goSource && text.includes("InsecureSkipVerify") && goDisablesVerification.test(text.replace(jsPathTokens, "")))))
        addOnce(
          "tls",
          "high",
          "Certificate verification may be disabled",
          "An added line matches a known TLS-verification bypass pattern.",
          "Keep verification enabled and fix the trust or certificate configuration.",
        );
      if ((shellCommandFile && makesWorldWritable(text)) ||
          (permissionSource && assignsWorldWritableMode(text, file.path)))
        addOnce(
          "world-writable",
          "medium",
          "A command makes files world-writable",
          "An added chmod command or permission literal lets every user on the system change the files.",
          "Grant the least access that works, such as 755 for directories and executables or 644 for other files.",
        );
      if (shellCommandFile && pipesDownloadToShell(text))
        addOnce(
          "pipe-to-shell",
          "medium",
          "A downloaded script runs without verification",
          "An added command pipes curl or wget output into a shell, or runs it through $(...) or <(...), so whatever the server returns runs with no checksum or signature check.",
          "Download the script to a file, verify its checksum or signature against a pinned value, then run it, or install a pinned package instead.",
        );
      if (nonTestSource && (jsDynamicCode ? runsDynamicJavaScript(text) : legacyDynamicCode.test(text)))
        addOnce(
          "dynamic-code",
          "medium",
          "Dynamic code execution was added",
          "The added line may run dynamic code or a shell command; context determines whether it is unsafe.",
          "Trace input provenance and prefer a parser or structured operation where possible.",
        );
      if (nonTestSource && jsDynamicCode && pollutesPrototype(text))
        addOnce(
          "prototype-pollution",
          "medium",
          "A prototype may be modified or polluted",
          "An added line writes to __proto__ or constructor.prototype, or merges request data into an object; context determines whether it is unsafe.",
          "Reject the keys __proto__, constructor and prototype before merging or assigning, or use Object.create(null), a Map or a schema-validated copy.",
        );
      if (nonTestSource && jsDynamicCode && disabledHeader.test(withoutLiterals(text)))
        addOnce(
          "security-headers",
          "medium",
          "A security header is turned off",
          "An added option sets a Helmet header, such as Content-Security-Policy or X-Frame-Options, to false.",
          "Keep the header and relax only the directive that causes the problem, or confirm that a proxy sets it.",
        );
      if (nonTestSource && (cookiePath(file.path) ? insecureCookie(text)
          : pythonPath(file.path) && insecurePythonCookie(text)))
        addOnce(
          "insecure-cookie",
          "medium",
          "A cookie is configured without secure attributes",
          "An added res.cookie, set_cookie or Set-Cookie line disables HttpOnly or Secure, or sets SameSite=None without Secure.",
          "Enable HttpOnly and Secure, use SameSite=Lax or Strict unless cross-site use needs SameSite=None with Secure, and avoid disabling cookie protections.",
        );
      if (pythonSource && deserializesObjects(text, ruamel))
        addOnce(
          "unsafe-deserialization",
          "medium",
          "Data is deserialized with a loader that can run code",
          "An added line calls pickle or loads YAML without SafeLoader, which can build arbitrary Python objects; context determines whether it is unsafe.",
          "Use yaml.safe_load() for YAML and json.loads() for data exchange, or confirm that the input can only come from a trusted source.",
        );
      if (phpSource && unserializesPhpObjects(text))
        addOnce(
          "unsafe-deserialization",
          "medium",
          "Data is unserialized into objects of any class",
          "An added line calls unserialize() without limiting allowed_classes, so the data can create objects and run their magic methods; context determines whether it is unsafe.",
          "Use json_decode() for data exchange, or pass ['allowed_classes' => false] when no objects are needed.",
        );
      if (xxeSource && parsesUnsafeXml(text, file.path))
        addOnce(
          "xxe",
          "medium",
          "An XML parser may resolve external entities",
          "An added parser setting permits DTDs or external entities. Check whether the parser handles untrusted XML.",
          "Use defusedxml in Python, disable resolveEntities/noent in Node.js, or enable disallow-doctype-decl and disable external DTDs in Java.",
        );
      if (nonTestSource && opensRequestPath(text, file.path))
        addOnce(
          "path-traversal",
          "medium",
          "A file path is built from request data",
          "An added line passes request parameters to a file operation, so a value such as ../../ can reach files outside the intended directory; a check on another line may already prevent it.",
          "Resolve the path with path.resolve() or os.path.realpath() and verify that it stays inside the base directory, or accept only a plain file name.",
        );
      if (nonTestSource && !seen.has("regex-backtracking") &&
          ((jsDynamicCode && addsSlowRegex(text)) || (pythonPath(file.path) && addsSlowPythonRegex(text))))
        addOnce(
          "regex-backtracking",
          "medium",
          "A regular expression may backtrack for a very long time",
          "An added pattern repeats a group that can match the same text in many ways, such as (a+)+, so a short input that does not match can block the process; context determines whether untrusted text reaches it.",
          "Rewrite the pattern so that each repeat starts or ends with a character the inner repeat cannot match, or limit the length of the input first.",
        );
      if (nonTestSource && jsDynamicCode && legacyCipherJs(text))
        addOnce(
          "weak-crypto",
          "medium",
          "A deprecated Node.js cipher call was added",
          "crypto.createCipher() and crypto.createDecipher() derive the key and IV from the password with one iteration of MD5 and no salt, and Node.js 22 removed them.",
          "Use crypto.createCipheriv() with a new random IV for each message, and derive a key from a password with crypto.scrypt() and a random salt.",
        );
      if (nonTestSource && ((jsDynamicCode && weakCryptoJs(text)) || (pythonPath(file.path) && weakCryptoPython(text))))
        addOnce(
          "weak-crypto",
          "medium",
          "A weak hash or random source was added",
          "An added line uses MD5 or SHA-1, or Math.random() beside a token, password, session or secret name; context determines whether it is unsafe.",
          "Use SHA-256 for hashes, crypto.randomBytes() or crypto.randomUUID() for random values, and a password hash such as scrypt for passwords.",
        );
      if (nonTestSource && logsSensitiveValue(text, file.path))
        addOnce(
          "sensitive-log",
          "medium",
          "A logging call prints a sensitive value",
          "An added line passes a variable or header named like a password, secret, token, API key, authorization or cookie to a logger; anyone who can read the logs may see it.",
          "Remove the value from the log call, or log a redacted form or a non-secret identifier.",
        );
      if (nonTestSource && requestsRequestUrl(text, file.path))
        addOnce(
          "ssrf",
          "medium",
          "An outbound request URL comes from request data",
          "An added line passes request input to an HTTP client, so a caller may make the server reach internal hosts (SSRF); a check on another line may already prevent it.",
          "Parse the URL and compare its scheme and host with an allowlist before the request, including after redirects.",
        );
      if (nonTestSource && redirectsToRequestUrl(text, file.path))
        addOnce(
          "open-redirect",
          "medium",
          "A redirect target comes from request data",
          "An added line passes request input to a redirect or a Location header, so a link to this site can send visitors to another site (open redirect); a check on another line may already prevent it.",
          "Redirect only to a path that starts with a single / (not // or /\\), or compare the host with an allowlist before redirecting.",
        );
      if (nonTestSource && buildsShellCommand(text, file.path))
        addOnce(
          "shell-injection",
          "medium",
          "A shell command is built from values",
          "An added line inserts a value into a command that a shell runs, so characters such as ; or $() in the value can start other commands; context determines whether it is unsafe.",
          "Pass the program and its arguments as a list without a shell, for example with execFile or spawn in Node.js, or quote each value with shlex.quote() in Python.",
        );
      if (sqlSource && buildsSqlFromValues(text, file.path))
        addOnce(
          "sql-injection",
          "medium",
          "A SQL query is built from values",
          "An added line interpolates or concatenates a value into a SQL statement; context determines whether it is unsafe.",
          "Pass values as bound parameters, and check dynamic table or column names against an allowlist.",
        );
      if (htmlSource && writesUnsafeHtml(text, file.path))
        addOnce(
          "unsafe-html",
          "medium",
          "Raw HTML is written to the page",
          "An added line passes a value to an HTML sink that does not escape it; context determines whether it is unsafe.",
          "Trace where the value comes from. Render it as text, or sanitize it with a maintained library first.",
        );
      if (hasDebugLeftover?.(text))
        addOnce(
          "debug-leftover",
          "low",
          "Debug statement was added",
          "An added line contains a breakpoint or console.log call that may be a debugging leftover.",
          "Remove it, or keep it only if the output or breakpoint is intentional.",
        );
    }
    const deploymentGraphqlSetting = graphqlDeploymentSetting(file);
    if (deploymentGraphqlSetting && nonTestSource && !debugOnlyPath.test(file.path) &&
        !/(?:^|\/)(?:dev|development|local|examples?)(?:\/|$)/i.test(file.path) &&
        !localConfigName.test(file.path.split("/").at(-1)) && !seen.has("graphql-debug")) {
      const productionGraphqlConfig = productionConfig || kubernetesManifest(file) ||
        /(?:^|[._/-])(?:prod|production|release)(?:[._/-]|$)/i.test(file.path);
      emit(
        "graphql-debug",
        productionGraphqlConfig ? "medium" : "low",
        file,
        deploymentGraphqlSetting.line,
        "GraphQL introspection or browser IDE is enabled",
        "An added line explicitly enables schema introspection, GraphQL Playground or GraphiQL outside a test or development-only file.",
        "Disable introspection and browser IDEs in production unless required; if they must remain enabled, protect the endpoint with authentication and network restrictions.",
      );
    }
    const pythonGraphqlView = graphqlPythonViewSetting(file);
    if (pythonGraphqlView && nonTestSource && !debugOnlyPath.test(file.path) &&
        !/(?:^|\/)(?:dev|development|local|examples?)(?:\/|$)/i.test(file.path) &&
        !localConfigName.test(file.path.split("/").at(-1)) && !seen.has("graphql-debug")) {
      seen.add("graphql-debug");
      const productionGraphqlConfig = productionConfig ||
        /(?:^|[._/-])(?:prod|production|release)(?:[._/-]|$)/i.test(file.path);
      emit(
        "graphql-debug",
        productionGraphqlConfig ? "medium" : "low",
        file,
        pythonGraphqlView.line,
        "GraphQL introspection or browser IDE is enabled",
        "An added line explicitly enables schema introspection, GraphQL Playground or GraphiQL outside a test or development-only file.",
        "Disable introspection and browser IDEs in production unless required; if they must remain enabled, protect the endpoint with authentication and network restrictions.",
      );
    }
    if (isTest(file.path) && file.status !== "deleted" && !seen.has("test-scope")) {
      const assertionCall = /^\s*(?:assert\b)|\b(?:expect|assert(?:\.\w+)?|self\.assert\w*|pytest\.raises|t\.(?:Error|Errorf|Fatal|Fatalf|Fail|FailNow)|require\.\w+)\s*\(/;
      const isAssertionLine = (line) => !/^\s*(?:\/\/|#|\*)/.test(line.text) && assertionCall.test(line.text);
      let removedAssertion = null;
      let addedAssertion = false;
      const flushHunk = () => {
        if (removedAssertion && !addedAssertion) {
          emit(
            "test-scope",
            "medium",
            file,
            null,
            "Test assertions were removed without replacement",
            "A diff hunk in a test file deletes one or more assertion calls without adding a replacement assertion.",
            "Confirm the removed assertions are intentionally retired or covered elsewhere, and restore any accidentally dropped checks.",
          );
          return true;
        }
        removedAssertion = null;
        addedAssertion = false;
        return false;
      };
      let emitted = false;
      for (const entry of reviewed.lines) {
        if (entry.kind === "hunk") {
          if (flushHunk()) {
            emitted = true;
            break;
          }
        } else if (entry.kind === "remove" && !removedAssertion && isAssertionLine(entry)) {
          removedAssertion = entry;
        } else if (entry.kind === "add" && isAssertionLine(entry)) {
          addedAssertion = true;
        }
      }
      if (!emitted) flushHunk();
    }
  }
  for (const { file, manifestOnly } of dependencyMismatches(parsed.files)) {
    emit(
      "lockfile",
      "medium",
      file,
      null,
      "Check dependency reproducibility",
      manifestOnly
        ? "A dependency manifest changed, but this patch contains no compatible lockfile kept or added in the same directory. Workspace lockfiles may live at an ancestor directory, and some ecosystems do not require one."
        : "A lockfile changed without a compatible manifest change in the same directory. Workspace and transitive updates can be intentional.",
      "Confirm the project’s dependency or workspace policy and regenerate the appropriate lockfile if applicable.",
    );
  }
  const runtime = parsed.files.filter(
    (file) =>
      /\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|cs|php)$/.test(file.path) &&
      !isTest(file.path) &&
      file.additions + file.deletions,
  );
  if (
    runtime.length &&
    !parsed.files.some(
      (file) => isTest(file.path) && file.additions + file.deletions,
    )
  )
    emit(
      "test-coverage",
      "low",
      runtime[0],
      null,
      "Confirm behavior is covered",
      "Source code changed, but this patch contains no changed test files. Existing tests may already cover it.",
      "Run the relevant suite and add a regression test when behavior changes.",
    );
  const inlineIgnores = new Map();
  const inlinePolicy = new Set(config.inlineSuppressions);
  for (const file of inlinePolicy.size ? parsed.files : []) {
    let lines = null;
    for (const line of file.lines) {
      if (line.kind !== "add") continue;
      const rules = inlineIgnoreRules(line.text, file.path, inlinePolicy);
      if (rules.length) (lines ??= new Map()).set(line.new, rules);
    }
    if (lines) inlineIgnores.set(file.path, lines);
  }
  const { active: configured, suppressed } = configureFindings(findings, config);
  const active = configured.filter((finding) => {
    const destination = finding.rule === "deleted-tests" && movedTests.get(finding.path);
    if (destination) {
      suppressed.push({ ...finding, justification: `Complete deleted test content reappears unchanged in added test file ${destination}. Verify test discovery and imports after the move.` });
      return false;
    }
    if (finding.line !== null && inlineIgnores.get(finding.path)?.get(finding.line)?.includes(finding.rule)) {
      suppressed.push({ ...finding, justification: "Suppressed by an inline patchscope-ignore directive." });
      return false;
    }
    return true;
  });
  active.sort(
    (a, b) =>
      severityRank[b.severity] - severityRank[a.severity] ||
      Number(b.rule === "workflow-privilege") - Number(a.rule === "workflow-privilege") ||
      compareText(a.path, b.path),
  );
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of active) counts[finding.severity]++;
  const fileLevels = new Map();
  for (const finding of active) {
    if (!fileLevels.has(finding.path)) fileLevels.set(finding.path, finding.severity);
  }
  const modules = new Map();
  const files = parsed.files.map(({ lines, ...file }) => {
    file.level = fileLevels.get(file.path) ?? "clear";
    if (!modules.has(file.module)) modules.set(file.module, {
      name: file.module, files: 0, additions: 0, deletions: 0, criticalFiles: 0, level: "clear",
    });
    const module = modules.get(file.module);
    module.files++;
    module.additions += file.additions;
    module.deletions += file.deletions;
    module.criticalFiles += Number(file.critical);
    if (severityRank[file.level] > severityRank[module.level]) module.level = file.level;
    return file;
  });
  return {
    version: 2,
    summary: {
      files: files.length,
      additions: files.reduce((s, f) => s + f.additions, 0),
      deletions: files.reduce((s, f) => s + f.deletions, 0),
      findings: active.length,
      suppressed: suppressed.length,
      criticalFiles: files.filter((file) => file.critical).length,
      level: active[0]?.severity ?? "clear",
      counts,
    },
    findings: active,
    suppressed,
    configuration: {
      disabledRules: Object.keys(config.rules).filter((rule) => config.rules[rule] === "off"),
      severityOverrides: Object.fromEntries(Object.entries(config.rules).filter(([, value]) => value !== "off")),
    },
    files,
    modules: [...modules.values()].sort((a, b) => severityRank[b.level] - severityRank[a.level] || compareText(a.name, b.name)),
    incomplete: parsed.incomplete,
    warnings: parsed.warnings,
    scope:
      "Heuristic diff triage. Not a security audit or proof that a change is safe.",
  };
}
export function toMarkdown(report, { maxLength = Infinity } = {}) {
  const { summary } = report;
  const header = [
    "# PatchScope review checklist",
    "",
    `**${summary.files} files · +${summary.additions} / -${summary.deletions} · ${summary.findings} review prompts**`,
    "",
  ];
  const overview = report.modules?.length ? [
      "## Changed modules", "",
      "| Module | Files | Added | Removed | Critical | Risk |",
      "| --- | ---: | ---: | ---: | ---: | --- |",
      ...report.modules.map((m) => `| ${markdownLiteral(m.name)} | ${m.files} | ${m.additions} | ${m.deletions} | ${m.criticalFiles} | ${m.level.toUpperCase()} |`),
      "",
    ] : [];
  const notes = [markdownText(report.scope),
    "",
    ...(report.configuration?.disabledRules?.length ? [
      `Disabled rules: ${report.configuration.disabledRules.map(markdownText).join(", ")}.`, "",
    ] : []),
    ...report.warnings.map((w) => `> ${markdownText(w)}`),
    "",
  ];
  // Each severity starts with its own heading, in the section of its first finding.
  const groups = new Map();
  for (const finding of report.findings) {
    if (!groups.has(finding.severity)) groups.set(finding.severity, []);
    groups.get(finding.severity).push(finding);
  }
  const details = [...groups].flatMap(([severity, group]) =>
    group.map((f, index) => [
      ...(index ? [] : [`## ${severity.toUpperCase()} (${group.length})`, ""]),
      ...findingMarkdown(f, f.line || null),
    ]));
  if (!report.findings.length)
    details.push(["No active heuristic flags. Review and test the patch normally.", ""]);
  if (report.suppressed?.length) {
    details.push(["## Suppressed prompts", ""]);
    for (const f of report.suppressed)
      details.push([`- ${markdownText(f.rule)} · ${markdownLiteral(f.path)}${f.line ? `:${f.line}` : ""}: ${markdownLiteral(f.justification)}`]);
  }
  const footer = "\n---\nGenerated with [PatchScope](https://brunnojob.github.io/patchscope/).\n";
  const omission = "\nSome details were omitted. See the complete Markdown report in the workflow outputs.\n";
  const lines = [];
  const bytes = (value) => new TextEncoder().encode(value).length;
  let length = bytes(footer);
  const sectionBudget = maxLength - bytes(omission);
  for (const section of [header, overview, notes, ...details]) {
    const size = bytes(section.join("\n")) + 1;
    if (length + size > sectionBudget) {
      lines.push(omission);
      break;
    }
    lines.push(...section);
    length += size;
  }
  return lines.join("\n") + footer;
}
