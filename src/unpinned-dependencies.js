const floatingTags = new Set([
  "*", "x", "latest", "next", "canary", "nightly", "dev", "main", "master", "stable",
]);

const packageMetadata = new Set([
  "name", "version", "description", "private", "license", "author", "homepage", "bugs",
  "repository", "keywords", "main", "module", "types", "typings", "type", "exports",
  "imports", "bin", "files", "scripts", "engines", "packageManager", "workspaces",
  "publishConfig", "funding", "os", "cpu", "sideEffects", "overrides", "resolutions",
  "node", "npm", "pnpm", "yarn", "bun",
]);

function floatingTag(spec) {
  const value = spec.trim().toLowerCase();
  return floatingTags.has(value) || /^\d+(?:\.\d+)?\.(?:x|\*)$/.test(value);
}

function packageJsonDependency(text) {
  const match = text.match(/^\s*"((?:@[^/"\s]+\/)?[^"\s]+)"\s*:\s*"([^"]+)"\s*,?\s*$/);
  if (!match || packageMetadata.has(match[1])) return false;
  return floatingTag(match[2]);
}

function requirementIsFloating(text) {
  const line = text.replace(/\s+#.*$/, "").trim();
  if (!line || line.startsWith("#") || line.startsWith("-") || line.startsWith(".")) return false;
  const match = line.match(/^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\[[^\]]+\])?\s*(.*)$/);
  if (!match) return false;
  return !/^(?:===|==)\s*[^\s;]+(?:\s*;.*)?$/.test(match[1].trim());
}

function commandPackages(command, kind) {
  const args = command.trim().split(/\s+/).filter(Boolean);
  const packages = [];
  const valueOptions = new Set(["-r", "--requirement", "-c", "--constraint", "-f", "--find-links", "--index-url", "--extra-index-url", "--trusted-host"]);
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (valueOptions.has(arg)) {
      index++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (arg === "." || arg.startsWith("./") || arg.startsWith("../")) continue;
    packages.push(arg);
  }
  if (kind === "pip") return packages.some(requirementIsFloating);
  if (kind === "npm") {
    return packages.some((pkg) => {
      const at = pkg.lastIndexOf("@");
      if (pkg.startsWith("@") && at === 0) return true;
      if (at < 0) return true;
      return floatingTag(pkg.slice(at + 1));
    });
  }
  return packages.some((pkg) => {
    const at = pkg.lastIndexOf("@");
    return at > 0 && floatingTag(pkg.slice(at + 1));
  });
}

function workflowInstallIsFloating(text) {
  const pip = text.match(/\bpip(?:3(?:\.\d+)?)?\s+install\s+(.+?)(?:\s+#.*)?$/i);
  if (pip && commandPackages(pip[1], "pip")) return "pip";
  const npm = text.match(/\bnpm\s+(?:install|i|add)\s+(.+?)(?:\s+#.*)?$/i);
  if (npm && commandPackages(npm[1], "npm")) return "npm";
  const go = text.match(/\bgo\s+install\s+(.+?)(?:\s+#.*)?$/i);
  if (go && commandPackages(go[1], "go")) return "go";
  return null;
}

export function unpinnedDependency(file) {
  const path = file.path;
  for (const line of file.lines) {
    if (line.kind !== "add") continue;
    if (/(?:^|\/)package\.json$/i.test(path) && packageJsonDependency(line.text)) {
      return { line: line.new, ecosystem: "npm" };
    }
    if (/(?:^|\/)requirements[^/]*\.txt$/i.test(path) && requirementIsFloating(line.text)) {
      return { line: line.new, ecosystem: "pip" };
    }
    if (/^\.github\/workflows\/.*\.ya?ml$/i.test(path)) {
      const ecosystem = workflowInstallIsFloating(line.text);
      if (ecosystem) return { line: line.new, ecosystem };
    }
  }
  return null;
}
