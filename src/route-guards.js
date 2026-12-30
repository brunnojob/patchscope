// Find authentication and rate-limit middleware that a patch removes from
// Express, Fastify and similar routes. The old and the new side of each hunk
// are read separately and compared per route, so a guard that is reformatted,
// moved or replaced by another one of its kind stays quiet.

// Limits that keep a hostile patch fast: the text read per argument, and the calls compared per file.
const maxText = 2000;
const maxSteps = 2_000_000;

// Names are split into words first: verifyJWT is "verify jwt".
const words = (name) => name.replace(/([a-z\d])([A-Z])|([A-Z])(?=[A-Z][a-z])/g, "$1$3 $2").replace(/[_$\s]+/g, " ").trim().toLowerCase();
const subject = "auth|authn|authz|authed|authenticated|authentication|authorized|authorization|jwt|token|session|api key";
// noAuthRequired, skipRateLimit and optionalAuth do not guard a route.
const notGuard = /^(?:no|not|skip|without|optional|disable|bypass)\b/;
const guardNames = {
  auth: new RegExp([
    String.raw`\b(?:requires?|ensure|verify|check|enforce|assert|is|must be) (?:(?:valid|access|bearer|firebase|id|user|o ?auth) )?(?:${subject}|logged in|signed in|admin|roles?|permissions?|scopes?)\b`,
    String.raw`\b(?:requires?|ensure) (?:login|user)$`,
    // Longer names such as requireRemoteAgentAuth and adminAuth, but not OAuth.
    String.raw`\b(?:requires?|ensure|verify|check|enforce) (?:\w+ ){0,3}(?:o?auth|authentication|authorization|jwt|access|permissions?)$`,
    String.raw`^(?!o )\w+ auth$`,
    String.raw`\bvalidate (?:(?:access|bearer|id) )?(?:${subject})\b`,
    String.raw`\b(?:auth|jwt|login|session|token|admin|access) (?:middleware|guard|required|check|only)\b`,
    String.raw`^(?:authenticate|authenticated|authorize|authorized|restrict to|express ?jwt|protect(?:ed)?(?: routes?)?$)\b`,
    String.raw`^has (?:any )?(?:roles?|permissions?|scopes?)\b`,
  ].join("|")),
  limit: /\b(?:rate ?limit(?:er|ing|s)?|\w*limiter|slow down|throttler?|throttling)\b/,
};
const guardPackage = /["'`][^"'`]*(?:rate-limit|slow-down)[^"'`]*["'`]/;
const mayBeGuard = /auth|jwt|token|session|access|api_?key|logged|signed|login|user|admin|role|permission|scope|protect|restrict|limit|slow|throttl/i;

function kindOf(name) {
  if (name === "auth") return "auth";
  if (name.length > 60 || !mayBeGuard.test(name)) return null;
  const text = words(name);
  return notGuard.test(text) ? null : Object.keys(guardNames).find((kind) => guardNames[kind].test(text)) ?? null;
}

