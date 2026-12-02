/**
 * Policy conformance verifier for the adopted standard (Strict Oxlint and Oxfmt Engineering Standard
 * v5.8). It checks baseline floors (never acting as a ceiling against stricter local rules), tool
 * version floors, compiler options and file ownership, oxlint file coverage, and the JS
 * suppression-plugin wiring.
 */
import { spawnSync } from "node:child_process";
import { hash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { type ParseError, parse, printParseErrorCode } from "jsonc-parser";
import { lt as semverLt, valid as semverValid } from "semver";

import { sourceProfiles } from "./policy-baseline.ts";

const repo = resolve(import.meta.dirname, "..");
const { values: cliValues } = parseArgs({
  options: {
    "lint-config": { type: "string" },
    "format-config": { type: "string" },
  },
  strict: false,
});
const lintConfigPath =
  typeof cliValues["lint-config"] === "string" ? cliValues["lint-config"] : ".oxlintrc.json";
const formatConfigPath =
  typeof cliValues["format-config"] === "string" ? cliValues["format-config"] : ".oxfmtrc.json";

const problems: string[] = [];
const report: string[] = [];
const STRICT_TEST_GLOB =
  /^(?:[a-zA-Z0-9_/-]+\/)*(?:\*\*\/)?(?:[a-zA-Z0-9_.*-]*\.(?:test|spec)\.[a-z0-9]+|__tests__\/(?:\*\*\/)?[a-zA-Z0-9_.*-]*\.[a-z0-9]+)$/u;
const STRICT_TYPE_TEST_GLOB =
  /^(?:[a-zA-Z0-9_/-]+\/)*(?:\*\*\/)?[a-zA-Z0-9_.*-]*\.test-d\.[cm]?ts$/u;
const ALLOWED_ROOT_OFF_RULES = new Set([
  "typescript/strict-void-return",
  "no-control-regex",
  "typescript/prefer-readonly-parameter-types",
  "no-await-in-loop",
  "require-await",
  "typescript/require-await",
  "typescript/consistent-return",
  "no-underscore-dangle",
  "unicorn/consistent-function-scoping",
  "unicorn/no-array-sort",
  "unicorn/no-array-reverse",
]);
const TEST_ALLOWED_OFF_RULES = new Set(["max-lines"]);
const DECLARATION_ALLOWED_OFF_RULES = new Set([
  "complexity",
  "max-depth",
  "max-params",
  "max-lines",
]);
const NON_WEAKENING_NO_UNUSED_VARS: Readonly<Record<string, ReadonlySet<unknown>>> = {
  vars: new Set(["all"]),
  args: new Set(["all", "after-used"]),
  caughtErrors: new Set(["all"]),
  ignoreRestSiblings: new Set([false]),
  ignoreClassWithStaticInitBlock: new Set([false]),
  ignoreUsingDeclarations: new Set([false]),
  reportUsedIgnorePattern: new Set([true, false]),
};
const categoryEnabledRules = loadCategoryEnabledRules();

const lintConfig = readLintConfig(lintConfigPath);
const formatConfig = readJson(formatConfigPath);
if (lintConfig !== undefined) {
  checkLintBaseline(lintConfig);
}
checkFormatBaseline(formatConfig);
report.push(
  `config digests: lint ${lintConfig === undefined ? "unavailable" : digest(lintConfig)} format ${digest(formatConfig)}`,
);

checkToolFloors();
const maintainedFiles = checkCompilerAndCollectMaintained();
if (lintConfig !== undefined) {
  checkOxlintCoverage(maintainedFiles);
}

console.log(`policy conformance (${sourceProfiles.standard})`);
for (const line of report) {
  console.log(`  ${line}`);
}
if (problems.length > 0) {
  for (const problem of problems) {
    console.error(`  FAIL ${problem}`);
  }
  process.exit(1);
}
console.log("  OK: baseline floors, tool versions, coverage, and suppression plugin conform.");

function checkLintBaseline(config: Record<string, unknown>): void {
  const plugins = Array.isArray(config.plugins) ? config.plugins.map(String) : [];
  for (const required of sourceProfiles.basePlugins) {
    if (!plugins.includes(required)) {
      problems.push(`${lintConfigPath}: missing required base plugin ${required}`);
    }
  }
  checkJsPlugins(config.jsPlugins);
  const categories = isRecord(config.categories) ? config.categories : {};
  for (const cat of sourceProfiles.requiredCategories) {
    if (categories[cat] !== "error") {
      problems.push(`${lintConfigPath}: category ${cat} must be "error"`);
    }
  }
  checkLintOptions(config.options);
  const rules = isRecord(config.rules) ? config.rules : {};
  checkLintRules(rules, sourceProfiles.requiredLintRules, "root");
  checkNoDisallowedWeakening(rules, "root");
  checkOverrides(config.overrides);
}

function checkJsPlugins(rawJsPlugins: unknown): void {
  const jsPlugins = Array.isArray(rawJsPlugins) ? rawJsPlugins.map(String) : [];
  for (const required of sourceProfiles.requiredJsPlugins) {
    if (!jsPlugins.includes(required)) {
      problems.push(`${lintConfigPath}: missing required JS plugin ${required}`);
    }
  }
}

function checkLintOptions(rawOptions: unknown): void {
  const options = isRecord(rawOptions) ? rawOptions : {};
  if (
    options.typeAware !== true ||
    options.denyWarnings !== true ||
    options.reportUnusedDisableDirectives !== "error" ||
    options.respectEslintDisableDirectives !== false
  ) {
    problems.push(
      `${lintConfigPath}: options must enable typeAware, denyWarnings, reportUnusedDisableDirectives="error", and respectEslintDisableDirectives=false`,
    );
  }
}

function checkSingleLintRule(
  rule: string,
  entry: unknown,
  options: readonly unknown[],
  scope: string,
): void {
  if (!isErrorSeverity(entry)) {
    problems.push(`${lintConfigPath} (${scope}): required rule ${rule} must be enabled at error`);
  } else if (!meetsRuleOptions(entry, options)) {
    problems.push(
      `${lintConfigPath} (${scope}): ${rule} must keep Appendix A options ${JSON.stringify(options)}`,
    );
  }
}

function checkLintRules(
  rules: Record<string, unknown>,
  baseline: Record<string, readonly unknown[]>,
  scope: string,
): void {
  for (const [rule, options] of Object.entries(baseline)) {
    checkSingleLintRule(rule, rules[rule], options, scope);
  }
}

function meetsRuleOptions(entry: unknown, baseline: readonly unknown[]): boolean {
  const actual: unknown[] = Array.isArray(entry) ? entry.slice(1) : [];
  const expected = baseline[0];
  if (!isRecord(expected) || typeof expected.max !== "number") {
    return isDeepStrictEqual(actual, baseline);
  }
  // Lower structural maxima tighten the rule, provided its other options stay intact.
  const max = ruleOptions(entry)?.max;
  return (
    typeof max === "number" &&
    max <= expected.max &&
    isDeepStrictEqual(actual, [{ ...expected, max }])
  );
}

function checkOverrides(overrides: unknown): void {
  if (!Array.isArray(overrides)) {
    problems.push(`${lintConfigPath}: overrides must be an array`);
    return;
  }
  for (const entry of overrides) {
    if (!isRecord(entry)) {
      continue;
    }
    checkOverridePlugins(entry);
    checkOverrideCategories(entry);
    if (isTestOverride(entry)) {
      checkTestOverride(entry);
    } else if (isDeclarationOverride(entry)) {
      checkDeclarationOverride(entry);
    } else if (isTypeTestOverride(entry)) {
      checkTypeTestOverride(entry);
    } else {
      checkProductionOverride(entry);
    }
  }
}

function isDeclarationOverride(entry: Record<string, unknown>): boolean {
  return (
    Array.isArray(entry.files) &&
    entry.files.length > 0 &&
    entry.files.every((f) => /^\*\*\/\*\.d\.[cm]?ts$/u.test(String(f)))
  );
}

function isTypeTestOverride(entry: Record<string, unknown>): boolean {
  return (
    Array.isArray(entry.files) &&
    entry.files.length > 0 &&
    entry.files.every((f) => matchesStrictGlob(String(f), STRICT_TYPE_TEST_GLOB))
  );
}

function checkDeclarationOverride(entry: Record<string, unknown>): void {
  if (!isRecord(entry.rules)) {
    return;
  }
  const required: Record<string, readonly unknown[]> = sourceProfiles.requiredLintRules;
  for (const [rule, value] of Object.entries(entry.rules)) {
    if (DECLARATION_ALLOWED_OFF_RULES.has(rule) && value === "off") {
      continue;
    }
    const baseline = required[rule];
    if (baseline !== undefined) {
      checkSingleLintRule(rule, value, baseline, "declaration override");
    }
  }
  checkNoDisallowedWeakening(entry.rules, "declaration override", DECLARATION_ALLOWED_OFF_RULES);
}

function checkTypeTestOverride(entry: Record<string, unknown>): void {
  const rules = isRecord(entry.rules) ? entry.rules : {};
  checkLintRules(rules, sourceProfiles.testStructuralRules, "type-test override");
  const expectedBanTsComment = [
    {
      "ts-check": false,
      "ts-expect-error": "allow-with-description",
      "ts-ignore": true,
      "ts-nocheck": true,
      minimumDescriptionLength: 10,
    },
  ];
  if ("typescript/ban-ts-comment" in rules) {
    checkSingleLintRule(
      "typescript/ban-ts-comment",
      rules["typescript/ban-ts-comment"],
      expectedBanTsComment,
      "type-test override",
    );
  }
  const handled = new Set([
    ...Object.keys(sourceProfiles.testStructuralRules),
    "max-lines",
    "typescript/ban-ts-comment",
  ]);
  const required: Record<string, readonly unknown[]> = sourceProfiles.requiredLintRules;
  for (const [rule, value] of Object.entries(rules)) {
    if (handled.has(rule)) {
      continue;
    }
    const baseline = required[rule];
    if (baseline !== undefined) {
      checkSingleLintRule(rule, value, baseline, "type-test override");
    }
  }
  checkNoDisallowedWeakening(rules, "type-test override", TEST_ALLOWED_OFF_RULES);
}

function checkOverrideCategories(entry: Record<string, unknown>): void {
  if (!isRecord(entry.categories)) {
    return;
  }
  for (const cat of sourceProfiles.requiredCategories) {
    if (cat in entry.categories && entry.categories[cat] !== "error") {
      problems.push(`${lintConfigPath}: override category ${cat} must stay "error"`);
    }
  }
}

function checkProductionOverride(entry: Record<string, unknown>): void {
  if (!isRecord(entry.rules)) {
    return;
  }
  const required: Record<string, readonly unknown[]> = sourceProfiles.requiredLintRules;
  for (const [rule, value] of Object.entries(entry.rules)) {
    const baseline = required[rule];
    if (baseline !== undefined) {
      checkSingleLintRule(rule, value, baseline, "override");
    }
  }
  checkNoDisallowedWeakening(entry.rules, "override");
}

function isOffSeverity(entry: unknown): boolean {
  const severity: unknown = Array.isArray(entry) ? entry[0] : entry;
  return severity === "off" || severity === 0;
}

function recordCategoryRule(
  item: unknown,
  activePlugins: ReadonlySet<string>,
  activeCategories: ReadonlySet<string>,
  rules: Set<string>,
): void {
  if (!isRecord(item)) {
    return;
  }
  const { scope, value, category } = item;
  if (typeof scope !== "string" || typeof value !== "string" || typeof category !== "string") {
    return;
  }
  if (!activePlugins.has(scope) || !activeCategories.has(category)) {
    return;
  }
  rules.add(`${scope}/${value}`);
  if (scope === "eslint") {
    rules.add(value);
  }
}

function loadCategoryEnabledRules(): ReadonlySet<string> {
  const bin = join(repo, "node_modules", ".bin", "oxlint");
  const run = spawnSync(bin, ["--rules", "--format=json"], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (run.status !== 0) {
    problems.push(`oxlint --rules --format=json failed (status ${run.status ?? "signal"})`);
    return new Set();
  }
  const parsed: unknown = JSON.parse(run.stdout);
  if (!Array.isArray(parsed)) {
    problems.push("oxlint --rules --format=json did not return a rule array");
    return new Set();
  }
  const activePlugins = new Set<string>(sourceProfiles.basePlugins);
  const activeCategories = new Set<string>(sourceProfiles.requiredCategories);
  const rules = new Set<string>();
  for (const item of parsed) {
    recordCategoryRule(item, activePlugins, activeCategories, rules);
  }
  return rules;
}

function isBaselineManagedRule(rule: string): boolean {
  const normalized = rule.startsWith("eslint/") ? rule.slice("eslint/".length) : rule;
  return rule in sourceProfiles.requiredLintRules || normalized in sourceProfiles.requiredLintRules;
}

function isNonWeakeningCategoryOptions(rule: string, options: readonly unknown[]): boolean {
  if (options.length === 0) {
    return true;
  }
  if (options.length !== 1 || !isRecord(options[0])) {
    return false;
  }
  const entries = Object.entries(options[0]);
  if (entries.length === 0) {
    return true;
  }
  const normalized = rule.startsWith("eslint/") ? rule.slice("eslint/".length) : rule;
  if (normalized !== "no-unused-vars") {
    return false;
  }
  return entries.every(([key, value]) => NON_WEAKENING_NO_UNUSED_VARS[key]?.has(value) === true);
}

function hasDisallowedCategoryOptions(rule: string, entry: unknown): boolean {
  if (!categoryEnabledRules.has(rule) || isBaselineManagedRule(rule) || !Array.isArray(entry)) {
    return false;
  }
  return !isNonWeakeningCategoryOptions(rule, entry.slice(1));
}

function checkNoDisallowedWeakening(
  rules: Record<string, unknown>,
  scope: string,
  extraAllowedOff: ReadonlySet<string> = new Set(),
): void {
  for (const [rule, entry] of Object.entries(rules)) {
    if (isErrorSeverity(entry)) {
      if (hasDisallowedCategoryOptions(rule, entry)) {
        problems.push(
          `${lintConfigPath} (${scope}): category-enabled rule ${rule} cannot override default options without a recorded baseline`,
        );
      }
      continue;
    }
    if (isOffSeverity(entry) && (ALLOWED_ROOT_OFF_RULES.has(rule) || extraAllowedOff.has(rule))) {
      continue;
    }
    problems.push(
      `${lintConfigPath} (${scope}): rule ${rule} cannot be disabled or downgraded without a recorded exception`,
    );
  }
}

function checkOverridePlugins(entry: Record<string, unknown>): void {
  if (!Array.isArray(entry.plugins)) {
    return;
  }
  for (const plugin of entry.plugins) {
    if (
      typeof plugin === "string" &&
      (sourceProfiles.basePlugins as readonly string[]).includes(plugin)
    ) {
      problems.push(
        `${lintConfigPath}: overrides[].plugins must list only scoped additions, not root plugin ${plugin}`,
      );
    }
  }
}

function isTestOverride(entry: Record<string, unknown>): boolean {
  return (
    Array.isArray(entry.files) &&
    entry.files.length > 0 &&
    entry.files.every((f) => isTestGlob(String(f)))
  );
}

function isTestGlob(glob: string): boolean {
  return matchesStrictGlob(glob, STRICT_TEST_GLOB);
}

function matchesStrictGlob(glob: string, pattern: RegExp): boolean {
  const expanded = expandGlobBraces(glob);
  if (expanded === undefined || expanded.length === 0) {
    return false;
  }
  return expanded.every((entry) => pattern.test(entry));
}

function findMatchingBrace(glob: string, openIndex: number): number {
  let depth = 0;
  for (let index = openIndex; index < glob.length; index += 1) {
    const ch = glob[index];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) {
        return index;
      }
    }
  }
  return -1;
}

