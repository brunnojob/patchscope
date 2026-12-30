# PatchScope in GitHub Actions

## PR comments and a severity gate

Run `patchscope init` in the repository that should get PR reviews. To pin the workflow when generating it, pass `--action-ref <40-character-commit-sha>`. Commit the generated workflow and `.patchscoperc.json` to the base branch. [Generated example](../examples/workflows/patchscope.yml)

The generated workflow runs on `pull_request_target` with `contents: read` and `pull-requests: read`. Comments are disabled. To opt in, review the pinned Action and set both `pull-requests: write` and `comment: 'true'`. It starts the trusted PatchScope Action without a repository checkout. PatchScope downloads the diff via GitHub, uses the base commit’s configuration, and checks the reviewed commit before posting any optional comment. A new workflow run supersedes the previous run for that PR. Keep commands that execute PR code in a separate workflow triggered by `pull_request`.

Set `fail-on: critical` to block only critical findings, or omit `fail-on` for advisory review. When required by branch protection, select the workflow's `review` job after it first runs. If GitHub's diff response is incomplete, the patch exceeds the limits, or the base or head changes during review, the Action fails instead of posting a partial or stale result.

## Report from an existing diff

Authenticated PR mode supports GitHub.com only. Use UTF-8 files within the workspace or runner temporary directory without symlinks or parent components.

For an existing CI pipeline, pass a trusted path to a unified diff file. This mode works without a GitHub token and can run with read-only permissions. It writes report files on the runner and can write the Markdown job summary.

~~~yaml
- name: Analyze diff
  id: patchscope
  uses: brunnojob/patchscope@0c9f80f5f093863999ab0e9d73522dbd0d63c757 # reviewed Action snapshot
  with:
    diff-file: ${{ runner.temp }}/change.diff
    config-file: ${{ runner.temp }}/trusted-policy.json
    summary: 'true'
~~~

Use the report paths in subsequent steps, such as uploading a workflow artifact. Give the upload step an `if: always()` condition if reports should be retained when the severity gate fails.

## GitHub code scanning alerts

To show findings as code scanning alerts, upload the Action's SARIF 2.1.0 report with `github/codeql-action/upload-sarif`. Copy the [complete workflow](../examples/workflows/code-scanning.yml), or add this step after the one above:

~~~yaml
- name: Upload findings to code scanning
  if: always() && steps.patchscope.outputs.report-sarif != ''
  uses: github/codeql-action/upload-sarif@536ab0cf61cdc964bbc218ac93b5274e7c297b2c # v4.39.7
  with:
    sarif_file: ${{ steps.patchscope.outputs.report-sarif }}
    category: patchscope
~~~

The job needs `security-events: write`, and code scanning must be available for the repository. Critical and high findings become errors, medium findings warnings, and low findings notes. Each alert points at the added line, or at the file when a finding has no line. The upload is a review of one diff, not of the whole repository, so run it on `pull_request` and not on the default branch.

Without the Action, `patchscope scan change.diff --format sarif > patchscope.sarif` writes the same report.

## Inputs and outputs

| Input | Meaning |
| --- | --- |
| `diff-file` | Existing unified diff. Omit for PR mode on `pull_request_target`. |
| `config-file` | Optional JSON policy for an explicit diff. PR mode reads `.patchscoperc.json` from the base commit. |
| `github-token` | Use `${{ github.token }}` in PR mode. |
| `comment` | Create or update the PR comment in PR mode. Defaults to `false`. |
| `summary` | Write the Markdown job summary. Defaults to `true`. |
| `fail-on` | `high` or `critical`. Findings at or above the threshold fail after report generation. |

Outputs are `report-json`, `report-markdown`, `report-sarif`, `critical-count`, `high-count`, and `suppressed-count`. The comment includes the reviewed head commit SHA. [Security policy](../SECURITY.md)
