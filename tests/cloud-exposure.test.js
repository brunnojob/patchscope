import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeDiff, toMarkdown } from "../src/engine.js";
import { toSarif } from "../src/sarif.js";

const added = (path, text) => {
  const lines = text.trim().split("\n");
  return `diff --git a/${path} b/${path}
new file mode 100644
--- /dev/null
+++ b/${path}
@@ -0,0 +1,${lines.length} @@
${lines.map((line) => `+${line}`).join("\n")}`;
};
const changed = (path, hunk, start = 10) => {
  const lines = hunk.replace(/^\n|\n$/g, "").split("\n");
  const count = (mark) => lines.filter((line) => line[0] !== mark).length;
  return `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -${start},${count("+")} +${start},${count("-")} @@
${lines.join("\n")}`;
};
const found = (diff, options) => analyzeDiff(diff, options).findings
  .filter(({ rule }) => rule === "cloud-exposure")
  .map(({ severity, line, reason }) => [severity, line, reason]);
const brief = (diff) => found(diff).map(([severity, line]) => [severity, line]);

const ingress = (from, to, cidr = 'cidr_blocks = ["0.0.0.0/0"]', protocol = "tcp", block = "ingress") => `
resource "aws_security_group" "web" {
  ${block} {
    description = "team access"
    from_port   = ${from}
    to_port     = ${to}
    protocol    = "${protocol}"
    ${cidr}
  }
}`;

test("Terraform ingress from anywhere is reported for administration and database ports", () => {
  for (const port of [22, 3389, 5432, 3306, 27017, 6379]) {
    const [[severity, line, reason], ...rest] = found(added("infra/main.tf", ingress(port, port)));
    assert.deepEqual([severity, line, rest.length], ["high", 7, 0]);
    assert.ok(reason.includes(`(${port})`), reason);
  }
  assert.deepEqual(brief(added("main.tf", ingress(20, 25))), [["high", 7]]);
  assert.deepEqual(brief(added("main.tf", ingress(22, 22, 'ipv6_cidr_blocks = ["::/0"]'))), [["high", 7]]);
  assert.deepEqual(brief(added("main.tf", ingress(22, 22, 'cidr_blocks = [\n      "10.0.0.0/8",\n      "0.0.0.0/0",\n    ]'))), [["high", 9]]);
  assert.deepEqual(brief(added("main.tf", ingress(0, 0, undefined, "-1"))), [["critical", 7]]);
  assert.deepEqual(brief(added("main.tf", ingress(0, 65535))), [["critical", 7]]);
});

test("standalone and dynamic Terraform rules are read", () => {
  assert.deepEqual(brief(added("main.tf", `
resource "aws_vpc_security_group_ingress_rule" "ssh" {
  cidr_ipv4   = "0.0.0.0/0"
  from_port   = 22
  to_port     = 22
  ip_protocol = "tcp"
}`)), [["high", 2]]);
  const rule = (type) => added("main.tf", `
resource "aws_security_group_rule" "db" {
  type        = "${type}"
  from_port   = 5432
  to_port     = 5432
  protocol    = "tcp"
  cidr_blocks = ["0.0.0.0/0"]
}`);
  assert.deepEqual(brief(rule("ingress")), [["high", 6]]);
  assert.deepEqual(brief(rule("egress")), []);
  const dynamic = (direction) => added("main.tf", `
resource "aws_security_group" "db" {
  dynamic "${direction}" {
    for_each = var.rules
    content {
      from_port   = 22
      to_port     = 22
      protocol    = "tcp"
      cidr_blocks = ["0.0.0.0/0"]
    }
  }
}`);
  assert.deepEqual(brief(dynamic("ingress")), [["high", 8]]);
  assert.deepEqual(brief(dynamic("egress")), []);
});

