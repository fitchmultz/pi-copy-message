# Quality exceptions

This repository adopts [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md).
Maintained sources carry no suppression directives; `npm run policy:check` fails if one appears.

No quality exceptions are currently active:

- Prior `QX-001` (aliased `node:test` registration calls) is now a defined runner mapping in
  Section 6.4 Option 2 (`package: "node:test"`, `name: ["nodeTest", "nodeIt", "nodeDescribe", "nodeSuite"]`).
- Prior `QX-002` (using `tsrs` as the type-aware backend) is now the baseline requirement in
  Section 5.1.

Structural thresholds, formatter settings, and the baseline rule set match the standard's own values.
