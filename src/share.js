import { ruleIds } from "./config.js";

// Browsers accept longer addresses, but chat and mail clients cut or refuse them.
export const shareLimit = 8_000;
export const reportLimit = 2_000_000;
const prefix = "#review=";

const text = (value) => typeof value === "string";
const flag = (value) => typeof value === "boolean";
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const integer = Number.isSafeInteger;
const oneOf = (...values) => (value) => values.includes(value);
const nullable = (check) => (value) => value === null || check(value);
const list = (check) => (value) => Array.isArray(value) && value.every(check);
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const shape = (checks) => (value) => plain(value) &&
  Object.keys(value).length === Object.keys(checks).length &&
  Object.entries(checks).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]));

const rule = oneOf(...ruleIds);
const severity = oneOf("critical", "high", "medium", "low");
const level = oneOf("critical", "high", "medium", "low", "clear");
const finding = {
  id: text, rule, severity, path: text, line: nullable(count), title: text, reason: text, action: text,
};
const reportShape = shape({
  version: oneOf(2),
  summary: shape({
    files: count, additions: count, deletions: count, findings: count, suppressed: count, criticalFiles: count,
    level, counts: shape({ critical: count, high: count, medium: count, low: count }),
  }),
  findings: list(shape(finding)),
  suppressed: list(shape({ ...finding, justification: text })),
  configuration: shape({
    disabledRules: list(rule),
    severityOverrides: (value) => plain(value) && Object.entries(value).every(([id, setting]) => rule(id) && severity(setting)),
  }),
  files: list(shape({
    path: text, previousPath: nullable(text), status: text, binary: flag, additions: count, deletions: count,
    hunks: count, module: text, critical: flag, branchPoints: shape({ added: integer, removed: integer }), level,
  })),
  modules: list(shape({ name: text, files: count, additions: count, deletions: count, criticalFiles: count, level })),
  incomplete: flag,
  warnings: list(text),
  scope: text,
});

async function pipe(bytes, transform, limit = Infinity) {
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = [];
  let size = 0;
  for (let part; !(part = await reader.read()).done;) {
    size += part.value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("The shared review is too large.");
    }
    chunks.push(part.value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** Returns the URL fragment for a report. The report holds findings and file names, not the diff. */
export async function encodeReview(report) {
  const bytes = await pipe(new TextEncoder().encode(JSON.stringify(report)), new CompressionStream("deflate-raw"));
  let binary = "";
  for (let start = 0; start < bytes.length; start += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  return prefix + btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export const isReviewLink = (hash) => hash.startsWith(prefix);

/** Reads a fragment written by encodeReview. A link can come from anyone, so every field is checked. */
export async function decodeReview(hash) {
  if (hash.length > shareLimit) throw new Error("The shared review link is too long.");
  const payload = hash.slice(prefix.length);
  if (!isReviewLink(hash) || !/^[\w-]+$/.test(payload)) throw new Error("The link does not contain a shared review.");
  let report;
  try {
    const binary = atob(payload.replaceAll("-", "+").replaceAll("_", "/"));
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    report = JSON.parse(new TextDecoder("utf-8", { fatal: true })
      .decode(await pipe(bytes, new DecompressionStream("deflate-raw"), reportLimit)));
  } catch {
    throw new Error("The shared review link is incomplete or damaged.");
  }
  if (!reportShape(report)) throw new Error("The shared review was created by an incompatible PatchScope version.");
  return report;
}
