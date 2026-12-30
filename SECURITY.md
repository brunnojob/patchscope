# Security policy

## Supported versions

Use the latest v2 release. Security fixes target the latest release.

## Reporting

We welcome responsible vulnerability disclosures from
the security research community.

Please report security vulnerabilities privately using
GitHub's Private Vulnerability Reporting:

[Report a vulnerability](https://github.com/brunnojob/patchscope/security/advisories/new) · Alternatively, email [**contato@brunnodev.store**](mailto:contato@brunnodev.store).

Please include:

- Affected version.
- Description of the vulnerability.
- Minimal synthetic patch or reproducible example.
- Expected impact.
- Suggested remediation, if available.

Keep live credentials and private code out of reports.
Use public issues for ordinary bugs with sanitized examples.

Please avoid public disclosure until a coordinated
disclosure has been arranged.

## Security Researcher Recognition

We value contributions from security researchers who
help improve the security of PatchScope.

Researchers who responsibly disclose valid security
vulnerabilities may receive official GitHub Security
Advisory Credits for their contributions.

Recognition may include:

- Finder
- Reporter
- Analyst
- Coordinator
- Remediation developer
- Remediation reviewer
- Remediation verifier

Credits will be assigned based on verified contributions
and the nature of each vulnerability.

We appreciate your efforts to make PatchScope safer.

## Trust boundaries

### Engine and CLI

PatchScope parses unified diffs as data. It never invokes commands contained in a patch.

Local Git scans disable external diff drivers, text conversion, filesystem-monitor commands, and configured content filters for working-tree diffs. Keep Git and PatchScope updated.

### Workbench

The analysis runs in the browser with a content security policy that blocks outbound programmatic requests from the page. The service worker caches only static app assets.

Patch input, local JSON configuration, and report data live in page memory. Downloads and copying a checklist happen on request.

### GitHub Action

PR mode uses the workflow token to read the PR and its base configuration and to write the optional comment on the same PR.

Authenticated requests only support `https://api.github.com` and reject redirects. GitHub Enterprise Server needs a separately reviewed endpoint policy.

The generated workflow uses `pull_request_target` for fork access and references trusted Action code.

- Keep checkout of the PR head, local actions from that head, package setup for the target repository, and PR-provided shell expressions out of this workflow.
- Pin the Action to a reviewed commit SHA.

### Outputs

Findings omit source snippets and matched credential literals. Paths and suppression reasons are still report data and may be sensitive.

PR Markdown renders these values as escaped code text and limits comment and summary sizes. JSON and SARIF consumers should treat strings as untrusted. Review reports before sharing them.

### Limits and precautions

PatchScope signals are bounded heuristics.

- Paths supplied to the CLI are explicit grants. Avoid parent components and symbolic links. Use a private, trusted cache directory and runner.
- Patch paths are labels only. Inputs are limited to **2 MB**, **500 files**, and **60,000 lines**.
- The PR Action compares parsed totals with GitHub metadata and checks the base and head revision before posting. Treat omitted context and binary files as requiring source review.

> If a real credential was exposed, revoke or rotate it through the provider.

## Report handling

Use [privacy controls](docs/privacy-controls.md) before distributing reports. Redaction retains counts, rule IDs, severity and relationships between findings. A distinctive combination can still identify a project. Links are unencrypted and cannot be revoked. The generated PR workflow is read-only by default. Existing installations need a manual review.
