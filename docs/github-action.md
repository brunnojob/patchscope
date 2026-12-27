# PatchScope in GitHub Actions

## PR comments and a severity gate

Run `patchscope init` in the repository that should get PR reviews. To pin the workflow when generating it, pass `--action-ref <40-character-commit-sha>`. Commit the generated workflow and `.patchscoperc.json` to the base branch. [Generated example](../examples/workflows/patchscope.yml)

The workflow runs on `pull_request_target` so it can comment on fork PRs. Its permissions are `contents: read` and `pull-requests: write`. It starts the trusted PatchScope Action without a repository checkout. PatchScope downloads the diff via GitHub, uses the base commit’s configuration, and checks the reviewed commit before creating or updating its own comment. A new workflow run supersedes the previous run for that PR. Keep commands that execute PR code in a separate workflow triggered by `pull_request`.

Set `fail-on: critical` to block only critical findings, or omit `fail-on` for advisory review. When required by branch protection, select the workflow's `review` job after it first runs. If GitHub's diff response is incomplete, the patch exceeds the limits, or the base or head changes during review, the Action fails instead of posting a partial or stale result.

## Report from an existing diff

Authenticated PR mode supports GitHub.com only. Use UTF-8 files within the workspace or runner temporary directory without symlinks or parent components.

For an existing CI pipeline, pass a trusted path to a unified diff file. This mode works without a GitHub token and can run with read-only permissions. It writes report files on the runner and can write the Markdown job summary.

~~~yaml
- name: Analyze diff
  id: patchscope
  uses: brunnojob/patchscope@ef8d57555031832f54866e55326504de3251dadb # reviewed Action snapshot
  with:
    diff-file: ${{ runner.temp }}/change.diff
    config-file: ${{ runner.temp }}/trusted-policy.json
    summary: 'true'
~~~

Use the report paths in subsequent steps, such as uploading a workflow artifact. Give the upload step an `if: always()` condition if reports should be retained when the severity gate fails. Uploading SARIF to GitHub code scanning is optional and requires its own eligible repository configuration and `security-events: write` permission.

| Input | Meaning |
| --- | --- |
| `diff-file` | Existing unified diff. Omit for PR mode on `pull_request_target`. |
| `config-file` | Optional JSON policy for an explicit diff. PR mode reads `.patchscoperc.json` from the base commit. |
| `github-token` | Use `${{ github.token }}` in PR mode. |
| `comment` | Create or update the PR comment in PR mode. Defaults to `false`. |
| `summary` | Write the Markdown job summary. Defaults to `true`. |
| `fail-on` | `high` or `critical`. Findings at or above the threshold fail after report generation. |

Outputs are `report-json`, `report-markdown`, `report-sarif`, `critical-count`, `high-count`, and `suppressed-count`. The comment includes the reviewed head commit SHA. [Security policy](../SECURITY.md)
