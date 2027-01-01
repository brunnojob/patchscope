import { isTest } from "./review-context.js";
import { matchesPath } from "./config.js";

const codeFile = /\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|cs|php)$/i;
const comment = /^\s*(?:#|\/\/|\/?\*)/;
const quotedLiteral = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`/.source;
// "#" also starts JavaScript private names and "//" is Python's floor division.
const hashLiteral = new RegExp(`${quotedLiteral}|#.*$`, "g");
const slashLiteral = new RegExp(`${quotedLiteral}|//.*$`, "g");
const mixedLiteral = new RegExp(`${quotedLiteral}|(?://|#).*$`, "g");
const jwtLiteral = new RegExp(`${quotedLiteral}|/\\*.*?(?:\\*/|$)|//.*$`, "g");
// jwt.sign(payload, secret) and jwt.verify(token, secret) both take the key second.
const jwtCall = /(?<![\w$])jwt\s*\.\s*(?:sign|verify)\s*\(/g;
// Nonempty static strings are masked to "" and empty ones to 0.
const literalKey = /^(?:""|0)$/;
const branch = /\b(?:if|elif|else\s+if|for|while|case|catch|except)\b|&&|\|\||\?\?/g;

export const severityRank = Object.freeze({ clear: 0, low: 1, info: 1, medium: 2, high: 3, critical: 4 });

export function moduleFor(path) {
  const parts = path.split("/");
  if (parts.length === 1) return ".";
  const workspace = /^(?:apps|packages|services|libs|crates)$/.test(parts[0]);
  return parts.slice(0, workspace && parts.length > 2 ? 2 : 1).join("/");
}

export function criticalPath(path) {
  if (isTest(path) || /^(?:docs|examples)\//i.test(path) || /\.md$/i.test(path)) return false;
  return /^\.github\/workflows\/|(?:^|\/)(?:auth|authentication|authorization|permissions|security|billing|payments|migrations|deploy|deployment|infra|terraform|k8s)(?:\/|[._-]|$)|(?:^|\/)(?:CODEOWNERS|Dockerfile(?:\.[^/]+)?|middleware\.[^/]+)$/i.test(path);
}

const providerToken = /(?<![\w-])(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22,}|(?:AKIA|ASIA)[A-Z0-9]{16}|xox[baprs]-[A-Za-z0-9-]{12,}|(?:sk|rk)_live_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{35})(?![\w-])/g;
// Only complete dummy values are exempt. A word inside a token is not evidence.
const providerPrefix = /^(?:gh[pousr]_|github_pat_|AKIA|ASIA|xox[baprs]-|(?:sk|rk)_live_|AIza)/;
function isProviderPlaceholder(value) {
  const prefix = providerPrefix.exec(value)?.[0];
  if (!prefix) return false;
  const body = value.slice(prefix.length);
  return value === "AKIAIOSFODNN7EXAMPLE" ||
    /^(?:x+|0+)(?:[-_](?:x+|0+))*$/i.test(body) ||
    /^(?:changeme|placeholder|example|dummy|sample|redacted)(?:[-_]?\d+)?$/i.test(body) ||
    /^\d{12}-\d{12}-(?:dummy|example|sample)-secret$/i.test(body);
}

function hasProviderToken(text) {
  for (const [token] of text.matchAll(providerToken))
    if (!isProviderPlaceholder(token)) return true;
  return false;
}
const namedSecret = /(?<![\w.-])[\w.-]*(?:api[_-]?key|access[_-]?key|client[_-]?secret|secret|token|password)\b["']?\s*[:=]\s*(?:"([^"\s]{16,})"|'([^'\s]{16,})'|([\w/+.-]{16,})(?=\s*(?:[#;,}]|$)))/i;
const placeholder = /example|sample|placeholder|changeme|your[_-]|^x+$|^0+$|^test/i;

// The user can be empty, as in redis://:password@host.
const databaseUrl = /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver)(?:\+\w+)?:\/\/[^:@\s/]*:([^@\s/"'`]+)@/gi;
// ${name}, $name, $(name), #{name}, {name}, {{name}}, %s, %(name)s and %name% are filled in later.
const passwordReference = /[$#]\{|^\$(?:\(|[a-z_]\w*$)|^\{.*\}$|^%(?:s|\(\w+\)s|\w+%)$/i;
const passwordPlaceholder = /^(?:pass(?:word|wd)?|pwd|secret|example|sample|placeholder|changeme|your[_-](?:pass(?:word|wd)?|secret)|x+|0+|<.*>|\*+)$/i;

function hasDatabasePassword(text) {
  return [...text.matchAll(databaseUrl)].some(([, password]) =>
    !passwordReference.test(password) && !passwordPlaceholder.test(password));
}

function shannonEntropy(value) {
  const counts = new Map();
  for (const character of value) counts.set(character, (counts.get(character) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    entropy -= probability * Math.log2(probability);
  }
  return entropy;
}

// Returns the masked text of the second argument, or null when the line has none.
function jwtKey(masked, start) {
  let from = null;
  const stack = [];
  for (const { 0: token, index } of masked.slice(start).matchAll(/[()[\]{},]/g)) {
    const at = start + index;
    if ("([{".includes(token)) stack.push(token);
    else if (")]}".includes(token) && stack.length) stack.pop();
    else if (stack.length) continue;
    else if (from === null && token === ",") from = at + 1;
    else if (from !== null) return masked.slice(from, at);
    else if (token === ")") return null;
  }
  return null;
}

const bare = (value) => value.trim().replace(/^\(+|\)+$/g, "");

function hasLiteralJwtKey(text) {
  if (!text.includes("jwt") || /^\s*[#*]/.test(text)) return false;
  // Mask strings before counting delimiters. Only nonempty static strings become "".
  const code = text.replace(jwtLiteral, (value) => {
    if (value.startsWith("/")) return " ";
    if (value.length === 2) return "0";
    // A template with a live interpolation is not a literal.
    if (value.startsWith("`") && value.replace(/\\./g, "").includes("${")) return "x";
    return '""';
  });
  for (const { 0: call, index } of code.matchAll(jwtCall)) {
    const key = jwtKey(code, index + call.length);
    if (key === null) continue;
    // Only the key argument is checked, and only a literal branch of it counts.
    if (key.split(/\|\||\?\?/).some((part) => literalKey.test(bare(part)))) return true;
  }
  return false;
}

export function secretRule(text, path) {
  if (/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/.test(text))
    return "private-key";
  if (hasLiteralJwtKey(text)) return "credential";
  if (hasProviderToken(text) || hasDatabasePassword(text))
    return "credential";
  const match = namedSecret.exec(text);
  const configPath = /(?:^|\/)\.env[^/]*$|\.(?:json|ya?ml|toml|ini|cfg|conf|properties)$/i.test(path);
  const value = match?.slice(1).find(Boolean);
  if (value && !isProviderPlaceholder(value) && !placeholder.test(value) && (!match[3] || configPath)) return "credential";

  // A source identifier or environment reference is not a literal credential.
  // Generic entropy applies to quoted assignments and bare config values.
  if (/(?:^|\/)(?:[^/]+\.lockb?|[^/]*-lock\.ya?ml|package-lock\.json|npm-shrinkwrap\.json|go\.sum)$/i.test(path)) return null;
  const assignment = /[:=]\s*(?:"([\w/+.-]{24,128}={0,2})"|'([\w/+.-]{24,128}={0,2})'|([\w/+.-]{24,128}={0,2})\s*(?:[#;,}\])]|$))/.exec(text);
  if (!assignment || /\b(?:sha\d*|checksum|digest|integrity|hash|commit)\s*["']?\s*[:=]/i.test(text)) return null;
  const candidate = assignment[1] ?? assignment[2] ?? (configPath ? assignment[3] : "");
  return candidate && !isProviderPlaceholder(candidate) && !placeholder.test(candidate) && !/^[a-f\d]+$/i.test(candidate) &&
    /[A-Z]/.test(candidate) && /[a-z]/.test(candidate) && /\d/.test(candidate) &&
    shannonEntropy(candidate) >= 4.1 ? "credential" : null;
}

export function branchPoints(file) {
  const count = { added: 0, removed: 0 };
  if (file.binary || !codeFile.test(file.path)) return count;
  const operators = /\.py$/i.test(file.path) ? /\b(?:and|or)\b/g : null;
  const literal = /\.(?:py|rb)$/i.test(file.path) ? hashLiteral : /\.php$/i.test(file.path) ? mixedLiteral : slashLiteral;
  const privateName = /\.[cm]?[jt]sx?$/i.test(file.path) ? /^\s*#[\w$]/ : null;
  for (const line of file.lines) {
    if ((line.kind !== "add" && line.kind !== "remove") ||
      (comment.test(line.text) && !privateName?.test(line.text))) continue;
    const code = line.text.replace(literal, " ");
    const points = (code.match(branch)?.length ?? 0) + (operators ? code.match(operators)?.length ?? 0 : 0);
    count[line.kind === "add" ? "added" : "removed"] += points;
  }
  return count;
}

const normalize = (text) => text.trim().replace(/\s+/g, " ");
const jsFunction = /^\s*export\s+(?:default\s+)?(?:async\s+)?function(?:\s*\*)?\s+(\w+)\s*\(([^()]*)\)\s*(?::\s*([^={]+))?/;
const jsArrow = /^\s*export\s+(?:const|let)\s+(\w+)\s*=\s*(?:async\s*)?\(([^()]*)\)\s*(?::([^=]+))?=>/;
const pyFunction = /^(?:async\s+)?def\s+([a-zA-Z]\w*)\s*\(([^()]*)\)\s*(?:->([^:]+))?:/;
const jsRoute = /^\s*(?:app|api|router|server)\s*\.\s*(get|post|put|patch|delete|head|options|all)\s*\(\s*(['"])(\/[^'"]*)\2/i;
const pyRoute = /^\s*@\w+\.(get|post|put|patch|delete|head|options|route)\(\s*(['"])(\/[^'"]*)\2/;
const graphType = /^\s*(?:extend\s+)?(type|input|interface|enum)\s+(\w+)[^{]*\{/;
const graphField = /^\s*(\w+)(?:\s*(\([^()]*\)))?\s*:\s*([[!\]\w]+)/;
const yamlKey = /^(\s*)(?:"([^"]+)"|'([^']+)'|([/\w{}.-]+))\s*:\s*(.*)$/;
const apiMethod = /^(?:get|post|put|patch|delete|head|options|trace)$/i;

function callable(text, isPython) {
  const match = isPython ? pyFunction.exec(text) : jsFunction.exec(text) ?? jsArrow.exec(text);
  if (!match) return null;
  const params = match[2].trim();
  // Nested types and defaults require a parser. Keep their presence without guessing compatibility.
  const parts = /[<{\["']/.test(params) ? null : params.split(",").map(normalize).filter(Boolean);
  return { key: match[1], params: parts, isPython, returns: normalize(match[3] ?? "").replace(/\s*;$/, "") };
}

function signatureChanged(old, next) {
  if (old.returns && next.returns && old.returns !== next.returns) return true;
  if (!old.params || !next.params) return false;
  const compatible = (before, after) => {
    const split = (parameter) => {
      const declaration = normalize(parameter.split("=")[0]).replace(/\?/, "");
      if (old.isPython) return declaration;
      // JavaScript and TypeScript call sites pass arguments positionally.
      return declaration.replace(/^(\.\.\.)?\w+\s*:?\s*/, "$1");
    };
    // Default values and optional markers do not change an existing positional parameter's type.
    return split(before) === split(after) &&
      (!/[?=]/.test(before) || /[?=]/.test(after));
  };
  return old.params.length > next.params.length ||
    old.params.some((parameter, index) => !compatible(parameter, next.params[index])) ||
    next.params.slice(old.params.length).some((parameter) => !/[?=]|^\.\.\.|^\*/.test(parameter));
}

function compare(before, after, changed) {
  for (const [key, old] of before) {
    const next = after.get(key);
    if (old.changed && !old.required && (!next || changed(old, next))) return { line: next?.line ?? null };
  }
  return null;
}

function publicSurface(file, options, side) {
  const surfaces = { signatures: new Map(), routes: new Map(), schemas: new Map() };
  let graphParent = null;
  const yamlParents = [];
  const put = (map, key, line, shape = {}) => map.set(key, {
    ...shape, changed: line.kind !== "context", line: line.new,
  });
  for (const line of file.lines) {
    if (line.kind === "hunk") {
      const context = line.text.split(" @@")[1] ?? "";
      graphParent = options.graph ? graphType.exec(context) : null;
      yamlParents.length = 0;
      continue;
    }
    if (line[side] === null || comment.test(line.text)) continue;
    const text = line.text;
    const route = (options.js ? jsRoute : pyRoute).exec(text);
    if ((options.js || options.py) && route) {
      const flaskMethods = route[1] === "route" && /\bmethods\s*=\s*\[([^\]]*)\]/.exec(text);
      const methods = flaskMethods ? (flaskMethods[1].match(/\b[A-Z]+\b/g) ?? [])
        : [route[1] === "route" ? "get" : route[1]];
      for (const method of methods) put(surfaces.routes, method.toLowerCase() + " " + route[3], line);
    }
    if (options.js || options.py) {
      const signature = callable(text, options.py);
      if (signature) put(surfaces.signatures, signature.key, line, signature);
    }
    if (options.graph) {
      const type = graphType.exec(text);
      if (type) {
        graphParent = type;
        put(surfaces.schemas, graphParent[2], line, { shape: graphParent[1] });
      } else if (/^\s*}/.test(text)) graphParent = null;
      const field = graphParent && graphField.exec(text);
      if (field) put(surfaces.schemas, graphParent[2] + "." + field[1], line, {
        shape: normalize((field[2] ?? "") + field[3]),
      });
      const enumValue = graphParent?.[1] === "enum" && /^\s*(\w+)\s*(?:@|#|$)/.exec(text);
      if (enumValue) put(surfaces.schemas, graphParent[2] + "." + enumValue[1], line);
    }
    if (options.openapi) {
      const match = yamlKey.exec(text);
      if (!match) {
        const item = /^(\s*)-\s+([\w.-]+)\s*$/.exec(text);
        const parent = yamlParents.at(-1);
        if (item && parent?.key === "required" && item[1].length >= parent.indent)
          put(surfaces.schemas, JSON.stringify([...yamlParents.map(({ key }) => key), item[2]]), line, { required: true });
        continue;
      }
      const key = match[2] ?? match[3] ?? match[4];
      const indent = match[1].length;
      while (yamlParents.length && indent <= yamlParents.at(-1).indent) yamlParents.pop();
      const parents = yamlParents.map((entry) => entry.key);
      if (key.startsWith("/")) {
        put(surfaces.routes, key, line);
      } else if (parents.at(-1)?.startsWith("/") && apiMethod.test(key)) {
        put(surfaces.routes, key.toLowerCase() + " " + parents.at(-1), line);
      }
      const qualified = JSON.stringify([...parents, key]);
      if (parents.includes("schemas") || parents.includes("schema") || parents.includes("properties")) {
        if (parents.at(-1) === "properties" || parents.at(-1) === "schemas" || /^(?:type|format)$/.test(key)) {
          put(surfaces.schemas, qualified, line, { shape: normalize(match[5]) });
        }
        const required = key === "required" && /^\[([^\]]*)\]/.exec(match[5]);
        if (required) for (const item of required[1].split(",").map((value) => value.trim().replace(/^['"]|['"]$/g, "")).filter(Boolean)) {
          put(surfaces.schemas, JSON.stringify([...parents, key, item]), line, { required: true });
        }
      }
      if (!match[5] && yamlParents.length < 64) yamlParents.push({ key, indent });
    }
  }
  return surfaces;
}

export function breakingChanges(file, criticalRoutes = []) {
  if (file.binary || isTest(file.path)) return {};
  const options = {
    js: /\.[cm]?[jt]sx?$/i.test(file.path),
    py: /\.py$/i.test(file.path),
    graph: /\.(?:graphql|gql|graphqls)$/i.test(file.path),
    openapi: /(?:openapi|swagger)[^/]*\.ya?ml$/i.test(file.path),
  };
  if (!Object.values(options).some(Boolean) ||
      (!criticalRoutes.length && ((!file.deletions && file.status === "added") || (!file.deletions && !options.openapi)))) return {};
  const before = publicSurface(file, options, "old"), after = publicSurface(file, options, "new");
  const required = [...after.schemas.entries()].find(([key, item]) => item.required && item.changed && !before.schemas.has(key));
  return {
    criticalRoute: criticalRoutes.length ? [...after.routes, ...before.routes].find(([key, item]) =>
      item.changed && matchesPath(key.slice(key.indexOf("/")), criticalRoutes))?.[1] : null,
    signature: compare(before.signatures, after.signatures, signatureChanged),
    route: compare(before.routes, after.routes, () => false),
    schema: required ? { line: required[1].line }
      : compare(before.schemas, after.schemas, (old, next) => old.shape !== next.shape),
  };
}
