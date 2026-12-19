# Security policy

## Supported versions

Security fixes are targeted at the latest released version. Please update before reporting an issue against an older release.

## Reporting a vulnerability

Do not report vulnerabilities in a public issue. Use GitHub's **Report a vulnerability** action in the repository's Security tab to send a private advisory. If private vulnerability reporting is unavailable, contact the repository maintainers privately through the contact information on their GitHub profiles and include “PatchTally security report” in the subject.

Include the affected version or commit, the impact, and steps to reproduce. Please avoid sending real credentials or private study data; use a minimal synthetic example when possible. The maintainers will acknowledge reports as soon as they can and coordinate a fix and disclosure with the reporter.

## Handling sensitive data

PatchTally study files and reports may contain project names, commit identifiers, environment details, or other sensitive metadata. Review and redact them before attaching them to an issue, pull request, or security report. Never include access tokens, credentials, private source code, or unredacted prompts in public reports.

## Running benchmarks

Treat an editing plan, custom CLI profile and external test harness as permission to execute programs. Use an isolated disposable machine with no valuable credentials or unrelated files. A working copy, cleared variables, executable allowlist and process timeout cannot confine arbitrary code. Enforce isolation and resource limits outside the tool. Provider CLIs may also read global configuration or spend quota.

Reserve private storage for trial journals, patches, billing receipts and reports. On Windows restrict the parent directory's ACL. Offline audits check consistency within the supplied evidence. For billing, pin the expected signer's key through an independent authenticated channel. Never trust a key simply because it accompanies a statement. The example data and keys are synthetic.
