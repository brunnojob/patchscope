// Find authentication and rate-limit middleware that a patch removes from
// Express, Fastify and similar routes. The old and the new side of each hunk
// are read separately and compared per route, so a guard that is reformatted,
// moved or replaced by another one of its kind stays quiet.

const maxCall = 4000;

// Names are split into words first: verifyJWT is "verify jwt".
const words = (name) => name.replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, "$1$3 $2").replace(/[_$\s]+/g, " ").trim().toLowerCase();
const subject = "auth|authn|authz|authed|authenticated|authentication|authorized|authorization|jwt|token|session|api key";
const guardNames = {
  auth: new RegExp([
    String.raw`\b(?:requires?|ensure|verify|check|enforce|assert|is|must be) (?:(?:valid|access|bearer|firebase|id|user) )?(?:${subject}|logged in|signed in|admin|roles?|permissions?|scopes?)\b`,
    String.raw`\b(?:requires?|ensure) (?:login|user)\b`,
    // Longer names such as requireRemoteAgentAuth and adminAuth, but not skipAuth or OAuth.
    String.raw`\b(?:requires?|ensure|verify|check|enforce) (?:\w+ ){1,3}(?:auth|authentication|authorization|jwt|access|permissions?)$`,
    String.raw`^(?!(?:no|skip|without|optional|disable|o)\b)\w+ auth$`,
    String.raw`\bvalidate (?:(?:access|bearer|id) )?(?:${subject})\b`,
    String.raw`\b(?:auth|jwt|login|session|token|admin|access) (?:middleware|guard|required|check|only)\b`,
    String.raw`^(?:authenticate|authenticated|authorize|authorized|restrict to|express ?jwt|(?:jwt|basic|bearer) auth|protect(?:ed)?(?: routes?)?$)\b`,
    String.raw`^has (?:any )?(?:roles?|permissions?|scopes?)\b`,
  ].join("|")),
  limit: /\b(?:rate ?limit(?:er|ing|s)?|\w*limiter|slow down|throttler?|throttling)\b/,
};
const kinds = Object.keys(guardNames);
const guardPackage = /["'`][^"'`]*(?:rate-limit|slow-down)[^"'`]*["'`]/;
const mayRemoveGuard = /auth|jwt|token|session|api_?key|logged|signed|login|user|admin|role|permission|scope|protect|restrict|limit|slow|throttl/i;

const kindOf = (name) => kinds.find((kind) => guardNames[kind].test(words(name)));

