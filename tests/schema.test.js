import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ruleIds, validateConfig } from "../src/config.js";

const schema = JSON.parse(readFileSync(new URL("../schemas/patchscoperc.schema.json", import.meta.url), "utf8"));

function resolveRef(ref) {
  assert.ok(ref.startsWith("#/$defs/"), `Unsupported $ref: ${ref}`);
  return schema.$defs[ref.slice("#/$defs/".length)];
}

function validateAgainstSchema(value, node, path = "$") {
  if (node.$ref) return validateAgainstSchema(value, resolveRef(node.$ref), path);
  if (node.type === "object") {
    assert.ok(value !== null && typeof value === "object" && !Array.isArray(value), `${path}: expected object`);
    if (node.required) {
      for (const req of node.required) assert.ok(Object.hasOwn(value, req), `${path}: missing ${req}`);
    }
    for (const [k, v] of Object.entries(value)) {
      const prop = node.properties && Object.hasOwn(node.properties, k) ? node.properties[k] : undefined;
      assert.ok(prop || node.additionalProperties !== false, `${path}.${k}: unexpected property`);
      if (prop) validateAgainstSchema(v, prop, `${path}.${k}`);
    }
    return;
  }
  if (node.type === "array") {
    assert.ok(Array.isArray(value), `${path}: expected array`);
    if (node.maxItems !== undefined) assert.ok(value.length <= node.maxItems, `${path}: too many items`);
    for (let i = 0; i < value.length; i++) validateAgainstSchema(value[i], node.items, `${path}[${i}]`);
    return;
  }
  if (node.type === "string") {
    assert.equal(typeof value, "string", `${path}: expected string`);
    if (node.minLength !== undefined) assert.ok(value.length >= node.minLength, `${path}: too short`);
    if (node.maxLength !== undefined) assert.ok(value.length <= node.maxLength, `${path}: too long`);
    if (node.enum) assert.ok(node.enum.includes(value), `${path}: invalid enum "${value}"`);
    if (node.pattern) assert.match(value, new RegExp(node.pattern), `${path}: pattern mismatch`);
    return;
  }
  if (node.type === "integer") {
    assert.ok(Number.isInteger(value), `${path}: expected integer`);
    if (node.minimum !== undefined) assert.ok(value >= node.minimum, path + ": below minimum");
    if (node.maximum !== undefined) assert.ok(value <= node.maximum, path + ": above maximum");
  }
}

test("the policy schema and TypeScript declarations stay aligned with ruleIds", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.deepEqual(Object.keys(schema.properties.rules.properties), [...ruleIds]);
  assert.deepEqual(schema.$defs.ruleId.enum, [...ruleIds]);
  const declarations = readFileSync(new URL("../src/index.d.ts", import.meta.url), "utf8");
  const [, declaredRules] = /export const ruleIds: readonly \[([^\]]+)\]/.exec(declarations);
  assert.deepEqual([...declaredRules.matchAll(/"([^"]+)"/g)].map(([, rule]) => rule), [...ruleIds]);
});

test("patchscoperc schema validates documented README examples and $schema", () => {
  const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const jsonBlocks = [...readme.matchAll(/~~~json\r?\n([\s\S]*?)\r?\n~~~/g)].map((m) => JSON.parse(m[1]));
  assert.ok(jsonBlocks.length >= 2, "Expected at least 2 JSON policy examples in README.md");
  for (const example of jsonBlocks) {
    validateAgainstSchema(example, schema);
    validateConfig(example);
  }
});

test("patchscoperc schema rejects invalid severities, unknown rules, and bad paths", () => {
  const invalidCases = [
    { rules: { credential: "notice" } },
    { rules: { "not-a-real-rule": "high" } },
    { unknownField: true },
    { $schema: "   " },
    { $schema: 123 },
    { criticalRoutes: ["/../api", "/api"] },
    { criticalRoutes: ["//api", "/a\u2028/../b"] },
    { criticalRoutes: ["/edge "] },
    { suppressions: [{ rule: "tls", path: "a.js", line: Number.MAX_SAFE_INTEGER + 1, reason: "ok" }] },
    { criticalPaths: ["/leading-slash.js"] },
    { criticalRoutes: ["no-leading-slash"] },
    { suppressions: [{ rule: "tls", path: "a.js" }] },
    { suppressions: [{ rule: "tls", path: "a.js", line: 0, reason: "ok" }] },
    { suppressions: [{ rule: "tls", path: "a.js", reason: "   " }] },
  ];
  for (const bad of invalidCases) {
    assert.throws(() => validateAgainstSchema(bad, schema));
    assert.throws(() => validateConfig(bad));
  }
});

test("the schema accepts the root route and policies the runtime deduplicates", () => {
  const policy = { criticalPaths: ["src/", "src/"], criticalRoutes: ["/", "/v1", "/v1", "/space inside"] };
  validateAgainstSchema(policy, schema);
  assert.deepEqual(validateConfig(policy).criticalRoutes, ["/", "/v1", "/space inside"]);
});
