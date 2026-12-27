import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((line) => `+${line}`).join("\n")}`;
const changed = (path, lines) => {
  const count = (skip) => lines.filter((line) => line[0] !== skip).length;
  return `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -10,${count("+")} +10,${count("-")} @@\n${lines.join("\n")}`;
};
const mobile = (patch, options) => analyzeDiff(patch, options).findings.filter(({ rule }) => rule === "mobile-config");

const manifest = "app/src/main/AndroidManifest.xml";
const plist = "ios/App/Info.plist";

test("Android manifest settings are reported with their own severity and advice", () => {
  const findings = mobile(changed(manifest, [
    "     <application",
    '         android:label="@string/app_name"',
    '-        android:debuggable="false"',
    '+        android:debuggable="true"',
    "+        android:usesCleartextTraffic = 'true'",
    '         android:theme="@style/App">',
  ]));
  assert.deepEqual(findings.map(({ severity, line }) => [severity, line]), [["high", 12], ["medium", 13]]);
  assert.match(findings[0].action, /debug build type/);
  assert.match(findings[1].action, /HTTPS/);
});

test("a manifest is quiet for safe, removed, existing, commented and debug-only settings", () => {
  for (const patch of [
    added(manifest, ['<application android:debuggable="false" android:usesCleartextTraffic="false">']),
    added(manifest, ['<application android:debuggable="${debuggable}" android:usesCleartextTraffic="@bool/cleartext">']),
    changed(manifest, ['-  android:debuggable="true"', '   android:usesCleartextTraffic="true"', '+  android:label="App"']),
    added(manifest, ['<!-- android:debuggable="true" -->', "<!--", 'android:usesCleartextTraffic="true"', "-->"]),
    added("app/src/debug/AndroidManifest.xml", ['<application android:usesCleartextTraffic="true" />']),
    added("app/src/freeDebug/AndroidManifest.xml", ['<application android:debuggable="true" />']),
    added("app/src/androidTest/AndroidManifest.xml", ['<application android:debuggable="true" />']),
    added("docs/AndroidManifest.xml", ['<application android:debuggable="true" />']),
    added("app/src/main/res/layout/main.xml", ['<view android:debuggable="true" />']),
  ]) assert.deepEqual(mobile(patch), [], patch);
  const [finding] = mobile(added(manifest, ["<!-- one", 'two --> <application android:debuggable="true">']));
  assert.equal(finding.line, 2);
});

test("Gradle settings are reported outside debug blocks", () => {
  for (const [path, ...lines] of [
    ["app/build.gradle", "buildTypes {", "  release {", "    debuggable true", "  }", "}"],
    ["app/build.gradle.kts", 'getByName("release") {', "  isDebuggable = true", "}"],
    ["app/build.gradle", "debug {", "  minifyEnabled false", "}", "release {", "  debuggable = true", "}"],
    ["app/build.gradle", "release { setDebuggable(true) }"],
    ["app/build.gradle.kts", "release {", '  signingConfig = signingConfigs.getByName("debug")', "  isDebuggable = true", "}"],
    ["app/build.gradle", "buildTypes.release.debuggable = true"],
    ["app/build.gradle", 'url "https://example.com/{debug"; debuggable true'],
    ["app/build.gradle", 'manifestPlaceholders = [usesCleartextTraffic: "true"]'],
    ["app/build.gradle.kts", 'manifestPlaceholders["usesCleartextTraffic"] = "true"'],
    ["app/build.gradle.kts", 'manifestPlaceholders += mapOf("usesCleartextTraffic" to "true")'],
  ]) {
    const [finding, ...rest] = mobile(added(path, lines));
    assert.ok(finding, lines.join("\n"));
    assert.equal(rest.length, 0, lines.join("\n"));
    assert.match(lines[finding.line - 1], /true/);
  }
});

test("Gradle debug build types and other values stay quiet", () => {
  for (const [path, ...lines] of [
    ["app/build.gradle", "buildTypes {", "  debug {", "    debuggable true", "  }", "}"],
    ["app/build.gradle", "debug { debuggable true }"],
    ["app/build.gradle.kts", 'getByName("debug") {', "  if (ci) {", "    println()", "  }", "  isDebuggable = true", "}"],
    ["app/build.gradle.kts", 'create("stagingDebug") {', '  manifestPlaceholders["usesCleartextTraffic"] = "true"', "}"],
    ["app/build.gradle", "buildTypes.debug.debuggable = true"],
    ["app/build.gradle", "release {", "  debuggable false", "}"],
    ["app/build.gradle", "if (variant.debuggable == true) return"],
    ["app/build.gradle", "// debuggable true", "/* debuggable true */", "/*", " debuggable true", "*/"],
    ["app/Build.kt", "isDebuggable = true"],
  ]) assert.deepEqual(mobile(added(path, lines)), [], lines.join("\n"));
  assert.deepEqual(mobile(changed("app/build.gradle", ["         debug {", "             minifyEnabled false", "+            debuggable true", "         }"])), []);
});

test("NSAllowsArbitraryLoads is reported when the key or its value is new", () => {
  for (const [patch, line] of [
    [added(plist, ["<key>NSAppTransportSecurity</key>", "<dict>", "  <key>NSAllowsArbitraryLoads</key>", "  <true/>", "</dict>"]), 4],
    [added("ios/App-Info.plist", ["<key>NSAllowsArbitraryLoads</key><true />"]), 1],
    [changed(plist, [" <key>NSAllowsArbitraryLoads</key>", "-<false/>", "+<true/>"]), 11],
    [changed(plist, ["-<key>NSAllowsLocalNetworking</key>", "+<key>NSAllowsArbitraryLoads</key>", " <true/>"]), 10],
  ]) {
    const [finding, ...rest] = mobile(patch);
    assert.equal(rest.length, 0);
    assert.equal(finding?.line, line, patch);
    assert.equal(finding.severity, "medium");
    assert.match(finding.action, /NSExceptionDomains/);
  }
});

test("other property list values stay quiet", () => {
  for (const patch of [
    added(plist, ["<key>NSAllowsArbitraryLoads</key>", "<false/>", "<key>UIRequiresFullScreen</key>", "<true/>"]),
    added(plist, ["<key>NSAllowsArbitraryLoadsInWebContent</key>", "<true/>"]),
    added(plist, ["<!-- <key>NSAllowsArbitraryLoads</key>", "<true/> -->"]),
    changed(plist, [" <key>NSAllowsArbitraryLoads</key>", " <true/>", "+<key>UIFileSharingEnabled</key>", "+<false/>"]),
    changed(plist, [" <key>NSAllowsArbitraryLoads</key>", "-<true/>", "+<false/>"]),
    added("ios/App/Info-Debug.plist", ["<key>NSAllowsArbitraryLoads</key>", "<true/>"]),
    added("ios/App/Settings.plist", ["<key>NSAllowsArbitraryLoads</key>", "<true/>"]),
  ]) assert.deepEqual(mobile(patch), [], patch);
});

test("the severity can be changed, and each setting is reported once per file", () => {
  const patch = added(manifest, ['<application android:debuggable="true">', '<application android:debuggable="true">']);
  assert.equal(mobile(patch).length, 1);
  assert.equal(mobile(patch, { rules: { "mobile-config": "low" } })[0].severity, "low");
  assert.deepEqual(mobile(patch, { rules: { "mobile-config": "off" } }), []);
});

test("long lines are read in linear time", () => {
  const started = performance.now();
  for (const text of ['\\"'.repeat(30_000), "{".repeat(60_000), "debuggable ".repeat(5_500), "debug.debuggable true;".repeat(2_900), "/*".repeat(30_000), "debuggable" + " ".repeat(60_000)])
    mobile(added("app/build.gradle", [text]));
  for (const text of ["<!--".repeat(15_000), "<".repeat(60_000), "<key>" + " ".repeat(60_000), "<true".repeat(12_000)])
    mobile(added(plist, [text]));
  mobile(added(manifest, ["android:debuggable" + " ".repeat(60_000)]));
  assert.ok(performance.now() - started < 2_000);
});
