// Find regular expressions with nested quantifiers that can match one text in
// many ways, such as (a+)+ or (\w+\s?)*. When the rest of the pattern fails, the
// engine tries every way. Patterns are parsed here and never compiled or run.
const maxPattern = 1000;
const maxPositions = 100;
const maxSteps = 20_000;
// A longer count is shortened, or read as unlimited when it is a range.
const maxCopies = 8;
// ^(.*a){5}$ already needs about half a second for 100 characters.
const minRepeats = 5;

const last = 0x10ffff;
const invert = (set) => {
  const result = [];
  let next = 0;
  for (const [from, to] of [...set].sort((a, b) => a[0] - b[0])) {
    if (from > next) result.push([next, from - 1]);
    next = Math.max(next, to + 1);
  }
  if (next <= last) result.push([next, last]);
  return result;
};
const digit = [[48, 57]];
const word = [[48, 57], [65, 90], [95, 95], [97, 122]];
const space = [[9, 13], [32, 32], [160, 160], [5760, 5760], [8192, 8202], [8232, 8233], [8239, 8239], [8287, 8287], [12288, 12288], [65279, 65279]];
const lineBreak = [[10, 10], [13, 13], [8232, 8233]];
const classes = { d: digit, w: word, s: space, D: invert(digit), W: invert(word), S: invert(space) };
const controls = { n: 10, r: 13, t: 9, v: 11, f: 12, 0: 0 };
const overlap = (a, b) => a.some(([from, to]) => b.some(([start, end]) => from <= end && start <= to));

// Read a pattern into sets of characters, sequences, choices and repeats.
// Throws on syntax it does not know; the caller then reports nothing.
function parsePattern(source, flags, python) {
  let at = 0;
  const repeats = [];
  const properties = [];
  const fail = () => { throw new SyntaxError("Unsupported pattern."); };

  function escape(inClass) {
    const char = source[at++] ?? fail();
    if (Object.hasOwn(classes, char)) return classes[char];
    if (/[pP]/.test(char)) {
      const name = /^\{[^{}]*\}/.exec(source.slice(at))?.[0] ?? fail();
      at += name.length;
      // An unknown set of characters: it only overlaps with itself.
      let index = properties.indexOf(char + name);
      if (index < 0) index = properties.push(char + name) - 1;
      return [[last + 1 + index, last + 1 + index]];
    }
    if (inClass && char === "b") return [[8, 8]];
    // Assertions and backreferences.
    if (/[bBk1-9]/.test(char) || (python && /[AZ]/.test(char))) return null;
    const code = /^(?:x([\da-f]{2})|u([\da-f]{4})|u\{([\da-f]{1,6})\})/i.exec(source.slice(at - 1, at + 9));
    if (code) at += code[0].length - 1;
    const value = code ? parseInt(code[1] ?? code[2] ?? code[3], 16)
      : Object.hasOwn(controls, char) ? controls[char] : char.codePointAt(0);
    return [[value, value]];
  }

  function characterClass() {
    const negated = source[at] === "^";
    if (negated) at++;
    const set = [];
    while (source[at] !== "]") {
      if (at >= source.length || (flags.includes("v") && /[[&-]/.test(source[at]))) fail();
      const item = () => source[at] === "\\" ? (at++, escape(true) ?? fail()) : [[source.codePointAt(at), source.codePointAt(at++)]];
      const from = item();
      if (source[at] === "-" && source[at + 1] !== "]" && from.length === 1 && from[0][0] === from[0][1]) {
        at++;
        const to = item();
        if (to.length === 1 && to[0][0] === to[0][1]) set.push([from[0][0], to[0][0]]);
        else set.push(...from, [45, 45], ...to);
      } else set.push(...from);
    }
    at++;
    return negated ? invert(set.filter(([from]) => from <= last)) : set;
  }

  function atom() {
    const char = source[at++];
    if (char === "(") {
      const group = /^\?(?:(<?[=!])|[a-z]*(?:-[a-z]+)?:|P?<[^<>=!]*>)/.exec(source.slice(at, at + 100));
      if (!python && group?.[0].startsWith("?P<")) fail();
      if (group) at += group[0].length;
      else if (source[at] === "?") fail();
      const body = choice();
      if (source[at++] !== ")") fail();
      return group?.[1] ? { type: "assertion" } : body;
    }
    if (char === "[") return { type: "set", set: characterClass() };
    if (char === ".") return { type: "set", set: flags.includes("s") ? [[0, last]] : invert(lineBreak) };
    if (char === "^" || char === "$") return { type: "assertion" };
    if (/[*+?]/.test(char)) fail();
    const set = char === "\\" ? escape(false) : [[char.codePointAt(0), char.codePointAt(0)]];
    return set ? { type: "set", set } : { type: "assertion" };
  }

  function sequence() {
    const items = [];
    while (at < source.length && !/[|)]/.test(source[at])) {
      let item = atom();
      const quantifier = /^(?:([*+?])|\{(\d+)(?:(,)(\d*))?\})\??/.exec(source.slice(at, at + 40));
      if (quantifier) {
        at += quantifier[0].length;
        const [, sign, low, comma, high] = quantifier;
        const min = sign ? Number(sign === "+") : Number(low);
        const max = sign ? (sign === "?" ? 1 : Infinity) : !comma ? min : high ? Number(high) : Infinity;
        item = { type: "repeat", body: item, min, max };
        repeats.push(item);
      }
      items.push(item);
    }
    return { type: "sequence", items };
  }

  function choice() {
    const items = [sequence()];
    while (source[at] === "|") {
      at++;
      items.push(sequence());
    }
    return items.length === 1 ? items[0] : { type: "choice", items };
  }

  choice();
  if (at < source.length) fail();
  return repeats;
}

