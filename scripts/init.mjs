import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configName } from "./config.mjs";

const release = "89a48ac4b9ebd7c38087ad4a1451da71eb63e34f";

export function setupWorkflow(ref = release) {
  return `name: PatchScope PR review
on:
  pull_request_target:
    types: [opened, synchronize, reopened, ready_for_review]
permissions:
  contents: read
concurrency:
  group: patchscope-pr-\${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  review:
    permissions:
      contents: read
      pull-requests: write
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      # Runs the trusted Action. The PR diff is read through GitHub and treated as data.
      - uses: brunnojob/patchscope@${ref}${ref === release ? " # v2.2.0" : ""}
        with:
          github-token: \${{ github.token }}
          comment: 'true'
          fail-on: high
`;
}

export async function initialize(root, ref) {
  for (const directory of [join(root, ".github"), join(root, ".github", "workflows")]) {
    try {
      await mkdir(directory);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      if (!(await lstat(directory)).isDirectory()) throw new Error("Workflow directories must be regular directories.");
    }
  }
  const files = [
    [".github/workflows/patchscope.yml", setupWorkflow(ref)],
    [configName, JSON.stringify({ rules: {}, suppressions: [], criticalPaths: [], criticalRoutes: [] }, null, 2) + "\n"],
  ];
  for (const [path, contents] of files) {
    try {
      await writeFile(join(root, path), contents, { flag: "wx" });
      console.log(`Created ${path}`);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      console.log(`Kept ${path} (already exists)`);
    }
  }
}
