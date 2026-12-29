const floatingTags = new Set([
  "*", "x", "latest", "next", "canary", "nightly", "dev", "main", "master", "stable", "upgrade",
]);

function floatingTag(spec) {
  const value = spec.trim().toLowerCase();
  return floatingTags.has(value) || /^\d+(?:\.\d+)?\.(?:x|\*)$/.test(value);
}

function floatingNpmSpec(spec) {
  const value = spec.trim();
  if (value.startsWith("npm:")) {
    const target = value.slice(4);
    const at = target.lastIndexOf("@");
    return at <= 0 || floatingNpmSpec(target.slice(at + 1));
  }
  // Exact registry releases include prerelease and build labels. Local, Git and
  // protocol-based references need different evidence than a registry range.
  if (/^[v=]?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(value) ||
      /[:/\\#]/.test(value)) return false;
  return floatingTag(value) || /^[A-Za-z][\w.-]*$/.test(value) || /^[v=~^<>*\d]/.test(value);
}

function packageJsonDependency(text) {
  const members = text.matchAll(/"((?:@[^/"\s]+\/)?[^"\s]+)"\s*:\s*"([^"]+)"/g);
  for (const [, , spec] of members) {
    if (floatingNpmSpec(spec)) return true;
  }
  return false;
}

function inlinePackageJsonDependency(text) {
  const section = text.match(/^\s*\{?\s*"(?:dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*\{([^}]*)\}/);
  if (!section) return false;
  for (const match of section[1].matchAll(/"((?:@[^/"\s]+\/)?[^"\s]+)"\s*:\s*"([^"]+)"/g)) {
    if (floatingNpmSpec(match[2])) return true;
  }
  return false;
}

function requirementIsFloating(text) {
  const line = text.replace(/\s+#.*$/, "").trim();
  if (!line || line.startsWith("#") || line.startsWith("-") || line.startsWith(".")) return false;
  const match = line.match(/^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\[[^\]]+\])?\s*(.*)$/);
  if (!match) return false;
  const spec = match[1].trim().split(/\s+--hash[= ]|\s+\\$/)[0];
  if (spec.startsWith("@")) return false;
  return !/^(?:===|==)\s*[^\s;*]+(?:\s*;.*)?$/.test(spec);
}

function commandPackages(args, kind) {
  const packages = [];
  const valueOptions = new Set([
    "-r", "--requirement", "-c", "--constraint", "-f", "--find-links",
    "--index-url", "--extra-index-url", "--trusted-host",
    "--install-strategy", "--tag", "--registry", "--omit", "--include",
    "--save-prefix", "--prefix", "--cache", "--userconfig", "--globalconfig",
    "--script-shell", "--lockfile-version", "-t", "--target", "-w", "--workspace",
  ]);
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
      if (!/^(?:@[\w.-]+\/)?[\w.-]+(?:@.*)?$/.test(pkg)) return false;
      const at = pkg.indexOf("@", 1);
      if (at < 0) return true;
      return floatingNpmSpec(pkg.slice(at + 1));
    });
  }
  return packages.some((pkg) => {
    const at = pkg.lastIndexOf("@");
    if (at <= 0) return false;
    const query = pkg.slice(at + 1);
    const exactVersion = /^v?\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/i.test(query);
    const commitHash = /^[0-9a-f]{7,40}$/i.test(query);
    return !exactVersion && !commitHash;
  });
}