test("closed, outbound, public web and unrelated Terraform rules are accepted", () => {
  for (const text of [
    ingress(443, 443),
    ingress(22, 22, 'cidr_blocks = ["10.0.0.0/8"]'),
    ingress(22, 22, "cidr_blocks = var.office_networks"),
    ingress(22, 22, '# cidr_blocks = ["0.0.0.0/0"]'),
    ingress(22, 22, 'cidr_blocks = ["10.0.0.0/8"] # not 0.0.0.0/0'),
    ingress(22, 22, 'cidr_blocks = ["10.0.0.0/8"]\n    description = "was 0.0.0.0/0"'),
    ingress(0, 0, undefined, "-1", "egress"),
    ingress(22, 22, undefined, "tcp", "egress"),
    ingress(0, 65535, undefined, "icmp"),
    ingress(22, 22, undefined, "1"),
    ingress(22, 22, undefined, "58"),
    'resource "aws_route" "out" {\n  destination_cidr_block = "0.0.0.0/0"\n}',
  ]) assert.deepEqual(brief(added("main.tf", text)), [], text);
  // Values of two separate rules are not combined.
  assert.deepEqual(brief(added("main.tf", `
resource "aws_security_group" "web" {
  ingress {
    from_port   = 443
    to_port     = 443
    cidr_blocks = ["0.0.0.0/0"]
  }
  ingress {
    from_port   = 22
    to_port     = 22
    cidr_blocks = ["10.0.0.0/8"]
  }
}`)), []);
});

test("a changed Terraform hunk uses its context and reports the added line", () => {
  assert.deepEqual(brief(changed("infra/sg.tf", `
     from_port   = 22
     to_port     = 22
     protocol    = "tcp"
-    cidr_blocks = ["10.0.0.0/8"]
+    cidr_blocks = ["0.0.0.0/0"]
   }
 }
`)), [["high", 13]]);
  assert.deepEqual(brief(changed("infra/sg.tf", `
   ingress {
-    from_port   = 443
-    to_port     = 443
+    from_port   = 22
+    to_port     = 22
     protocol    = "tcp"
     cidr_blocks = ["0.0.0.0/0"]
   }
`)), [["high", 11]]);
  // The open rule was there before, or is being closed.
  assert.deepEqual(brief(changed("infra/sg.tf", `
   ingress {
+    description = "SSH"
     from_port   = 22
     to_port     = 22
     cidr_blocks = ["0.0.0.0/0"]
   }
`)), []);
  assert.deepEqual(brief(changed("infra/sg.tf", `
     from_port   = 22
     to_port     = 22
-    cidr_blocks = ["0.0.0.0/0"]
+    cidr_blocks = ["10.0.0.0/8"]
   }
`)), []);
});

test("separate hunks are not read as one block", () => {
  assert.deepEqual(brief(`diff --git a/sg.tf b/sg.tf
--- a/sg.tf
+++ b/sg.tf
@@ -10,2 +10,2 @@
     from_port   = 22
-    to_port     = 23
+    to_port     = 22
@@ -40,1 +40,2 @@
     protocol    = "tcp"
+    cidr_blocks = ["0.0.0.0/0"]`), []);
});

const policy = (statement) => JSON.stringify({ Version: "2012-10-17", Statement: [statement] }, null, 2);

test("IAM JSON wildcards are reported with a severity for their reach", () => {
  const file = "iam/policy.json";
  assert.deepEqual(brief(added(file, policy({ Effect: "Allow", Action: "*", Resource: "*" }))), [["critical", 6]]);
  assert.deepEqual(brief(added(file, policy({ Effect: "Allow", Action: ["*"], Resource: ["arn:aws:s3:::logs"] }))), [["high", 7]]);
  assert.deepEqual(brief(added(file, policy({ Effect: "Allow", Action: ["s3:GetObject"], Resource: "*" }))), [["high", 9]]);
  assert.deepEqual(brief(added(file, '{"Statement":{"Effect":"Allow","Action":"*","Resource":"*"}}')), [["critical", 1]]);
  assert.deepEqual(brief(changed(file, `
     {
       "Effect": "Allow",
-      "Action": "s3:GetObject",
+      "Action": "*",
       "Resource": "arn:aws:s3:::logs/*"
     }
`)), [["high", 12]]);
});

test("scoped, denied, resource-based and listing IAM statements are accepted", () => {
  for (const statement of [
    { Effect: "Deny", Action: "*", Resource: "*" },
    { Effect: "Allow", Action: "s3:*", Resource: "arn:aws:s3:::logs/*" },
    { Effect: "Allow", Action: ["ec2:DescribeInstances", "s3:ListAllMyBuckets"], Resource: "*" },
    { Effect: "Allow", Principal: { AWS: "arn:aws:iam::111122223333:root" }, Action: "kms:*", Resource: "*" },
    { Effect: "Allow", Action: "s3:GetObject", NotResource: "arn:aws:s3:::x", Condition: { StringLike: { "aws:x": "*" } } },
  ]) assert.deepEqual(brief(added("iam/policy.json", policy(statement))), [], JSON.stringify(statement));
  assert.deepEqual(brief(added("package.json", '{\n  "engines": { "node": "*" },\n  "Action": "*"\n}')), []);
  // The effect of one statement does not apply to the next one.
  assert.deepEqual(brief(added("iam/policy.json", JSON.stringify({ Statement: [
    { Effect: "Allow", Action: "s3:GetObject", Resource: "arn:aws:s3:::x/*" },
    { Effect: "Deny", Action: "*", Resource: "*" },
  ] }, null, 2))), []);
});

