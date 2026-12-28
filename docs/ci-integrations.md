# GitLab CI and Bitbucket Pipelines

Run PatchScope on the proposed diff before merging, then download the review as
a job artifact. These examples use the published CLI pinned to 2.1.0 and Node
22. The first run needs access to the npm registry; the analysis itself runs
locally and doesn't require an API token.

The commands compare committed content only and turn off external diff drivers
and text conversion. They run the pinned CLI from a temporary directory so npm
does not read the project's configuration or use project-local packages. Keep
protected credentials out of PR jobs for untrusted branches and treat changes to
these YAML files as code.

## GitLab CI

Add this job to `.gitlab-ci.yml`. It runs in a merge request pipeline and
uses GitLab's diff base for a regular MR pipeline. In a merged-results
pipeline it compares the target commit with the runner's temporary merge commit.

```yaml
patchscope:
  image: node:22-bookworm
  variables:
    GIT_DEPTH: "0"
  rules:
    - if: '$CI_PIPELINE_SOURCE == "merge_request_event"'
  script:
    - base="${CI_MERGE_REQUEST_TARGET_BRANCH_SHA:-${CI_MERGE_REQUEST_DIFF_BASE_SHA:?Missing merge request diff base}}"
    - review_dir="$(mktemp -d)"
    - git diff --no-ext-diff --no-textconv "$base" HEAD -- > "$review_dir/patchscope.diff"
    - |
      status=0
      (cd "$review_dir" && npx --yes --registry=https://registry.npmjs.org patchscope@2.1.0 - --format markdown --fail-on high) \
        < "$review_dir/patchscope.diff" > "$review_dir/patchscope.md" || status=$?
      mv -fT "$review_dir/patchscope.md" patchscope.md
      exit "$status"
  artifacts:
    when: always
    paths:
      - patchscope.md
```

See [GitLab merge request pipelines](https://docs.gitlab.com/ci/pipelines/merge_request_pipelines/).

## Bitbucket Pipelines

Add this step under the pull request pipeline in `bitbucket-pipelines.yml`.
Bitbucket prepares the checkout by merging the destination into the source.
Comparing the destination commit to that prepared `HEAD` isolates what the PR
would add on top of the destination.

```yaml
image: node:22-bookworm
pipelines:
  pull-requests:
    '**':
      - step:
          name: PatchScope review
          script:
            - review_dir="$(mktemp -d)"
            - git diff --no-ext-diff --no-textconv "${BITBUCKET_PR_DESTINATION_COMMIT:?Missing PR destination commit}" HEAD -- > "$review_dir/patchscope.diff"
            - |
              status=0
              (cd "$review_dir" && npx --yes --registry=https://registry.npmjs.org patchscope@2.1.0 - --format markdown --fail-on high) \
                < "$review_dir/patchscope.diff" > "$review_dir/patchscope.md" || status=$?
              mv -fT "$review_dir/patchscope.md" patchscope.md
              exit "$status"
          artifacts:
            upload:
              - name: patchscope-review
                paths:
                  - patchscope.md
                capture-on: always
```

See [Bitbucket PR variables](https://support.atlassian.com/bitbucket-cloud/docs/variables-and-secrets/)
and [artifact settings](https://support.atlassian.com/bitbucket-cloud/docs/use-artifacts-in-steps/).

## Azure Pipelines, CircleCI, and Jenkins

Copyable, token-free configs using the same pinned CLI invocation and artifact
handling are available under `examples/workflows/`:

- [Azure Pipelines (`azure-pipelines.yml`)](../examples/workflows/azure-pipelines.yml)
  — runs on pull requests using `NodeTool@0` (Node.js 22), disables persisted
  checkout credentials, compares the PR merge commit with its target parent,
  and publishes the report from the agent's temporary directory. YAML PR triggers
  apply to GitHub and Bitbucket Cloud. For Azure Repos Git, add this pipeline as
  a build-validation policy on the target branch.
- [CircleCI (`.circleci/config.yml`)](../examples/workflows/.circleci/config.yml)
  — runs on non-`main` branches in `node:22-bookworm` (set
  `PATCHSCOPE_BASE_BRANCH` to override `main`) and stores `patchscope.md` with
  `store_artifacts`.
- [Jenkins (`Jenkinsfile`)](../examples/workflows/Jenkinsfile) — runs for pull requests in a Multibranch Pipeline with the Docker Pipeline
  plugin and the `node:22-bookworm` agent container, compares `HEAD` with the merge base of the
  pull request target branch (set `PATCHSCOPE_BASE_BRANCH` to override
  `CHANGE_TARGET`), and archives
  `patchscope.md` with `archiveArtifacts`.

For an offline Azure or Jenkins review, provision the agent with Node.js 22,
the checked-out commits, and a trusted `patchscope@2.1.0` npm tarball outside
the workspace. Set `PATCHSCOPE_PACKAGE` to its absolute path and
`npm_config_offline=true` in the agent environment. Jenkins also needs the
Docker image available locally and the current target branch in its checkout
refspec. A missing target ref fails the review. Pipeline checkout and artifact
publication are handled by the CI provider.

## Reports and exit codes

These jobs retain Markdown when the reviewer returns exit code 2 (a finding
at or above `high`). Exit code 1 means there was an input or analysis error;
inspect the job log instead of treating an empty report as a pass. To retain
JSON or SARIF instead, change the `--format` value, redirected filename, and
artifact path together. Publishing a SARIF artifact alone does not import its
findings into a CI provider's interface.
