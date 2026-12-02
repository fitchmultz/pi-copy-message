# Quality standard adoption record

This repository follows the [Strict Oxlint and Oxfmt Engineering Standard v5.8](https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md).
The record below states what is installed, what runs, and what the current state is. Any quality
exceptions are recorded in [quality-exceptions.md](quality-exceptions.md).

## Repository and version

- Repository: `fitchmultz/pi-copy-message` (a Pi extension package, published to npm).
- Adopted standard: Strict Oxlint and Oxfmt Engineering Standard v5.8
  (`https://fitchhub.com/standards/oxlint-oxfmt/v5.8.md`).

## Runtimes and package manager

- Node.js `>=24.22.3 <25 || >=26.13.1` (`.nvmrc` pins 24.22.3); `package.json` pins `npm@12.2.1` as the package manager.
- Install uses the public npm registry only, and the lockfile reflects it.
- Pi runtime targets: official `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` 1.7.0
  (dev dependencies) and the maintained Pi fork (`main`).

## Installed tool versions

| Tool        | Version          | Role                                                 |
| ----------- | ---------------- | ---------------------------------------------------- |
| oxlint      | 1.96.0           | Lint gate, type-aware through the backend below      |
| tsrs        | 7.1.0-beta.tsrs8 | Type-aware backend (`tsrs-lint`)                     |
| oxfmt       | 0.81.0           | Formatter                                            |
| typescript  | 7.0.2            | Compiler gate (`tsc --noEmit`)                       |
| @types/node | 24.19.2          | Node declarations (renovate pins the major below 25) |

`scripts/policy-baseline.ts` records these as the qualification floors the verifier checks against.

## Configuration and acceptance paths

- Lint configuration: `.oxlintrc.json` — v5.8 Appendix A baseline plus the Section 6.4 Option 2
  `node:test` aliased runner mapping (`nodeTest`, `nodeIt`, `nodeDescribe`, `nodeSuite`) and the
  Section 9.5 limit below. It also registers `scripts/oxlint-suppressions-plugin.mjs` via
  `jsPlugins` (`repo-policy/no-disables`), using `context.sourceCode.getDisableDirectives()` to
  reject all lint suppression directives natively during `oxlint`, while `typescript/ban-ts-comment`
  rejects `@ts-ignore`, `@ts-expect-error`, and `@ts-nocheck` in TypeScript files and
  `repo-policy/no-disables` rejects them in checked JavaScript files.
- Formatter configuration: `.oxfmtrc.json` — v5.8 Section 7.1 baseline (`sortPackageJson: true`).
- Acceptance entry points: `npm run check` and `npm run check:compat`, both implemented by
  `scripts/run-gates.ts`. Gates run independently — every one runs and every failure counts — and the
  aggregate exit status reports them all. Individual gates: `policy:check`, `format:check`, `lint`,
  `lint:agent`, `lint:fix`, `format`, `typecheck`, `test`, `pack:check`.

## Section 9.5: Retained stricter rules

The root `max-params` limit stays at four instead of the Appendix A limit of five.
It catches functions with long argument lists without requiring changes to existing code.

## Compiler projects and source profiles

- One TypeScript project (`tsconfig.json`) covers `src`, `extensions`, `scripts`, and `tests`, including
  checked JavaScript (`allowJs` with `checkJs`), so the `.cjs`/`.mjs` test fixtures and
  `scripts/oxlint-suppressions-plugin.mjs` are compiled.
- Source profiles follow the standard: production sources are `src/**`, `extensions/**`, and
  `scripts/**`; test sources are `*.test.*`/`*.spec.*`/`__tests__/**`. `tests/quality-policy.test.ts`
  covers the repository's own `scripts/check-policy.ts`, `scripts/run-gates.ts`, and
  `scripts/oxlint-suppressions-plugin.mjs` safeguards without duplicating stock upstream rule tests.
- Published content: `extensions/` and `src/` (see `package.json` `files`).

## Formatter and generator ownership

- oxfmt owns every supported file it is pointed at, including Markdown and JSON configuration; formatting
  is expected to be idempotent, and `format:check` proves it.
- No code generators produce maintained sources.

## Migration status

Complete. Sources, tests, configuration, and documentation satisfy the adopted standard at the revision
below, with zero active quality exceptions and zero suppression directives. Argument parsing and
completion helpers previously split into `src/arguments.ts` for legacy line caps were collapsed back
into `extensions/copy-message.ts`.

## Integrated verification

| Host                           | Role                                                                                                                    | Result                                               |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| macOS arm64 qualification host | Full toolchain: format, lint (type-aware), typecheck, tests, pack, policy                                               | All gates pass                                       |
| CI (ubuntu-latest)             | Dual-host acceptance at the integrated revision                                                                         | See the PR checks for the integrated commit          |
| android-arm64 device           | Verifier, formatter, and the on-device test suite; the type-aware checker and compiler have no binary for this platform | Passes what can run here; the harness reports a skip |

Integrated revision: recorded in the pull request and merge commit on `chore/oxlint-oxfmt-v5-8`
updating to v5.8; the qualification-host run above is at that revision and CI reproduces it.