test("Terraform policy documents, jsonencode and heredocs are read", () => {
  assert.deepEqual(brief(added("iam.tf", `
data "aws_iam_policy_document" "admin" {
  statement {
    actions   = ["*"]
    resources = ["*"]
  }
}`)), [["critical", 3]]);
  assert.deepEqual(brief(added("iam.tf", `
data "aws_iam_policy_document" "key" {
  statement {
    principals {
      type        = "AWS"
      identifiers = ["*"]
    }
    actions   = ["kms:Decrypt"]
    resources = ["*"]
  }
  statement {
    effect    = "Deny"
    actions   = ["*"]
    resources = ["*"]
  }
}`)), []);
  assert.deepEqual(brief(added("iam.tf", `
resource "aws_iam_policy" "ci" {
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["s3:PutObject"]
      Resource = "*"
    }]
  })
}`)), [["high", 7]]);
  assert.deepEqual(brief(added("iam.tf", `
resource "aws_iam_policy" "ci" {
  policy = <<EOF
{
  "Statement": [
    { "Effect": "Allow", "Action": "*", "Resource": "*" }
  ]
}
EOF
}`)), [["critical", 5]]);
});

const bucket = (acl) => `
resource "aws_s3_bucket_acl" "assets" {
  bucket = aws_s3_bucket.assets.id
  acl    = ${acl}
}`;

test("public Terraform ACLs are reported with a severity for their access", () => {
  assert.deepEqual(found(added("s3.tf", bucket('"public-read"'))),
    [["high", 3, "The visible ACL requests public read access."]]);
  assert.deepEqual(found(added("s3.tf", bucket('"public-read-write"'))),
    [["critical", 3, "The visible ACL requests public read and write access."]]);
  assert.deepEqual(brief(changed("s3.tf", `
   bucket = aws_s3_bucket.assets.id
-  acl    = "private"
+  acl    = "public-read"
 }
`)), [["high", 11]]);
});

test("Terraform storage without encryption is reported", () => {
  for (const [type, key] of [
    ["aws_ebs_volume", "encrypted"], ["aws_db_instance", "storage_encrypted"],
    ["aws_elasticache_replication_group", "at_rest_encryption_enabled"],
  ]) assert.deepEqual(brief(added("storage.tf", `resource "${type}" "main" {\n  ${key} = false\n}`)), [["high", 2]], key);
  assert.deepEqual(brief(added("ec2.tf", `
resource "aws_instance" "web" {
  root_block_device {
    encrypted = true
  }
  ebs_block_device {
    encrypted = false
  }
}`)), [["high", 6]]);
});

test("private, encrypted, computed and unchanged Terraform storage is accepted", () => {
  for (const text of [
    bucket('"private"'),
    bucket('"private" # was "public-read"'),
    bucket("var.acl"),
    bucket('var.website ? "public-read" : "private"'),
    bucket('"private"\n  # acl = "public-read"'),
    'variable "acl" {\n  description = "for example public-read"\n}',
    'resource "aws_ebs_volume" "main" {\n  encrypted = true\n}',
    'resource "aws_ebs_volume" "main" {\n  encrypted = var.dev ? false : true\n}',
    'resource "aws_ebs_volume" "main" {\n  # encrypted = false\n}',
  ]) assert.deepEqual(brief(added("main.tf", text)), [], text);
  // The open ACL was there before, or is being closed.
  assert.deepEqual(brief(changed("s3.tf", `
+  bucket = "assets"
   acl    = "public-read"
`)), []);
  assert.deepEqual(brief(changed("s3.tf", `
-  acl    = "public-read"
+  acl    = "private"
`)), []);
  // Only Terraform uses these arguments.
  assert.deepEqual(brief(added("settings.json", '{\n  "acl": "public-read",\n  "encrypted": false\n}')), []);
  assert.deepEqual(brief(added("tests/fixtures/s3.tf", bucket('"public-read"'))), []);
});

