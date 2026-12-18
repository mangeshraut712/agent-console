# Security Policy

## Supported versions

| Version | Supported |
|---------|-----------|
| 1.2.x   | Yes       |
| 1.1.x   | Yes       |
| < 1.1   | No        |

## Reporting a vulnerability

Please **do not** open public GitHub issues for security problems.

Email **mangeshraut712@gmail.com** with:

- Description of the issue and potential impact
- Steps to reproduce
- Affected version / commit

We aim to acknowledge within 48 hours.

## Scope

This project is a **debug UI** that connects to WebSocket backends you control. It does not store credentials server-side. Treat `NEXT_PUBLIC_WS_URL` and exported trace JSON as sensitive if your agent context includes private data.

## Security review guidelines

- Keep backend credentials out of browser traces and use synthetic incidents for tests.
- Check that changes preserve access controls and keep each user's data isolated. For permission changes, look for tests covering both allowed and denied requests.
- Check how new inputs reach file operations, queries, rendered output, and external services. Use the project's validation and safe handling patterns.
- Keep credentials and personal data out of logs, examples, fixtures, and build artifacts. Review changes to dependencies and CI permissions for unnecessary access.
- Use synthetic data for verification. If a finding involves sensitive information, describe the impact privately through the project's reporting process and omit confidential details from public comments.
