# Quality exceptions

This repository adopts [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md).
Maintained sources carry no suppression directives. Oxlint enforces this natively through
`scripts/oxlint-suppressions-plugin.mjs` (`repo-policy/no-disables`, using
`context.sourceCode.getDisableDirectives()` and scanning checked JS comments for `@ts-*`
suppressions) and `typescript/ban-ts-comment`, while
`npm run policy:check` verifies the plugin and baseline rules remain enabled.

No quality exceptions are currently active:

- Prior `QX-001` (aliased `node:test` registration calls) is now a defined runner mapping in
  Section 6.4 Option 2 (`package: "node:test"`, `name: ["nodeTest", "nodeIt", "nodeDescribe", "nodeSuite"]`).
- Prior `QX-002` (using `tsrs` as the type-aware backend) is now the baseline requirement in
  Section 5.1.

Formatter settings and the baseline rule set match v5.8. Under Section 9.5, the root `max-params`
limit remains at four rather than Appendix A's five, as recorded in [adoption.md](adoption.md).