function splitTopLevelCommas(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < body.length; index += 1) {
    const ch = body[index];
    if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
    } else if (ch === "," && depth === 0) {
      parts.push(body.slice(start, index));
      start = index + 1;
    }
  }
  parts.push(body.slice(start));
  return parts;
}

function expandGlobBraces(glob: string, limit = 64): string[] | undefined {
  const openIndex = glob.indexOf("{");
  if (openIndex === -1) {
    return glob.includes("}") ? undefined : [glob];
  }
  const closeIndex = findMatchingBrace(glob, openIndex);
  if (closeIndex === -1) {
    return undefined;
  }
  const prefix = glob.slice(0, openIndex);
  const suffix = glob.slice(closeIndex + 1);
  const alternatives = splitTopLevelCommas(glob.slice(openIndex + 1, closeIndex));
  const results: string[] = [];
  for (const alternative of alternatives) {
    const nested = expandGlobBraces(`${prefix}${alternative}${suffix}`, limit - results.length);
    if (nested === undefined) {
      return undefined;
    }
    results.push(...nested);
    if (results.length > limit) {
      return undefined;
    }
  }
  return results;
}

function checkTestOverride(entry: Record<string, unknown>): void {
  const rules = isRecord(entry.rules) ? entry.rules : {};
  checkLintRules(rules, sourceProfiles.testStructuralRules, "test override");
  checkTestFloatingPromises(rules["typescript/no-floating-promises"]);
  const required: Record<string, readonly unknown[]> = sourceProfiles.requiredLintRules;
  const testHandled = new Set([
    ...Object.keys(sourceProfiles.testStructuralRules),
    "max-lines",
    "typescript/no-floating-promises",
  ]);
  for (const [rule, value] of Object.entries(rules)) {
    if (testHandled.has(rule)) {
      continue;
    }
    const baseline = required[rule];
    if (baseline !== undefined) {
      checkSingleLintRule(rule, value, baseline, "test override");
    }
  }
  checkNoDisallowedWeakening(rules, "test override", TEST_ALLOWED_OFF_RULES);
}

