import { lstat, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { configName } from "./config.mjs";

export function setupWorkflow(ref = "main") {
  return `name: PatchScope PR review
on:
  pull_request_target:
    types: [opened, synchronize, reopened, ready_for_review]
permissions:
  contents: read
  pull-requests: write
concurrency:
  group: patchscope-pr-\${{ github.event.pull_request.number }}
  cancel-in-progress: true
jobs:
  review:
    runs-on: ubuntu-latest
    timeout-minutes: 5
    steps:
      # Runs the trusted Action. The PR diff is read through GitHub and treated as data.
      # For immutable setup, pin the Action to a reviewed commit SHA.
      - uses: brunnojob/patchscope@${ref}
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