// Strings keep their quotes and length, and comments become spaces.
const literals = /\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|(["'])(?:\\.|(?!\1)[^\\\n])*\1?|`(?:\\[^]|[^`\\])*`?/g;
const mask = (code) => code.replace(literals, (token) =>
  token[0] === "/" ? token.replace(/[^\n]/g, " ") : token.replace(/[^\n"'`]/g, "_"));

// Split at top-level commas from start to the bracket that closes the list.
function splitList(code, start, end = code.length) {
  const parts = [];
  let depth = 0;
  let from = start;
  for (let index = start; index < end; index++) {
    const char = code[index];
    if ("([{".includes(char)) depth++;
    else if (")]}".includes(char) && !depth--) return { parts: [...parts, [from, index]], end: index };
    else if (char === "," && !depth) {
      parts.push([from, index]);
      from = index + 1;
    }
  }
  return { parts: [...parts, [from, end]], end };
}

const hookNames = /^(?:onRequest|preParsing|preValidation|preHandler|beforeHandler|middlewares?)$/;
const functionStart = /^(?:async\b\s*)?(?:function\b|\([^()]*\)\s*(?::[^=]*)?=>|[\w$]+\s*=>)/;

// The guards that one middleware argument names: requireAuth, rateLimit({...}),
// passport.authenticate("jwt"), [requireAuth, limiter] or { preHandler: requireAuth }.
function argumentGuards(side, [from, to], depth = 0) {
  const { raw, code } = side;
  const skipped = /^\s*(?:\.\.\.\s*)?(?:await\s+)?/.exec(code.slice(from, to))[0].length;
  from += skipped;
  const text = code.slice(from, to).trimEnd();
  if (!text || depth > 4 || functionStart.test(text)) return [];
  if (text[0] === "[") return splitList(code, from + 1, to).parts.flatMap((part) => argumentGuards(side, part, depth + 1));
  if (text[0] === "{") return splitList(code, from + 1, to).parts.flatMap(([start, end]) => {
    const key = /^(\s*)([\w$]+)\s*:/.exec(code.slice(start, end));
    if (!key) return [];
    const value = [start + key[0].length, end];
    if (hookNames.test(key[2]) || key[2] === "config") return argumentGuards(side, value, depth + 1);
    return key[2] === "rateLimit" && !/^\s*false\b/.test(code.slice(...value)) ? [{ kind: "limit", at: start + key[1].length }] : [];
  });
  if (/^(?:require|import)\s*\(/.test(text)) return guardPackage.test(raw.slice(from, to)) ? [{ kind: "limit", at: from }] : [];
  const chain = /^[\w$]+(?:\s*\??\.\s*[\w$]+)*/.exec(text)?.[0];
  if (!chain) return [];
  const names = chain.split(/\s*\??\.\s*/);
  // "auth" alone is a guard as auth, auth("admin"), auth.required or fastify.auth([...]).
  const kind = names.map(kindOf).find(Boolean) ??
    (/^auth(?:\.required)?$|^(?:app|server|fastify)\.auth$/.test(names.join(".")) ? "auth" : null);
  return kind ? [{ kind, at: from, bare: chain === "auth" && text === "auth" }] : [];
}

// The brackets in const name = [...] or const name = compose(...), when the hunk shows them.
function definition(side, name) {
  const start = new RegExp(String.raw`\b(?:const|let|var)\s+${name.replace(/\$/g, "\\$&")}\s*=\s*(?:[\w$.]+\s*\(|\[)`).exec(side.code);
  if (!start) return [];
  const from = start.index + start[0].length;
  return splitList(side.code, from, Math.min(side.code.length, from + maxCall)).parts;
}

// Any guard name in the call counts as kept, except plain values in an inline handler.
// A plain name may stand for a list of middleware that the patch defines.
function mentionedKinds(side, parts, sides = []) {
  const found = new Set();
  for (const part of parts) {
    const name = /^\s*(?:\.\.\.\s*)?([\w$]+)\s*$/.exec(side.code.slice(...part))?.[1];
    if (name) for (const other of sides) for (const kind of mentionedKinds(other, definition(other, name))) found.add(kind);
  }
  for (const part of parts) {
    const text = side.code.slice(...part);
    const names = functionStart.test(text.trimStart()) ? /[\w$]+(?=\s*\()/g : /[\w$]+/g;
    for (const { 0: name, index } of text.matchAll(names)) {
      const kind = name === "auth" ? "auth" : kindOf(name);
      if (kind && !/^\s*:\s*false\b/.test(text.slice(index + name.length, index + name.length + 40))) found.add(kind);
    }
    if (guardPackage.test(side.raw.slice(...part))) found.add("limit");
  }
  return found;
}

const routeCall = /\.\s*(get|post|put|patch|delete|head|options|all|use|route|register|addHook)\s*(?:<[^()]{0,200}>\s*)?\(/g;

function readCalls(side) {
  const { raw, code } = side;
  const calls = [];
  let chained = null;
  for (const match of code.matchAll(routeCall)) {
    const method = match[1];
    const start = match.index + match[0].length;
    const { parts, end } = splitList(code, start, Math.min(code.length, start + maxCall));
    // Drop the empty part after a trailing comma, unless the hunk ends inside the call.
    if (parts.length > 1 && code[end] === ")" && !code.slice(...parts.at(-1)).trim()) parts.pop();
    const before = code.slice(Math.max(0, match.index - 100), match.index).trimEnd();
    const receiver = /(?<![\w$.])[\w$]+(?:\s*\.\s*[\w$]+)*$/.exec(before)?.[0].replace(/\s/g, "") ?? "";
    const text = (part) => (part ? raw.slice(...part).trim().replace(/\s+/g, " ") : "");
    const first = text(parts[0]);
    const call = { side, receiver, method, start: match.index, end, parts };

    if (method === "route") {
      if (!first.startsWith("{")) {
        // router.route("/users").get(requireAuth, list): the verbs that follow belong to this path.
        chained = { receiver, path: first, end };
        continue;
      }
      const option = (name) => new RegExp(String.raw`(?:^|[{,\s])${name}\s*:\s*([^,}]+)`).exec(first)?.[1].trim() ?? "";
      calls.push({ ...call, path: option("(?:url|path)"), key: `${receiver} route ${option("method")} ${option("(?:url|path)")}`, guards: argumentGuards(side, parts[0]) });
      continue;
    }
    if (method === "register" || method === "addHook") {
      const guards = argumentGuards(side, parts[method === "addHook" ? 1 : 0] ?? [start, start])
        .filter(({ kind }) => method === "addHook" || kind === "limit");
      calls.push({ ...call, shared: true, path: "", guards });
      continue;
    }

    // Without a name in front it is a builder, such as a tRPC procedure.
    if (method === "use" && !receiver) continue;
    const lead = argumentGuards(side, parts[0]);
    const chain = chained && !code.slice(chained.end + 1, match.index).trim() ? chained : null;
    let path = first;
    let middleware = parts.slice(1);
    if (method === "use" ? !/^["'`/[]/.test(first) || lead.length : chain) {
      path = method === "use" ? "" : chain.path;
      middleware = parts;
    } else if (lead.length) continue; // Not a route: a map or cache lookup by token, for example.
    if (method !== "use" && chain) {
      call.receiver = chain.receiver;
      chain.end = end;
    }
    const guards = middleware.map((part) => argumentGuards(side, part));
    const last = guards.at(-1) ?? [];
    // app.use("/auth", auth) mounts a router.
    if (method === "use" && path && last.some(({ bare }) => bare)) last.length = 0;
    // The last argument of a route is its handler. When use() or all() ends with a guard, it guards what follows.
    const shared = /^(?:use|all)$/.test(method) && last.length > 0;
    if (!shared && !/^\s*\{/.test(code.slice(...(middleware.at(-1) ?? [0, 0])))) last.length = 0;
    calls.push({ ...call, shared, path, chained: Boolean(chain), guards: guards.flat(),
      key: `${call.receiver} ${method} ${path}${method === "use" ? ` ${text(middleware.at(-1))}` : ""}` });
  }
  return calls;
}

// One side of a hunk as text, with the diff line of every character.
function readSide(lines, omitted) {
  const kept = lines.filter(({ kind }) => kind !== omitted);
  const starts = [];
  let length = 0;
  for (const { text } of kept) {
    starts.push(length);
    length += text.length + 1;
  }
  const raw = kept.map(({ text }) => text).join("\n");
  const side = { raw, code: mask(raw) };
  const position = (index) => {
    let low = 0;
    for (let high = kept.length; high - low > 1;) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= index) low = middle;
      else high = middle;
    }
    return low;
  };
  side.lineAt = (index) => kept[position(index)];
  side.touches = (kind, { start, end }) => {
    for (let index = position(start); index < kept.length && starts[index] <= end; index++)
      if (kept[index].kind === kind) return true;
    return false;
  };
  return side;
}

function readFile(file) {
  const hunks = [];
  for (const line of file.lines) {
    if (line.kind === "hunk") hunks.push([]);
    else hunks.at(-1)?.push(line);
  }
  const before = [];
  const after = [];
  const newSides = [];
  hunks.forEach((lines, hunk) => {
    for (const [calls, omitted, kind] of [[before, "add", "remove"], [after, "remove", "add"]]) {
      const side = readSide(lines, omitted);
      if (kind === "add") newSides.push(side);
      for (const call of readCalls(side)) calls.push(Object.assign(call, { hunk, changed: side.touches(kind, call) }));
    }
  });
  return { before, after, newSides };
}

// "/admin/*" and "*" cover what starts with "/admin" and everything.
const literalPath = (path) => /^(["'`])([/*][^"'`]*)\1$/.exec(path)?.[2].replace(/\/?\*.*$/, "") ?? null;
const hasGuard = (call, kind) => call.guards.some((guard) => guard.kind === kind);

// Reports show line numbers of the new file: the line that follows a removed one, or the last one before it.
function newLineAt(file, removed) {
  const index = file.lines.indexOf(removed);
  const inHunk = (lines) => {
    const end = lines.findIndex(({ kind }) => kind === "hunk");
    return lines.slice(0, end < 0 ? lines.length : end).find(({ kind }) => kind !== "remove")?.new;
  };
  return inHunk(file.lines.slice(index + 1)) ?? inHunk(file.lines.slice(0, index).reverse()) ?? null;
}

// Whether the patch removes the router that a guard was registered on.
function routerRemoved(file, receiver) {
  const declaration = new RegExp(String.raw`\b(?:const|let|var)\s+${receiver.replace(/[$.]/g, "\\$&")}\s*[=:]`);
  const kinds = new Set(file.lines.filter(({ kind, text }) => kind !== "hunk" && declaration.test(text)).map(({ kind }) => kind));
  return kinds.size === 1 && kinds.has("remove");
}

// Whether a shared guard, such as router.use(requireAuth), applies to a route.
function covers(shared, route) {
  if (shared.changed) return true;
  if (shared.receiver !== route.receiver && !/^(?:app|server|fastify)$/.test(shared.receiver)) return false;
  const base = literalPath(shared.path);
  return !shared.path || (base !== null && `${literalPath(route.path) ?? ""}/`.startsWith(`${base}/`));
}

const isRouteFile = (file) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file.path) && file.status !== "deleted" && !file.binary;

// A patch-wide view: a guard for the whole app may move to another file.
export function guardsAddedElsewhere(files) {
  let added = null;
  return (file, kind) => {
    added ??= files.filter((other) => isRouteFile(other) && other.lines.some((line) => line.kind === "add" && mayRemoveGuard.test(line.text)))
      .flatMap((other) => readFile(other).after.filter((call) => call.shared && call.changed).map((call) => ({ path: other.path, call })));
    return added.some(({ path, call }) => path !== file.path && hasGuard(call, kind));
  };
}

// The first removed guard of each kind, with the line to review.
export function removedGuards(file, addedElsewhere = () => false) {
  if (!isRouteFile(file) || !file.lines.some((line) => line.kind === "remove" && mayRemoveGuard.test(line.text))) return [];
  const { before, after, newSides } = readFile(file);
  const byKey = (calls) => {
    const routes = new Map();
    for (const call of calls) if (!call.shared) routes.set(call.key, [...(routes.get(call.key) ?? []), call]);
    return routes;
  };
  const oldRoutes = byKey(before);
  const newRoutes = byKey(after);
  // Routes that only one side of a hunk has. A single pair is a route edited in place, for example with a new path.
  const unmatched = (calls, others) => {
    const hunks = new Map();
    for (const call of calls) if (!call.shared && call.changed && !others.has(call.key)) hunks.set(call.hunk, [...(hunks.get(call.hunk) ?? []), call]);
    return hunks;
  };
  const gone = unmatched(before, newRoutes);
  const fresh = unmatched(after, oldRoutes);
  const guarding = after.filter((call) => call.guards.length && call.shared);
  // Kinds of guards in the calls that the patch adds or edits, for guards that move from the router to its routes.
  const editedKinds = new Set();
  if (before.some((call) => call.shared && call.guards.length))
    for (const call of after) if (call.changed) for (const kind of mentionedKinds(call.side, call.parts, newSides)) editedKinds.add(kind);
  const found = new Map();
  for (const call of before) for (const { kind, at } of call.guards) {
    if (found.has(kind) || call.side.lineAt(at).kind !== "remove") continue;
    if (call.shared) {
      // router.route("/users").all(requireAuth) belongs to that route.
      if (call.chained && !after.some((next) => next.receiver === call.receiver && next.path === call.path)) continue;
      if (editedKinds.has(kind) || routerRemoved(file, call.receiver) || guarding.some((next) => hasGuard(next, kind) &&
          next.receiver === call.receiver && (!next.path || next.path === call.path)) || addedElsewhere(file, kind)) continue;
      found.set(kind, { kind, shared: true, line: newLineAt(file, call.side.lineAt(at)) });
      continue;
    }
    let same = newRoutes.get(call.key);
    if (!same && gone.get(call.hunk)?.length === 1 && fresh.get(call.hunk)?.length === 1 &&
        fresh.get(call.hunk)[0].receiver === call.receiver) same = fresh.get(call.hunk);
    if (!same || same.some((next) => mentionedKinds(next.side, next.parts, newSides).has(kind)) ||
        guarding.some((next) => hasGuard(next, kind) && covers(next, call))) continue;
    found.set(kind, { kind, shared: false, line: same[0].side.lineAt(same[0].start).new });
  }
  return [...found.values()];
}
