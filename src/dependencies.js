const pairs = [
  [/^package\.json$/i, ["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]],
  [/^(?:pyproject\.toml|requirements[^/]*\.txt)$/i, ["poetry.lock", "uv.lock"]],
  [/^Pipfile$/, ["Pipfile.lock"]],
  [/^go\.mod$/, ["go.sum"]],
  [/^Cargo\.toml$/, ["Cargo.lock"]],
  [/^Gemfile$/, ["Gemfile.lock"]],
  [/^composer\.json$/, ["composer.lock"]],
  [/^deno\.jsonc?$/, ["deno.lock"]],
  [/^pom\.xml$/i, []],
];

export function dependencyMismatches(files) {
  const entries = files.flatMap((file) => {
    const paths = [{ path: file.path, kept: file.status !== "deleted" }];
    if (file.status === "renamed" && file.previousPath) paths.push({ path: file.previousPath, kept: false });
    return paths.map(({ path, kept }) => {
      const separator = path.lastIndexOf("/") + 1;
      return { file, folder: path.slice(0, separator), name: path.slice(separator), kept };
    });
  });
  const changes = [];
  for (const [manifest, lockfiles] of pairs) {
    const manifests = entries.filter((entry) => manifest.test(entry.name));
    const locks = entries.filter((entry) => lockfiles.includes(entry.name));
    for (const entry of manifests) {
      if (locks.some((lock) => lock.folder === entry.folder && (!entry.kept || lock.kept))) continue;
      changes.push({ file: entry.file, manifestOnly: true });
    }
    for (const entry of locks) {
      if (manifests.some((item) => item.folder === entry.folder && (!entry.kept || item.kept))) continue;
      changes.push({ file: entry.file, manifestOnly: false });
    }
  }
  return changes.filter((item, index) => changes.findIndex((entry) =>
    entry.file === item.file && entry.manifestOnly === item.manifestOnly) === index);
}