function checkTestFloatingPromises(floating: unknown): void {
  if (!isErrorSeverity(floating)) {
    problems.push(`${lintConfigPath}: test override must keep typescript/no-floating-promises`);
    return;
  }
  const opts = ruleOptions(floating);
  const safeCalls = Array.isArray(opts?.allowForKnownSafeCalls) ? opts.allowForKnownSafeCalls : [];
  if (safeCalls.length !== 1 || !isValidNodeTestAllowance(safeCalls[0])) {
    problems.push(
      `${lintConfigPath}: test override allowForKnownSafeCalls must match Section 6.4 node:test aliases`,
    );
    return;
  }
  const rootOptions = sourceProfiles.requiredLintRules["typescript/no-floating-promises"][0];
  const expected = { ...rootOptions, allowForKnownSafeCalls: safeCalls };
  if (!isDeepStrictEqual(opts, expected)) {
    problems.push(
      `${lintConfigPath}: test override typescript/no-floating-promises must keep Section 6.4 options`,
    );
  }
}

function isValidNodeTestAllowance(item: unknown): boolean {
  if (!isRecord(item) || item.from !== "package" || item.package !== "node:test") {
    return false;
  }
  if (!Array.isArray(item.name)) {
    return false;
  }
  const allowed: readonly string[] = sourceProfiles.allowedNodeTestNames;
  return item.name.every((name) => typeof name === "string" && allowed.includes(name));
}