function workflowInstallIsFloating(text) {
  const tokens = text.match(/(?:[^\s;&|"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|[;&|]+/g) ?? [];
  let args = [];
  for (const token of [...tokens, ";"]) {
    if (token.startsWith("#") || /^[;&|]+$/.test(token)) {
      if (/^python(?:3(?:\.\d+)?)?$/.test(args[0]) && args[1] === "-m") args = args.slice(2);
      const [tool, action, ...packages] = args;
      if (/^pip(?:3(?:\.\d+)?)?$/.test(tool) && action === "install" && commandPackages(packages, "pip")) return "pip";
      if (tool === "npm" && ["install", "i", "add"].includes(action) && commandPackages(packages, "npm")) return "npm";
      if (tool === "go" && action === "install" && commandPackages(packages, "go")) return "go";
      if (token.startsWith("#")) break;
      args = [];
    } else {
      args.push(token.replace(/^(["'])(.*)\1$/, "$2"));
    }
  }
  return null;
}

export function unpinnedDependency(file) {
  const manifest = /(?:^|\/)package\.json$/i.test(file.path);
  const requirements = /(?:^|\/)requirements[^/]*\.txt$/i.test(file.path);
  const workflow = /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(file.path);
  if (!manifest && !requirements && !workflow) return null;
  let dependencies = false, runIndent = null, runFolded = false;
  let pendingCommand = "", pendingAddedLine = null;
  let foldedCommand = "", foldedAddedLine = null;
  for (const line of file.lines) {
    if (line.kind === "hunk") continue;
    if (line.kind === "remove") continue;
    const added = line.kind === "add", text = line.text;
    if (manifest) {
      if (added && inlinePackageJsonDependency(text)) return { line: line.new, ecosystem: "npm" };
      const dependencyStart = /^\s*"(?:dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*\{(.*)$/.exec(text);
      if (dependencyStart) {
        const close = dependencyStart[1].indexOf("}");
        const content = close === -1 ? dependencyStart[1] : dependencyStart[1].slice(0, close);
        dependencies = close === -1;
        if (added && packageJsonDependency(content)) return { line: line.new, ecosystem: "npm" };
      } else if (dependencies) {
        const close = text.indexOf("}");
        const content = close === -1 ? text : text.slice(0, close);
        if (added && packageJsonDependency(content)) return { line: line.new, ecosystem: "npm" };
        if (close !== -1) dependencies = false;
      }
    } else if (requirements) {
      if (added && requirementIsFloating(text)) return { line: line.new, ecosystem: "pip" };
    } else {
      const indent = text.search(/\S/);
      if (indent < 0) {
        if (runFolded && foldedCommand) {
          const ecosystem = workflowInstallIsFloating(foldedCommand);
          if (ecosystem && foldedAddedLine !== null)
            return { line: foldedAddedLine, ecosystem };
          foldedCommand = "";
          foldedAddedLine = null;
        }
        continue;
      }
      if (runFolded && runIndent !== null && indent > runIndent) {
        foldedCommand = foldedCommand ? `${foldedCommand} ${text.trim()}` : text.trim();
        if (added && foldedAddedLine === null) foldedAddedLine = line.new;
        continue;
      }
      if (runFolded && foldedCommand) {
        const ecosystem = workflowInstallIsFloating(foldedCommand);
        if (ecosystem && foldedAddedLine !== null)
          return { line: foldedAddedLine, ecosystem };
        foldedCommand = "";
        foldedAddedLine = null;
      }
      let command = text;
      if (runIndent === null || indent <= runIndent) {
        runIndent = null;
        runFolded = false;
        const run = /^\s*(-\s+)?run:\s*(.*)$/.exec(text);
        if (!run) {
          pendingCommand = "";
          pendingAddedLine = null;
          continue;
        }
        command = run[2];
        if (/^[|>][+-]?\s*(?:#.*)?$/.test(command)) {
          runIndent = indent + (run[1]?.length ?? 0);
          runFolded = command.startsWith(">");
          pendingCommand = "";
          pendingAddedLine = null;
          continue;
        }
        command = command.replace(/^(["\'])(.*)\1$/, "$2");
      }
      if (pendingCommand) command = `${pendingCommand} ${command}`;
      const addedLine = added ? line.new : null;
      if (/\\\s*$/.test(command)) {
        pendingCommand = command.replace(/\\\s*$/, "");
        pendingAddedLine = addedLine ?? pendingAddedLine;
        continue;
      }
      const ecosystem = workflowInstallIsFloating(command);
      if (ecosystem && (addedLine !== null || pendingAddedLine !== null))
        return { line: addedLine ?? pendingAddedLine, ecosystem };
      pendingCommand = "";
      pendingAddedLine = null;
    }
  }
  if (runFolded && foldedCommand) {
    const ecosystem = workflowInstallIsFloating(foldedCommand);
    if (ecosystem && foldedAddedLine !== null)
      return { line: foldedAddedLine, ecosystem };
  }
  return null;
}
