const floatingTags = new Set([
  "*", "x", "latest", "next", "canary", "nightly", "dev", "main", "master", "stable", "upgrade",
]);

function floatingTag(spec) {
  const value = spec.trim().toLowerCase();
  return floatingTags.has(value) || /^\d+(?:\.\d+)?\.(?:x|\*)$/.test(value);
}

const npmGitSpec = /^(?:(?:github|gitlab|bitbucket|gist|git(?:\+[a-z]+)?):|[\w.-]+\/[\w.-]+(?:#|$))/i;

function floatingNpmSpec(spec) {
  const value = spec.trim();
  if (npmGitSpec.test(value)) return !/#[0-9a-f]{7,40}$/i.test(value);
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

function dependencyObjectContent(text) {
  const close = text.indexOf("}");
  return {
    content: close === -1 ? text : text.slice(0, close),
    closed: close !== -1,
  };
}

function vcsRequirementIsFloating(url) {
  if (!/^(?:git|hg|svn|bzr)\+/i.test(url)) return null;
  const withoutFragment = url.split("#", 1)[0];
  const revision = withoutFragment.match(/@([^/@]+)$/);
  return !revision || !/^[a-f0-9]{7,40}$/i.test(revision[1]);
}

function requirementIsFloating(text) {
  const line = text.replace(/\s+#.*$/, "").trim();
  if (!line || line.startsWith("#") || line.startsWith(".")) return false;
  const editable = /^(?:-e|--editable(?:=|\s+))\s*(.+)$/i.exec(line);
  if (editable) return vcsRequirementIsFloating(editable[1].trim()) === true;
  if (line.startsWith("-")) return false;
  const bareVcs = vcsRequirementIsFloating(line);
  if (bareVcs !== null) return bareVcs;
  const directArchive = /^(?:https?|file):\/\//i.test(line);
  const hasSha256 = /(?:^|\s)--hash(?:=|\s)sha256:[a-f0-9]{64}(?:\s|$)/i.test(line) ||
    /#sha256=[a-f0-9]{64}(?:&|$)/i.test(line);
  if (directArchive && hasSha256) return false;
  const match = line.match(/^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\[[^\]]+\])?\s*(.*)$/);
  if (!match) return false;
  // Paths such as packages/api or dist/app.whl and bare archive names are local files.
  if (match[1].startsWith("/") || /^[\w.-]+\.(?:whl|zip|tar\.(?:gz|bz2|xz)|tgz)(?:\[[^\]]+\])?(?:\s|;|$)/i.test(line)) return false;
  const spec = match[1].trim().split(/\s+--hash[= ]|\s+\\$/)[0];
  if (spec.startsWith("@")) {
    const directUrl = spec.slice(1).split(/\s*;/, 1)[0].trim();
    const vcsFloating = vcsRequirementIsFloating(directUrl);
    if (vcsFloating !== null) return vcsFloating;
    return !hasSha256;
  }
  return !/^(?:===|==)\s*[^\s;*]+(?:\s*;.*)?$/.test(spec);
}

const valueOptions = {
  npm: new Set([
    "--install-strategy", "--tag", "--registry", "--omit", "--include",
    "--save-prefix", "--prefix", "--cache", "--userconfig", "--globalconfig",
    "--script-shell", "--lockfile-version", "-w", "--workspace", "--cpu", "--os", "--libc",
    "--loglevel", "--fetch-retries", "--fetch-timeout", "--before",
  ]),
  pip: new Set([
    "-r", "--requirement", "-c", "--constraint", "-f", "--find-links", "-i", "--index-url",
    "--extra-index-url", "--trusted-host", "--platform", "--group", "--report", "-t", "--target",
    "--build-constraint", "--python-version", "--implementation", "--abi", "--root", "--src",
    "--upgrade-strategy", "-C", "--config-settings", "--progress-bar", "--root-user-action",
    "--no-binary", "--only-binary", "--python", "--log", "--keyring-provider", "--proxy", "--retries",
    "--timeout", "--exists-action", "--cert", "--client-cert", "--cache-dir", "--use-feature", "--use-deprecated",
  ]),
  go: new Set(["-C"]),
};

function commandPackages(args, kind) {
  const packages = [];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (valueOptions[kind].has(arg)) {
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
      if (npmGitSpec.test(pkg)) return floatingNpmSpec(pkg);
      if (/^[\w.-]+\.(?:tgz|tar|tar\.gz)$/i.test(pkg)) return false;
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
  const tokens = text.match(/[0-9]*(?:>>?|<<?)|&>>?|(?:[^\s;&|<>"'\\]|\\.|"(?:[^"\\]|\\.)*"|'[^']*')+|[;&|]+/g) ?? [];
  let args = [];
  for (let index = 0; index <= tokens.length; index++) {
    const token = tokens[index] ?? ";";
    if (/^(?:\d*(?:>>?|<<?)|&>>?)$/.test(token)) {
      // Redirection destinations are shell syntax, not package arguments.
      if (tokens[index + 1] === "&") index += 2;
      else if (tokens[index + 1] !== undefined) index++;
      continue;
    }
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
  let dependencies = false, pendingDependencyKey = false, pendingDependencyBrace = false;
  let pendingDependencyMember = "", pendingDependencyMemberLine = null;
  let pendingRequirement = "", pendingRequirementLine = null;
  let runIndent = null, runFolded = false;
  let pendingCommand = "", pendingAddedLine = null;
  let foldedCommand = "", foldedAddedLine = null;
  for (const line of file.lines) {
    if (line.kind === "hunk") continue;
    if (line.kind === "remove") continue;
    const added = line.kind === "add", text = line.text;
    if (manifest) {
      if (pendingDependencyKey) {
        if (!text.trim()) continue;
        const colon = /^\s*:\s*(.*)$/.exec(text);
        pendingDependencyKey = false;
        if (colon) {
          const objectStart = /^\s*\{(.*)$/.exec(colon[1]);
          if (objectStart) {
            const object = dependencyObjectContent(objectStart[1]);
            dependencies = !object.closed;
            if (added && packageJsonDependency(object.content)) return { line: line.new, ecosystem: "npm" };
          } else if (!colon[1].trim()) {
            pendingDependencyBrace = true;
          }
        }
        continue;
      }
      if (pendingDependencyBrace) {
        if (!text.trim()) continue;
        const objectStart = /^\s*\{(.*)$/.exec(text);
        pendingDependencyBrace = false;
        if (objectStart) {
          const object = dependencyObjectContent(objectStart[1]);
          dependencies = !object.closed;
          if (added && packageJsonDependency(object.content)) return { line: line.new, ecosystem: "npm" };
        }
        continue;
      }
      const dependencyKey = /^\s*\{?\s*"(?:dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*$/.test(text);
      if (dependencyKey) {
        pendingDependencyKey = true;
        continue;
      }
      const dependencyStart = /^\s*\{?\s*"(?:dependencies|devDependencies|peerDependencies|optionalDependencies)"\s*:\s*(.*)$/.exec(text);
      if (dependencyStart) {
        const objectStart = /^\s*\{(.*)$/.exec(dependencyStart[1]);
        if (objectStart) {
          const object = dependencyObjectContent(objectStart[1]);
          dependencies = !object.closed;
          if (added && packageJsonDependency(object.content)) return { line: line.new, ecosystem: "npm" };
        } else if (!dependencyStart[1].trim()) {
          pendingDependencyBrace = true;
        }
        continue;
      }
      if (dependencies) {
        const combined = pendingDependencyMember ? `${pendingDependencyMember} ${text}` : text;
        const object = dependencyObjectContent(combined);
        const resultLine = pendingDependencyMemberLine ?? (added ? line.new : null);
        if (packageJsonDependency(object.content) && resultLine !== null)
          return { line: resultLine, ecosystem: "npm" };
        if (object.closed) {
          dependencies = false;
          pendingDependencyMember = "";
          pendingDependencyMemberLine = null;
        } else if (/\"[^\"]+\"\s*:\s*$/.test(combined.trim())) {
          pendingDependencyMember = combined;
          pendingDependencyMemberLine = resultLine;
        } else {
          pendingDependencyMember = "";
          pendingDependencyMemberLine = null;
        }
      }
    } else if (requirements) {
      const current = pendingRequirement ? `${pendingRequirement} ${text.trim()}` : text.trim();
      const currentLine = pendingRequirementLine ?? (added ? line.new : null);
      if (/\\\s*$/.test(current)) {
        pendingRequirement = current.replace(/\\\s*$/, "");
        pendingRequirementLine = currentLine;
        continue;
      }
      if (currentLine !== null && requirementIsFloating(current))
        return { line: currentLine, ecosystem: "pip" };
      pendingRequirement = "";
      pendingRequirementLine = null;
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
  if (requirements && pendingRequirement && pendingRequirementLine !== null && requirementIsFloating(pendingRequirement))
    return { line: pendingRequirementLine, ecosystem: "pip" };
  if (runFolded && foldedCommand) {
    const ecosystem = workflowInstallIsFloating(foldedCommand);
    if (ecosystem && foldedAddedLine !== null)
      return { line: foldedAddedLine, ecosystem };
  }
  return null;
}