function checkFormatBaseline(config: Record<string, unknown>): void {
  if (config.sortPackageJson === false) {
    problems.push(`${formatConfigPath}: sortPackageJson must stay enabled (Section 7.1)`);
  }
  if (config.endOfLine !== "lf" || config.insertFinalNewline !== true) {
    problems.push(`${formatConfigPath}: endOfLine="lf" and insertFinalNewline=true are required`);
  }
}

function checkToolFloors(): void {
  const devDependencies = readJson("package.json").devDependencies;
  for (const [name, floor] of Object.entries(sourceProfiles.toolFloors)) {
    const declared = isRecord(devDependencies) ? devDependencies[name] : undefined;
    if (typeof declared !== "string") {
      problems.push(`${name} is not a dev dependency`);
      continue;
    }
    const cleaned = semverValid(declared.replace(/^[^0-9]*/, ""));
    if (cleaned === null || semverLt(cleaned, floor)) {
      problems.push(`${name} ${declared} is below the qualified version ${floor}`);
    }
  }
}

function checkCompilerAndCollectMaintained(): string[] {
  const compilerProject = readJson("tsconfig.json");
  const compilerOptions = isRecord(compilerProject.compilerOptions)
    ? compilerProject.compilerOptions
    : {};
  for (const option of sourceProfiles.requiredCompilerOptions) {
    if (compilerOptions[option] !== true) {
      problems.push(`compiler option ${option} must stay enabled`);
    }
  }
  if (compilerOptions.noCheck !== false) {
    problems.push("compiler option noCheck must be false");
  }
  const include: string[] = Array.isArray(compilerProject.include)
    ? compilerProject.include.map(String)
    : [];
  const maintained: string[] = [];
  for (const profile of sourceProfiles.profiles) {
    for (const glob of profile.globs) {
      for (const file of globSync(glob, { cwd: repo }).map((entry) =>
        entry.replaceAll("\\", "/"),
      )) {
        recordMaintainedSource(maintained, include, file);
      }
    }
  }
  report.push(`maintained sources: ${maintained.length}`);
  return maintained;
}