const varies = (node) => node.type === "repeat" ? node.min !== node.max || varies(node.body)
  : Boolean(node.items?.some(varies));

// Number each character set of (body)* and record which one can follow which.
// The repeat is ambiguous when two different paths read the same text and meet
// again: each further round then doubles the number of paths.
function isAmbiguous(body, budget) {
  const sets = [];
  const follow = [];
  let ambiguous = false;
  const spend = () => { if (--budget.steps < 0) throw new RangeError("Pattern is too complex."); };
  const link = (from, to) => {
    for (const a of from) for (const b of to) {
      spend();
      if (follow[a].has(b)) ambiguous = true;
      follow[a].add(b);
    }
  };
  const join = (left, right) => {
    link(left.last, right.first);
    return {
      first: left.empty ? [...left.first, ...right.first] : left.first,
      last: right.empty ? [...left.last, ...right.last] : right.last,
      empty: left.empty && right.empty,
    };
  };
  const nothing = { first: [], last: [], empty: true };

  function build(node) {
    spend();
    if (node.type === "assertion") throw new RangeError("Assertions limit the paths.");
    if (node.type === "set") {
      if (sets.length === maxPositions) throw new RangeError("Pattern is too complex.");
      follow.push(new Set());
      const position = [sets.push(node.set) - 1];
      return { first: position, last: position, empty: false };
    }
    if (node.type === "sequence") return node.items.map(build).reduce(join, nothing);
    if (node.type === "choice") {
      const parts = node.items.map(build);
      return {
        first: parts.flatMap(({ first }) => first),
        last: parts.flatMap((part) => part.last),
        empty: parts.some(({ empty }) => empty),
      };
    }
    const min = Math.min(node.min, maxCopies);
    const loops = node.max - node.min > maxCopies;
    let result = nothing;
    // Optional copies are nested, as in a(a(a)?)?, so that each count has one path.
    for (let copy = loops ? Math.max(min, 1) : min + node.max - node.min; copy > 0; copy--) {
      const part = build(node.body);
      if (loops && result === nothing) link(part.last, part.first);
      result = join(part, result);
      if (copy > min) result = { ...result, empty: true };
    }
    return result;
  }

  const whole = build(body);
  link(whole.last, whole.first);
  if (ambiguous) return true;

  const seen = new Set();
  const pairs = [];
  const visit = (a, b) => {
    spend();
    const key = Math.min(a, b) * maxPositions + Math.max(a, b);
    if (seen.has(key) || !overlap(sets[a], sets[b])) return;
    seen.add(key);
    pairs.push([a, b]);
  };
  for (const next of follow) for (const a of next) for (const b of next) if (a < b) visit(a, b);
  for (let pair; (pair = pairs.pop());) {
    for (const a of follow[pair[0]]) for (const b of follow[pair[1]]) {
      if (a === b) return true;
      visit(a, b);
    }
  }
  return false;
}

function isSlowPattern(source, flags = "", python = false) {
  if (source.length > maxPattern || !/\)[*+{]/.test(source)) return false;
  let repeats;
  try {
    repeats = parsePattern(source, flags, python);
  } catch {
    return false;
  }
  const budget = { steps: maxSteps };
  return repeats.some(({ body, max }) => {
    if (max < minRepeats || !varies(body)) return false;
    try {
      return isAmbiguous(body, budget);
    } catch {
      return false;
    }
  });
}

