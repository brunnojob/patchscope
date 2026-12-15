# GitLab CI and Bitbucket Pipelines

Run PatchScope on the proposed diff before merging, then download the review as
a job artifact. These examples use the published CLI pinned to 2.1.0 and Node
22. The first run needs access to the npm registry; the analysis itself runs
locally and doesn't require an API token.

The commands compare committed content only. They turn off external diff
drivers and text conversion, and never install or run the proposed project's
code. As with any PR job, don't expose protected credentials to untrusted
branches, and treat changes to these YAML files as code.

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
    - git diff --no-ext-diff --no-textconv "$base" HEAD -- > patchscope.diff
    - npx --yes patchscope@2.1.0 - --format markdown --fail-on high < patchscope.diff > patchscope.md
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
            - git diff --no-ext-diff --no-textconv "${BITBUCKET_PR_DESTINATION_COMMIT:?Missing PR destination commit}" HEAD -- > patchscope.diff
            - npx --yes patchscope@2.1.0 - --format markdown --fail-on high < patchscope.diff > patchscope.md
          artifacts:
            upload:
              - name: patchscope-review
                paths:
                  - patchscope.md
                capture-on: always
```

See [Bitbucket PR variables](https://support.atlassian.com/bitbucket-cloud/docs/variables-and-secrets/)
and [artifact settings](https://support.atlassian.com/bitbucket-cloud/docs/use-artifacts-in-steps/).

## Reports and exit codes

Both jobs retain Markdown when the reviewer returns exit code 2 (a finding
at or above `high`). Exit code 1 means there was an input or analysis error;
inspect the job log instead of treating an empty report as a pass. To retain
JSON or SARIF instead, change the `--format` value, redirected filename, and
artifact path together. Publishing a SARIF artifact alone does not import its
findings into a CI provider's interface.
