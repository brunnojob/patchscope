import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff } from "../src/engine.js";

const added = (path, lines) => `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
const findings = (diff, options) =>
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "xxe");
const found = (lines, path, options) =>
  findings(added(path, Array.isArray(lines) ? lines : ["", lines]), options).length;

test("unsafe XML parser options in JavaScript and TypeScript are flagged", () => {
  for (const line of [
    "const doc = libxml.parseXml(input, { noent: true });",
    "const parser = new XMLParser({ resolveEntities: true });",
    "const doc = libxml.parseXml(xml, { dtdload: true, noblanks: true });",
    "const parser = createParser({ loadExternalDtd: true });",
  ]) assert.equal(found(line, "src/xml.ts"), 1, line);
  const [finding] = findings(added("src/xml.js", ["", "libxml.parseXml(xml, { resolveEntities: true });"]));
  assert.deepEqual([finding.severity, finding.line], ["medium", 2]);
  assert.match(finding.action, /defusedxml/);
  assert.doesNotMatch(JSON.stringify(finding), /libxml/);
});

test("safe XML parser options, comments and strings in JavaScript are not flagged", () => {
  for (const line of [
    "const doc = libxml.parseXml(input, { noent: false });",
    "const parser = new XMLParser({ resolveEntities: false });",
    "const doc = libxml.parseXml(xml, { dtdload: false });",
    "// const parser = new XMLParser({ resolveEntities: true });",
    'const help = "resolveEntities: true";',
    "const note = `noent: true`;",
  ]) assert.equal(found(line, "src/xml.js"), 0, line);
});

test("unsafe XML parsing in Python is flagged unless defusedxml is used", () => {
  for (const lines of [
    ["parser = etree.XMLParser(resolve_entities=True)"],
    ["parser = etree.XMLParser(", "    huge_tree=False,", "    resolve_entities=True,", ")"],
    ["parser.setFeature(xml.sax.handler.feature_external_ges, True)"],
    ["import xml.etree.ElementTree as ET", "root = ET.fromstring(request.data)"],
    ["root = xml.etree.ElementTree.parse(upload)"],
    ["from xml.etree.ElementTree import fromstring", "root = fromstring(payload)"],
    ["doc = xml.dom.minidom.parseString(payload)"],
    ["xml.sax.parseString(payload, handler)"],
  ]) assert.equal(found(lines, "app/xml_parser.py"), 1, lines.join("\n"));

  for (const lines of [
    ["parser = etree.XMLParser(resolve_entities=False)"],
    ["from defusedxml import ElementTree as ET", "root = ET.fromstring(request.data)"],
    ["import defusedxml.ElementTree as ET", "tree = ET.parse(stream)"],
    ["import xml.etree.ElementTree as ET", 'root = ET.Element("items")'],
    ["# root = xml.etree.ElementTree.fromstring(payload)"],
    ['log("etree.XMLParser(resolve_entities=True)")'],
  ]) assert.equal(found(lines, "app/xml_parser.py"), 0, lines.join("\n"));
});

test("unhardened Java XML parser factories are flagged while hardened ones are not", () => {
  for (const line of [
    "DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();",
    "SAXParserFactory spf = SAXParserFactory.newInstance();",
    "XMLInputFactory xif = XMLInputFactory.newInstance();",
    "XMLInputFactory xif = XMLInputFactory.newFactory();",
    "TransformerFactory tf = TransformerFactory.newInstance();",
    "SchemaFactory sf = SchemaFactory.newInstance(XMLConstants.W3C_XML_SCHEMA_NS_URI);",
    "XMLReader reader = XMLReaderFactory.createXMLReader();",
    'dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", false);',
    'dbf.setFeature("http://xml.org/sax/features/external-general-entities", true);',
    "xif.setProperty(XMLInputFactory.SUPPORT_DTD, true);",
  ]) assert.equal(found(line, "src/XmlLoader.java"), 1, line);

  for (const lines of [
    [
      "DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();",
      'dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);',
    ],
    [
      "XMLInputFactory xif = XMLInputFactory.newInstance();",
      "xif.setProperty(XMLInputFactory.SUPPORT_DTD, false);",
    ],
    [
      "TransformerFactory tf = TransformerFactory.newInstance();",
      'tf.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");',
    ],
    [
      "SAXParserFactory spf = SAXParserFactory.newInstance();",
      "spf.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);",
    ],
    ["// DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();"],
    ['String note = "DocumentBuilderFactory.newInstance()";'],
  ]) assert.equal(found(lines, "src/XmlLoader.java"), 0, lines.join("\n"));

  // A commented-out hardening line does not protect the factory.
  assert.equal(found([
    "DocumentBuilderFactory dbf = DocumentBuilderFactory.newInstance();",
    '// dbf.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);',
  ], "src/XmlLoader.java"), 1);
});

test("only added source lines count, once per file, and the rule can be configured", () => {
  const line = "const parser = new XMLParser({ resolveEntities: true });";
  for (const path of ["tests/xml.test.js", "docs/example.js", "fixtures/xml.js", "README.md", "src/xml.rb"])
    assert.equal(found(line, path), 0, path);
  assert.equal(findings(added("src/xml.js", [line, line])).length, 1);
  assert.equal(findings(`diff --git a/src/xml.js b/src/xml.js
--- a/src/xml.js
+++ b/src/xml.js
@@ -1,2 +1,2 @@
 ${line}
-${line}
+const safe = true;`).length, 0);
  assert.equal(found(line, "src/xml.js", { rules: { xxe: "off" } }), 0);
  assert.equal(findings(added("src/xml.js", [line]), { rules: { xxe: "high" } })[0].severity, "high");
  assert.equal(found(`${line} // patchscope-ignore xxe -- Input is signed`, "src/xml.js",
    { inlineSuppressions: ["xxe"] }), 0);
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const [path, text] of [
    ["src/xml.js", "{ noent: ".repeat(5000)],
    ["app/xml.py", "ET.parse(".repeat(5000)],
    ["src/Xml.java", "DocumentBuilderFactory.newInstance(); ".repeat(1500)],
  ]) found(text, path);
  assert.ok(performance.now() - start < 3000);
});
