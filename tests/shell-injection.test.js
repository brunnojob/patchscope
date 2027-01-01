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
  analyzeDiff(diff, options).findings.filter(({ rule }) => rule === "shell-injection");
const found = (line, path = "src/run.py", options) => findings(added(path, ["", line]), options).length;

test("Python shell commands built from values are flagged", () => {
  for (const line of [
    'subprocess.run(f"ls {path}", shell=True)',
    "out = subprocess.check_output(f'tar xf {opts[\"file\"]}', shell=True, text=True)",
    'subprocess.run(shell=True, args=f"ls {path}")',
    'subprocess.Popen("ping " + host, stdout=PIPE, shell = True)',
    'subprocess.call("ping %s" % host, shell=True)',
    'subprocess.call("cp %s %s" % (src, dst), shell=True)',
    'subprocess.check_call("ping {}".format(host), shell=True)',
    'subprocess.run("cd /tmp && " f"rm {name}", shell=True)',
    'subprocess.run(f"""ls {path}""", shell=True)',
    'subprocess.getoutput(f"id {user}")',
    'os.system("rm -rf " + path)',
    'os.system(f"convert {src!r} out.png")',
    'os.popen("cat " + name).read()',
    'os.system(f"cp {shlex.quote(src)} {dst}")',
    'os.system(f"{TOOL_PATH} --version")',
    'os.system(f"ls {quote(path)}")',
  ]) assert.equal(found(line), 1, line);
});

test("JavaScript and TypeScript shell commands built from values are flagged", () => {
  for (const extension of ["js", "mjs", "cjs", "ts", "mts", "cts", "jsx", "tsx"])
    for (const line of [
      "child_process.exec(`ls ${dir}`, cb);",
      "execSync(`git checkout ${branch}`);",
      "cp.exec( `printf ${label}`, cb)",
      'const out = execSync(`rm -rf ${target}`, { encoding: "utf8" });',
      'require("node:child_process").execSync(`cp ${src} ${dst}`);',
      'exec("tar xf " + file);',
    ]) {
      const reported = findings(added(`src/run.${extension}`, ["", line]));
      assert.equal(reported.length, 1, `${extension}: ${line}`);
      assert.equal(reported[0].line, 2);
      assert.equal(reported[0].severity, "medium");
    }
});

test("JavaScript commands without inserted values, and other exec methods, are not flagged", () => {
  for (const line of [
    "child_process.exec(`ls -la`);",
    'execSync("git status");',
    "exec(command);",
    "execFile(`ls`, [dir], { shell: true });",
    "spawn(`ls ${dir}`, { shell: true });",
    "const match = pattern.exec(`^${prefix}$`);",
    "const { exec } = require(\"child_process\");",
    "// execSync(`rm -rf ${target}`);",
    "/* child_process.exec(`ls ${dir}`) */",
    'const note = "avoid execSync(`rm ${path}`)";',
    "execSync(`printf \\${label}`);",
    "helper.cp.exec(`ls ${dir}`);",
  ])
    assert.equal(found(line, "src/run.js"), 0, line);
  for (const path of ["tests/run.js", "src/run.test.ts", "docs/run.js", "fixtures/run.js"])
    assert.equal(found("execSync(`ls ${dir}`)", path), 0, path);
});

test("Go shell commands built from values are flagged", () => {
  for (const line of [
    'cmd := exec.Command("sh", "-c", "ls "+dir)',
    'exec.Command("/bin/bash", "-lc", fmt.Sprintf("tar xf %s", name)).Run()',
    'exec.CommandContext(ctx, "bash", "-c", "ping " + host)',
    "exec.Command(\"sh\", \"-c\", `ls `+dir)",
    'exec.Command("cmd", "/C", "dir "+path)',
  ]) assert.equal(found(line, "cmd/run.go"), 1, line);
});

test("fixed commands, argument lists and quoted values are not flagged", () => {
  for (const line of [
    'subprocess.run("ls -la | wc -l", shell=True)',
    'subprocess.run(["ls", path])',
    'subprocess.run(["git", "log", f"--author={name}"], check=True)',
    'subprocess.run(f"ls {path}", shell=False)',
    'subprocess.run("ls " + "-la", shell=True)',
    'subprocess.run("echo hi", shell=True, cwd=root + "/src", env={**env, "A": f"{x}"})',
    'subprocess.run(f"ls {shlex.quote(path)}", shell=True)',
    'subprocess.run(f"ls {shlex.quote(str(path))}", shell=True)',
    'os.system("kill " + str(int(pid)))',
    'os.system(f"sleep {seconds:d}")',
    'os.system(f"echo {{}}")',
    'os.system("clear")',
    "os.system(build_command(a + b))",
    'myos.system("rm " + path)',
    '# os.system("rm " + path)',
    'hint = "avoid os.system(cmd + path)"',
    'print("os.system(f\'rm {path}\')")',
  ]) assert.equal(found(line), 0, line);
  for (const line of [
    'exec.Command("sh", "-c", "ls | wc -l")',
    'exec.Command("ls", "-c", "a"+dir)',
    'exec.Command("git", "-c", "user.name="+name, "commit")',
    'exec.Command("sh", "-c", `echo "$1"`, "sh", "a"+dir)',
    'exec.Command("sh", "-c", "kill "+strconv.Itoa(pid))',
    'exec.Command("sh", "script.sh", "a"+dir)',
    '// exec.Command("sh", "-c", "ls "+dir)',
  ]) assert.equal(found(line, "cmd/run.go"), 0, line);
});

test("only added source lines count, once per file", () => {
  const line = 'os.system("rm " + path)';
  for (const path of ["tests/test_run.py", "docs/example.py", "fixtures/run.py", "README.md", "src/run.rb"])
    assert.equal(found(line, path), 0, path);
  const [finding, ...rest] = findings(added("src/run.py", ["", line, line]));
  assert.equal(finding.line, 2);
  assert.equal(finding.severity, "medium");
  assert.equal(rest.length, 0);
  assert.equal(findings(`diff --git a/src/run.py b/src/run.py
--- a/src/run.py
+++ b/src/run.py
@@ -1,2 +1,2 @@
 ${line}
-${line}
+run()`).length, 0);
});

test("the rule can be configured and suppressed inline", () => {
  const line = 'os.system("rm " + path)';
  assert.equal(found(line, "src/run.py", { rules: { "shell-injection": "off" } }), 0);
  assert.equal(findings(added("src/run.py", [line]), { rules: { "shell-injection": "high" } })[0].severity, "high");
  assert.equal(found(`${line}  # patchscope-ignore shell-injection -- Path comes from the build`, "src/run.py",
    { inlineSuppressions: ["shell-injection"] }), 0);
});

test("long lines are read in linear time", () => {
  const start = performance.now();
  for (const text of ["os.system(", "(", 'f"{', "a + ", "shlex.quote(", 'exec.Command("sh", "-c", ', "'''"])
    for (const path of ["src/run.py", "src/run.go"])
      found(`os.system(${text.repeat(2000)}`, path);
  assert.ok(performance.now() - start < 3000);
});
