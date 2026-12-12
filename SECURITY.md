# Security Policy

## Supported Versions

Security fixes are provided for the latest published release. Users should upgrade to the latest release before requesting a security fix. Older releases may not receive security updates.

## Reporting a Vulnerability

Please do not report security vulnerabilities through public GitHub issues, discussions, pull requests, or other public channels.

Use GitHub's **Report a vulnerability** option on the repository's Security tab when private vulnerability reporting is enabled.

If that option is unavailable, open a minimal public issue asking the maintainers for a private reporting channel. Do not include exploit details, sensitive data, credentials, or proof-of-concept code in that issue.

Include the following information in the private report where possible:

- A concise description of the vulnerability and its potential impact.
- The affected release, commit, component, and deployment configuration.
- Reproduction steps or a minimal proof of concept.
- Any relevant logs or request samples, with secrets and personal data removed.
- Suggested mitigations, if known.

## Scope

Reports are most useful when they demonstrate a security impact in ForMesh3D, including:

- Authentication, authorization, and session handling.
- Workspace, asset, and file access controls.
- File uploads, downloads, and path handling.
- API endpoints and backend services.
- MCP transport and authentication.
- Docker configuration, installation scripts, and GitHub Actions workflows.
- Vulnerable dependencies when the issue is reachable through ForMesh3D.

Please avoid submitting reports that contain only automated scanner output without a demonstrated impact.

## Coordinated Disclosure

Please allow maintainers reasonable time to investigate, prepare a fix, and coordinate disclosure before making vulnerability details public. We will make a reasonable effort to acknowledge valid reports and communicate about triage and remediation.

Do not access, modify, or delete data that does not belong to you while investigating. Use only accounts, workspaces, and systems you own or are explicitly authorized to test.

## Sensitive Information

Never include live credentials, access tokens, private user data, or unredacted production logs in a report. If a credential may have been exposed, revoke or rotate it immediately and report the exposure through the private channel.