// Comments become spaces. Strings and regular expressions keep their length but lose their content.
const literals = /\/\/[^\n]*|\/\*[^]*?(?:\*\/|$)|(["'])(?:\\.|(?!\1)[^\\\n])*\1?|`(?:\\[^]|[^`\\])*`?|(?<=[(,=:[]\s{0,20})\/(?:\\.|\[(?:\\.|[^\]\\\n]){0,200}\]|[^\\/[\n]){1,500}\/[a-z]*/g;
const mask = (code) => code.replace(literals, (token) =>
  /^\/[/*]/.test(token) ? token.replace(/[^\n]/g, " ") : token.replace(/[^\n"'`]/g, "_"));

// The parts between the commas of every bracket, and where it closes, by the index of the opening bracket.
function readLists(code) {
  const lists = new Map();
  const open = [];
  const close = (end) => {
    const list = open.pop();
    if (list) lists.set(list.start, { end, parts: list.commas.map((comma, index) => [(list.commas[index - 1] ?? list.start) + 1, comma]) });
  };
  for (const { 0: char, index } of code.matchAll(/[()[\]{},]/g)) {
    if ("([{".includes(char)) open.push({ start: index, commas: [] });
    else if (char === ",") open.at(-1)?.commas.push(index);
    else {
      open.at(-1)?.commas.push(index);
      close(index);
    }
  }
  while (open.length) {
    open.at(-1).commas.push(code.length);
    close(code.length);
  }
  return lists;
}

const chainKind = (chain) => chain.split(".").map(kindOf).find(Boolean) ?? null;

const hookNames = /^(?:onRequest|preParsing|preValidation|preHandler|beforeHandler|config|middlewares?)$/;
const functionStart = /^\s*(?:async\b\s*)?(?:function\b|\([^()]{0,500}\)\s*(?::[^=]{0,200})?=>|[\w$]+\s*=>)/;

// The guards that one middleware argument names: requireAuth, rateLimit({...}), wrap(requireAuth),
// passport.authenticate("jwt"), [requireAuth, limiter] or { preHandler: requireAuth }.
function argumentGuards(side, [from, to], depth = 0) {
  const { code, raw, lists } = side;
  if (depth > 4 || functionStart.test(code.slice(from, Math.min(to, from + 1000)))) return [];
  const start = from + /^\s*(?:\.\.\.\s*)?(?:await\s+)?/.exec(code.slice(from, to))[0].length;
  const inside = (bracket) => (lists.get(bracket)?.parts ?? []).flatMap((part) => argumentGuards(side, part, depth + 1));
  if (code[start] === "[") return inside(start);
  if (code[start] === "{") return lists.get(start).parts.flatMap(([open, end]) => {
    const key = /^(\s*)([\w$]+)\s*:\s*(false\b)?/.exec(code.slice(open, end));
    if (!key || key[3]) return [];
    if (key[2] === "rateLimit") return [{ kind: "limit", name: "rateLimit", at: open + key[1].length }];
    return hookNames.test(key[2]) ? argumentGuards(side, [open + key[0].length, end], depth + 1) : [];
  });
  if (code[start] === "(") return inside(start);
  // A condition: isProd ? requireAuth : pass, or isProd && requireAuth.
  const condition = /^!?[\w$]+(?:\s*\.\s*[\w$]+)*\s*(?:\?(?![.?])|&&)/.exec(code.slice(start, to));
  if (condition) return argumentGuards(side, [start + condition[0].length, to], depth + 1);
  const callee = /^[\w$]+(?:\s*\??\.\s*[\w$]+)*\s*(\()?/.exec(code.slice(start, to));
  if (!callee) return [];
  const names = callee[0].replace(/[\s?(]/g, "").split(".");
  if (/^(?:require|import)$/.test(names[0])) return guardPackage.test(raw.slice(start, to)) ? [{ kind: "limit", name: "rateLimit", at: start }] : [];
  // "auth" is a guard as auth, auth("admin"), auth.required or fastify.auth([...]), but not in auth.login.
  const named = names.some((part, index) => kindOf(part) &&
    (part !== "auth" || (index ? /^(?:app|server|fastify)$/.test(names[0]) : names.length === 1 || names[1] === "required")));
  const name = names.join(".");
  if (named) return [{ kind: chainKind(name), name, at: start, bare: callee[0] === "auth" }];
  // Inside another call, "auth" is usually a value, as in toNodeHandler(auth).
  return callee[1] ? inside(start + callee[0].length - 1).filter((guard) => guard.name !== "auth") : [];
}

// The guards in the last argument of a route, next to its handler: requireAuth(list) or [requireAuth, list].
function handlerGuards(side, [from, to]) {
  const { code, lists } = side;
  const start = from + /^\s*/.exec(code.slice(from, to))[0].length;
  if (code[start] === "[") return lists.get(start).parts.slice(0, -1).flatMap((part) => argumentGuards(side, part));
  const wrapper = /^[\w$]+(?:\.[\w$]+)*\s*\((?=\s*(?:async\b|\(|[\w$]+(?:\.[\w$]+)*\s*[,)=]))/.exec(code.slice(start, to));
  return wrapper ? argumentGuards(side, [from, to]) : [];
}

// A string, a pattern, a list, or a name such as ADMIN_PREFIX or basePath.
const usePath = /^["/[]|^(?:[\w$]+\.)*(?:[A-Z][A-Z\d_]+|[\w$]*(?:[Pp]ath|[Pp]refix|[Uu]rl))$/;
const routeCall = /\.\s*(get|post|put|patch|delete|head|options|all|use|route|register|addHook)\s*(?:<[^()]{0,200}>\s*)?\(/g;

function readCalls(side) {
  const { code, raw, lists } = side;
  const calls = [];
  // Calls by their closing bracket, for chains such as router.route("/users").get(list).
  const ends = new Map();
  const text = (part) => (part ? raw.slice(part[0], Math.min(part[1], part[0] + 500)).trim().replace(/\s+/g, " ").replace(/['`]/g, '"') : "");
  for (const match of code.matchAll(routeCall)) {
    const method = match[1];
    const { parts, end } = lists.get(match.index + match[0].length - 1);
    const args = [...parts];
    // Drop the empty part after a trailing comma, unless the hunk ends inside the call.
    if (args.length > 1 && end < code.length && !code.slice(...args.at(-1)).trim()) args.pop();
    const lead = code.slice(Math.max(0, match.index - 100), match.index).trimEnd();
    const chain = lead.endsWith(")") ? ends.get(match.index - 1 - /\s*$/.exec(code.slice(Math.max(0, match.index - 100), match.index))[0].length) : null;
    const receiver = chain?.receiver ?? /(?<![\w$.])[\w$]+(?:\s*\.\s*[\w$]+)*$/.exec(lead)?.[0].replace(/\s/g, "") ?? "";
    const call = { side, method, receiver, start: match.index, end, path: "", handler: null, chained: false };
    ends.set(end, { receiver, path: method === "route" ? text(args[0]) : chain?.path });

    if (method === "route") {
      const options = text(args[0]);
      if (!options.startsWith("{")) continue;
      const option = (name) => new RegExp(String.raw`[{,\s](?:${name})\s*:\s*([^,}]+)`).exec(options)?.[1].trim() ?? "";
      Object.assign(call, { path: option("url|path"), method: `route ${option("method")}`, args });
    } else if (method === "register" || method === "addHook") {
      Object.assign(call, { shared: true, args: args.slice(method === "addHook" ? 1 : 0).slice(0, 1) });
    } else {
      if (method === "use" && !receiver) continue;
      const first = argumentGuards(side, args[0]);
      const pathless = method === "use" ? !usePath.test(text(args[0])) || first.length : chain?.path !== undefined;
      // Not a route: a map or cache lookup by token, for example.
      if (!pathless && first.length) continue;
      if (method !== "use" && pathless) Object.assign(call, { path: chain.path, chained: true });
      else if (!pathless) call.path = text(args[0]);
      call.args = pathless ? args : args.slice(1);
      const last = call.args.at(-1);
      const guards = last ? argumentGuards(side, last) : [];
      // When use() or all() ends with a guard, it guards what follows. app.use("/auth", auth) mounts a router.
      call.shared = /^(?:use|all)$/.test(method) && guards.length > 0 && !(method === "use" && call.path && guards.some(({ bare }) => bare));
      // The last argument of a route is its handler.
      if (!call.shared && last && !/^\s*\{/.test(code.slice(...last))) call.handler = call.args.pop();
    }
    call.guards = [...call.args.flatMap((part) => argumentGuards(side, part)), ...(call.handler && method !== "use" ? handlerGuards(side, call.handler) : [])]
      .filter(({ kind }) => method !== "register" || kind === "limit");
    call.target = text(call.handler);
    call.key = `${receiver} ${call.method} ${call.path}${method === "use" ? ` ${call.target}` : ""}`;
    call.base = call.path && (/^"([/*][^"]*)"$/.exec(call.path)?.[1].replace(/\/?\*.*$/, "") ?? null);
    calls.push(call);
  }
  return calls;
}

// One side of a hunk as text, with the diff line of every character.
function readSide(lines, omitted, kind) {
  const kept = lines.filter((line) => line.kind !== omitted);
  const starts = [];
  const changes = [0];
  let length = 0;
  for (const line of kept) {
    starts.push(length);
    changes.push(changes.at(-1) + (line.kind === kind ? 1 : 0));
    length += line.text.length + 1;
  }
  const raw = kept.map(({ text }) => text).join("\n");
  const code = mask(raw);
  const position = (index) => {
    let low = 0;
    for (let high = kept.length; high - low > 1;) {
      const middle = (low + high) >> 1;
      if (starts[middle] <= index) low = middle;
      else high = middle;
    }
    return low;
  };
  return {
    raw, code, lists: readLists(code),
    lineAt: (index) => kept[position(index)],
    touches: ({ start, end }) => changes[position(end) + 1] > changes[position(start)],
  };
}

function readFile(file) {
  const hunks = [];
  for (const line of file.lines) {
    if (line.kind === "hunk") hunks.push([]);
    else hunks.at(-1)?.push(line);
  }
  const read = (omitted, kind) => hunks.flatMap((lines, hunk) => {
    const side = readSide(lines, omitted, kind);
    return readCalls(side).map((call) => Object.assign(call, { hunk, changed: side.touches(call) }));
  });
  return { before: read("add", "remove"), after: read("remove", "add") };
}

// Names in a call that count as a kept guard: its middleware, and calls inside a handler that is not the old one.
function keptNames(call, old) {
  if (!call.names) {
    const read = ([from, to]) => call.side.code.slice(from, Math.min(to, from + maxText));
    call.names = new Set(call.guards.map(({ name }) => name));
    for (const part of call.args) if (!/^\s*\{/.test(read(part)))
      for (const [name] of read(part).matchAll(/[\w$]+(?:\.[\w$]+)*/g)) if (chainKind(name)) call.names.add(name);
    call.inner = [];
    if (call.handler) for (const [name] of read(call.handler).matchAll(/(?<![\w$.])[\w$]+(?:\.[\w$]+)*(?=\s*\()|(?<=[(,[]\s{0,20})[\w$]+(?:\.[\w$]+)*(?=\s*[,)\]])/g))
      if (chainKind(name)) call.inner.push(name);
  }
  if (!call.inner.length) return [...call.names];
  // A guard that wrapped the old handler is one of its guards, not a part of the handler.
  const before = new Set(old.handler ? old.side.code.slice(old.handler[0], Math.min(old.handler[1], old.handler[0] + maxText)).match(/[\w$]+(?:\.[\w$]+)*/g) : []);
  for (const { name } of old.guards) before.delete(name);
  return [...call.names, ...call.inner.filter((name) => !before.has(name))];
}

// The same guard, or another one of its kind that the old call did not have.
const keeps = (call, guard, old) => keptNames(call, old).some((name) =>
  name === guard.name || (chainKind(name) === guard.kind && !old.guards.some((other) => other.name === name)));

const wholeApp = /^(?:app|server|fastify)$/;

// Whether the guards of a shared call, such as router.use(requireAuth), apply to everything that another call did.
function covers(shared, old) {
  if (shared.method === "use" && shared.target && shared.target === old.receiver) return true;
  if (shared.receiver !== old.receiver && !wholeApp.test(shared.receiver)) return false;
  if (!shared.path || shared.path === old.path) return true;
  // The path is a variable or a pattern: an edited one gets the benefit of the doubt.
  return shared.base === null ? shared.changed : `${old.base ?? ""}/`.startsWith(`${shared.base}/`);
}

// A new line number for a removed line: the line that follows it, or the last one before it.
function newLineAt(file, removed) {
  const index = file.lines.indexOf(removed);
  const inHunk = (lines) => {
    const end = lines.findIndex(({ kind }) => kind === "hunk");
    return lines.slice(0, end < 0 ? lines.length : end).find(({ kind }) => kind !== "remove")?.new;
  };
  return inHunk(file.lines.slice(index + 1)) ?? inHunk(file.lines.slice(0, index).reverse()) ?? null;
}

const isRouteFile = (file) => /\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file.path) && file.status !== "deleted" && !file.binary;
const hasGuardLine = (file, kind) => file.lines.some((line) => line.kind === kind && mayBeGuard.test(line.text));

// Guards for a whole app that the patch adds, because app.use(requireAuth) may move to another file.
export function addedAppGuards(files) {
  return files.filter((file) => isRouteFile(file) && hasGuardLine(file, "add")).flatMap((file) =>
    readFile(file).after.filter((call) => call.shared && call.changed && !call.path)
      .flatMap(({ receiver, guards }) => guards.map(({ kind }) => ({ file: file.path, receiver, kind }))));
}

// The first removed guard of each kind, with the line to review.
export function removedGuards(file, appGuards = () => []) {
  if (!isRouteFile(file) || !hasGuardLine(file, "remove")) return [];
  const { before, after } = readFile(file);
  const oldKeys = new Set(before.map(({ key }) => key));
  // Find the new form of a route: on the same line, with the same key, or with the same handler on its receiver or path.
  const forms = ({ hunk, receiver, path, target }) => (target ? [`${hunk} on ${receiver} ${target}`, `${hunk} at ${path} ${target}`] : []);
  const routes = new Map();
  const put = (id, call) => routes.has(id) || routes.set(id, call);
  for (const call of after) if (!call.shared) {
    const { kind, old } = call.side.lineAt(call.start);
    if (kind === "context") put(`line ${old} ${call.key}`, call);
    if (!call.changed) continue;
    put(`${call.hunk} ${call.key}`, call);
    put(`file ${call.key}`, call);
    if (!oldKeys.has(call.key)) for (const id of forms(call)) put(id, call);
  }
  const newForm = (call) => [`line ${call.side.lineAt(call.start).old} ${call.key}`, `${call.hunk} ${call.key}`, `file ${call.key}`, ...forms(call)]
    .map((id) => routes.get(id)).find(Boolean);

  const guarding = after.filter((call) => call.shared || call.method === "use");
  const place = ({ receiver, path }) => `${receiver} ${path}`;
  const newPlaces = new Set(after.map(place));
  const newTargets = new Set(after.map(({ receiver, target }) => target && `${receiver} ${target}`));
  // The handlers that the old side had at each path, to tell a removed section from a renamed one.
  const oldTargets = new Map();
  for (const call of before) if (!call.shared) oldTargets.set(place(call), [...(oldTargets.get(place(call)) ?? []).slice(-20), `${call.receiver} ${call.target}`]);
  const sectionRemoved = (call) => {
    const targets = oldTargets.get(place(call)) ?? [];
    return call.path && !newPlaces.has(place(call)) && (call.chained || targets.length > 0) && !targets.some((target) => newTargets.has(target));
  };
  let steps = 0;
  const routers = new Map();
  for (const { kind, text } of file.lines) {
    const name = kind !== "hunk" && /\b(?:const|let|var)\s+([\w$]+)\s*[=:]/.exec(text)?.[1];
    if (name) routers.set(name, (routers.get(name) ?? true) && kind === "remove");
  }
  // router.use(requireAuth) may move to every route of the router that the patch shows.
  const movedToRoutes = (guard, old) => {
    if ((steps += after.length) > maxSteps) return false;
    const own = after.filter((call) => !call.shared && call.receiver === old.receiver && (!old.path || call.path === old.path));
    return own.some(({ changed }) => changed) && own.every((call) => keeps(call, guard, { ...old, guards: [] }));
  };

  const found = new Map();
  for (const call of before) for (const guard of call.guards) {
    const { kind, at } = guard;
    const line = call.side.lineAt(at);
    if (found.has(kind) || line.kind !== "remove") continue;
    const route = call.shared ? null : newForm(call);
    if (call.shared) {
      // The router, or the routes that the guard belonged to, are removed too, or the path of the guard changed.
      if (routers.get(call.receiver) || sectionRemoved(call) || (call.path && !newPlaces.has(place(call)) && (steps += guarding.length) < maxSteps &&
          guarding.some((next) => next.changed && next.path && next.receiver === call.receiver && keeps(next, guard, call)))) continue;
    } else if (!route || keeps(route, guard, call)) continue;
    // A guard that was there before only covers a route if it is the same one.
    if ((steps += guarding.length) < maxSteps && guarding.some((next) => covers(next, call) && (next.changed ? keeps(next, guard, call) : next.guards.some(({ name }) => name === guard.name)))) continue;
    if (call.shared && (movedToRoutes(guard, call) || appGuards().some((other) => other.file !== file.path && other.kind === kind && wholeApp.test(other.receiver)))) continue;
    found.set(kind, { kind, shared: call.shared, line: route ? route.side.lineAt(route.start).new : newLineAt(file, line) });
  }
  return [...found.values()];
}