function checkOxlintCoverage(maintained: string[]): void {
  const result = spawnSync(
    join(repo, "node_modules", ".bin", "oxlint"),
    ["--config", lintConfigPath, "--debug=files", "."],
    { cwd: repo, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.status !== 0) {
    const detail = `${result.stderr}${result.stdout}`.trim();
    problems.push(`oxlint --debug=files failed: ${detail}`);
    return;
  }
  const covered = new Set(
    result.stdout
      .split("\n")
      .map((line) => line.trim().replaceAll("\\", "/"))
      .filter(Boolean),
  );
  for (const file of maintained) {
    if (!covered.has(file)) {
      problems.push(`${file} is not covered by oxlint`);
    }
  }
}

function isErrorSeverity(entry: unknown): boolean {
  if (entry === "error") {
    return true;
  }
  return Array.isArray(entry) && entry[0] === "error";
}

function ruleOptions(entry: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(entry) || !isRecord(entry[1])) {
    return undefined;
  }
  return entry[1];
}

function digest(value: unknown): string {
  return hash("sha256", JSON.stringify(value), "hex").slice(0, 16);
}

function readLintConfig(path: string): Record<string, unknown> | undefined {
  const errors: ParseError[] = [];
  const config: unknown = parse(readFileSync(resolve(repo, path), "utf8"), errors, {
    allowTrailingComma: true,
  });
  const first = errors[0];
  if (first !== undefined) {
    problems.push(
      `${path}: invalid JSONC (${printParseErrorCode(first.error)} at offset ${first.offset})`,
    );
    return undefined;
  }
  if (!isRecord(config)) {
    problems.push(`${path}: expected a JSONC object`);
    return undefined;
  }
  return config;
}

function readJson(path: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(readFileSync(resolve(repo, path), "utf8"));
  return isRecord(parsed) ? parsed : {};
}

function recordMaintainedSource(maintained: string[], include: string[], file: string): void {
  if (maintained.includes(file)) {
    return;
  }
  maintained.push(file);
  if (!include.some((entry) => posix.matchesGlob(file, entry))) {
    problems.push(`${file} has no compiler project owner`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