test("CloudFormation YAML and JSON are read", () => {
  assert.deepEqual(brief(added("cloudformation/stack.yaml", `
Resources:
  Group:
    Type: AWS::EC2::SecurityGroup
    Properties:
      SecurityGroupIngress:
        - IpProtocol: tcp
          FromPort: 443
          ToPort: 443
          CidrIp: 0.0.0.0/0
        - IpProtocol: tcp
          FromPort: 22
          ToPort: 22
          CidrIp: 0.0.0.0/0 # temporary
      SecurityGroupEgress:
        - IpProtocol: "-1"
          CidrIp: 0.0.0.0/0
  Role:
    Type: AWS::IAM::Role
    Properties:
      Policies:
        - PolicyName: all
          PolicyDocument:
            Statement:
              - Effect: Allow
                Action:
                  - "*"
                Resource: '*'
              - Effect: Deny
                Action: "*"
                Resource: "*"`)).sort(), [["critical", 26], ["high", 13]]);
  const standalone = (type) => added("stack.template", `
Rule:
  Type: AWS::EC2::SecurityGroup${type}
  Properties:
    IpProtocol: tcp
    FromPort: '3306'
    ToPort: '3306'
    CidrIpv6: ::/0`);
  assert.deepEqual(brief(standalone("Ingress")), [["high", 7]]);
  assert.deepEqual(brief(standalone("Egress")), []);
  assert.deepEqual(brief(added("stack.template", JSON.stringify({ Properties: { SecurityGroupIngress: [
    { IpProtocol: "tcp", FromPort: 6379, ToPort: 6379, CidrIp: "0.0.0.0/0" },
  ] } }, null, 2))), [["high", 8]]);
  assert.deepEqual(brief(added("serverless.yml", `
Statement:
- Effect: Allow
  Action:
  - s3:GetObject
  Resource:
  - "*"`)), [["high", 6]]);
});

test("tests, docs, fixtures and other file types are skipped", () => {
  const text = ingress(22, 22);
  for (const path of ["docs/example.tf", "tests/open.tf", "test/fixtures/open.tf", "README.md", "src/main.js"])
    assert.deepEqual(brief(added(path, text)), [], path);
});

test("findings reach Markdown, SARIF and policy overrides", () => {
  const diff = added("main.tf", ingress(22, 22));
  const report = analyzeDiff(diff);
  assert.match(toMarkdown(report), /open to the internet/);
  assert.ok(toSarif(report).runs[0].results.some(({ ruleId }) => ruleId === "cloud-exposure"));
  assert.deepEqual(found(diff, { rules: { "cloud-exposure": "off" } }), []);
  assert.equal(found(diff, { rules: { "cloud-exposure": "low" } })[0][0], "low");
});

test("long and deeply nested lines are read in linear time", () => {
  for (const [path, line] of [
    ["main.tf", `"${'\\"'.repeat(30_000)}`],
    ["main.tf", `x = "${"\\".repeat(60_001)}`],
    ["policy.json", '{"a":['.repeat(10_000)],
    ["policy.json", '"*",'.repeat(15_000)],
    ["stack.yaml", "- ".repeat(30_000)],
    ["stack.yaml", `Action: ${"a:".repeat(30_000)}`],
    ["stack.yaml", `Action: ${" #".repeat(30_000)}`],
  ]) {
    const start = performance.now();
    analyzeDiff(added(path, `${line}\n"*"\nCidrIp: "*"`));
    assert.ok(performance.now() - start < 2_000, `${path}: ${line.slice(0, 20)}`);
  }
});

test("Terraform storage checks distinguish settings from comments, text and metadata", () => {
  for (const source of [
    'resource "aws_ebs_volume" "data" {\n  encrypted = !false\n}',
    'resource "aws_s3_bucket" "assets" {\n  /*\n  acl = "public-read"\n  */\n}',
    'locals {\n  example = <<-NOTE\n  acl = "public-read-write"\n  NOTE\n}',
    'locals {\n  encrypted = false\n}',
    'resource "aws_db_instance" "db" {\n  tags = {\n    encrypted = "false"\n  }\n}',
  ]) assert.deepEqual(brief(added("main.tf", source)), [], source);
  assert.deepEqual(brief(added("main.tf", 'resource "aws_ebs_volume" "data" {\n  encrypted = false /* intentionally plain */\n}')), [["high", 2]]);
});