// Comments, strings, regular expressions and the code between them. The limits
// keep a line with many unclosed brackets fast.
const tokens = /\/\/[^]*|\/\*[^]*?(?:\*\/|$)|(["'`])(?:\\.|(?!\1)[^\\])*(?:\1|\\?$)|\/((?:\\.|\[(?:\\.|[^\]\\]){0,1000}\]|[^\\/[]){1,1000})\/([a-z]*)|[\w$]+|=>|\S/g;
// A slash starts a regular expression where a value is expected, and divides after one.
const beforeRegex = /^(?:[(,=:[!&|?{;+\-*%~^]|=>|return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield|default)$/;
const escapes = { n: "\n", r: "\r", t: "\t", v: "\v", f: "\f", b: "\b", 0: "\0" };

// The value of a complete string without inserted values.
function stringValue(token, raw) {
  if (token.length < 2 || token.at(-1) !== token[0] || (token[0] === "`" && /\$\{/.test(token))) return null;
  const body = token.slice(1, -1);
  return raw ? body : body.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|(.))/gi, (_, hex, unicode, char) =>
    char === undefined ? String.fromCharCode(parseInt(hex ?? unicode, 16)) : escapes[char] ?? char);
}

// Read the regex literals and RegExp("...") calls of one line of JavaScript or TypeScript.
export function addsSlowRegex(text) {
  if (!/\)[*+{]/.test(text)) return false;
  const line = new RegExp(tokens);
  const read = [];
  for (let match; (match = line.exec(text));) {
    const [token, , pattern, flags] = match;
    if (token.startsWith("//") || token.startsWith("/*")) continue;
    if (pattern !== undefined && read.length && !beforeRegex.test(read.at(-1))) {
      // A division: read the code after the slash again.
      line.lastIndex = match.index + 1;
      read.push("/");
      continue;
    }
    if (pattern !== undefined && isSlowPattern(pattern, flags)) return true;
    read.push(token);
  }
  for (let index = 0; index < read.length; index++) {
    if (read[index] !== "RegExp" || read[index + 1] !== "(" || read[index - 1] === ".") continue;
    const raw = read.slice(index + 2, index + 5).join("") === "String.raw";
    const start = index + (raw ? 5 : 2);
    const source = /^["'`]/.test(read[start] ?? "") ? stringValue(read[start], raw) : null;
    const flags = read[start + 1] === "," && /^(["'`])[a-z]*\1$/.test(read[start + 2] ?? "") ? read[start + 2].slice(1, -1) : "";
    if (source !== null && isSlowPattern(source, flags)) return true;
  }
  return false;
}

const pythonTokens = /#.*|([a-z]{0,2})("""|'''|["'])((?:\\.|(?!\2)[^\\])*?)(?:\2|\\?$)|[\w]+|\S/gi;
const pythonRegexMethods = new Set(["compile", "match", "search", "fullmatch", "findall", "finditer", "sub", "subn", "split"]);

function pythonStringValue(token) {
  const match = /^([a-z]{0,2})("""|'''|["'])([\s\S]*?)(\2)?$/i.exec(token);
  if (!match || !match[4]) return null;
  const [, prefix, , body] = match;
  if (/f/i.test(prefix) && /[{}]/.test(body)) return null;
  if (/r/i.test(prefix)) return body;
  return body.replace(/\\(?:x([\da-f]{2})|u([\da-f]{4})|(.))/gi, (escape, hex, unicode, char) =>
    char === undefined ? String.fromCharCode(parseInt(hex ?? unicode, 16)) : escapes[char] ?? (/^[\\\x22\x27]$/.test(char) ? char : escape));
}

// Read re.<method>("...") and regex.<method>("...") calls on one line of Python.
export function addsSlowPythonRegex(text) {
  if (!/\)[*+{]/.test(text) || !/\b(?:re|regex)\s*\./.test(text)) return false;
  const read = [];
  for (const match of text.matchAll(pythonTokens)) {
    const token = match[0];
    if (token[0] === "#") continue;
    read.push(token);
  }
  for (let index = 0; index < read.length; index++) {
    if ((read[index] !== "re" && read[index] !== "regex") || read[index - 1] === "." ||
        read[index + 1] !== "." || !pythonRegexMethods.has(read[index + 2]) || read[index + 3] !== "(")
      continue;
    let start = index + 4;
    if (read[start] === "pattern" && read[start + 1] === "=") start += 2;
    const source = pythonStringValue(read[start] ?? "");
    if (source === null) continue;
    let depth = 1;
    let dotall = false;
    const limit = Math.min(read.length, start + 64);
    for (let cursor = start + 1; cursor < limit && depth > 0; cursor++) {
      if (read[cursor] === "(" || read[cursor] === "[" || read[cursor] === "{") depth++;
      else if (read[cursor] === ")" || read[cursor] === "]" || read[cursor] === "}") depth--;
      else if (depth === 1 && (read[cursor] === "DOTALL" || read[cursor] === "S") &&
          read[cursor - 1] === "." && (read[cursor - 2] === "re" || read[cursor - 2] === "regex"))
        dotall = true;
    }
    if (isSlowPattern(source, dotall ? "s" : "", true)) return true;
  }
  return false;
}
