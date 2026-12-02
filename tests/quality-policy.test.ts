/**
 * Focused tests for repository-owned quality tooling (`scripts/check-policy.ts` and
 * `scripts/run-gates.ts`). Stock Oxlint, Oxfmt, and TypeScript rules are not re-tested here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test as nodeTest } from "node:test";
import { type ParseError, parse } from "jsonc-parser";

const repo = resolve(import.meta.dirname, "..");

function runNode(args: string[]): { code: number | null; output: string } {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, args, {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    env,
    timeout: 60_000,
  });
  return { code: result.status, output: `${result.stdout}${result.stderr}` };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLintConfig(): Record<string, unknown> {
  const errors: ParseError[] = [];
  const parsed: unknown = parse(readFileSync(join(repo, ".oxlintrc.json"), "utf8"), errors, {
    allowTrailingComma: true,
  });
  assert.deepEqual(errors, []);
  assert.ok(isRecord(parsed));
  return parsed;
}

nodeTest("check-policy accepts JSONC and reports malformed JSONC as a policy failure", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-jsonc-"));
  try {
    const configPath = join(scratch, ".oxlintrc.json");
    const args = ["scripts/check-policy.ts", "--lint-config", configPath];
    const config = JSON.stringify(readLintConfig());
    writeFileSync(configPath, `{/* JSONC comment */${config.slice(1, -1)},}`);
    const valid = runNode(args);
    assert.equal(valid.code, 0, valid.output);

    writeFileSync(configPath, '{/* JSONC comment */ "rules": }');
    const invalid = runNode(args);
    assert.equal(invalid.code, 1);
    assert.match(invalid.output, /FAIL .*\.oxlintrc\.json: invalid JSONC/);
    assert.doesNotMatch(invalid.output, /SyntaxError/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

nodeTest("check-policy rejects weaker rule options at error severity", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-rule-options-"));
  try {
    const config = readLintConfig();
    assert.ok(isRecord(config.rules));
    const strictBooleans = config.rules["typescript/strict-boolean-expressions"];
    assert.ok(Array.isArray(strictBooleans) && isRecord(strictBooleans[1]));
    strictBooleans[1].allowString = true;
    config.rules.eqeqeq = ["error", "smart"];
    config.rules.complexity = ["error", { max: 10, variant: "classic" }];

    const configPath = join(scratch, ".oxlintrc.json");
    writeFileSync(configPath, JSON.stringify(config));
    const result = runNode(["scripts/check-policy.ts", "--lint-config", configPath]);
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL .*typescript\/strict-boolean-expressions/);
    assert.match(result.output, /FAIL .*eqeqeq/);
    assert.match(result.output, /FAIL .*complexity/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

nodeTest("check-policy rejects weakened override options and production rule relaxations", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-override-options-"));
  try {
    const config = readLintConfig();
    assert.ok(Array.isArray(config.overrides));
    const testOverride: unknown = config.overrides[0];
    assert.ok(isRecord(testOverride) && isRecord(testOverride.rules));
    const floating = testOverride.rules["typescript/no-floating-promises"];
    assert.ok(Array.isArray(floating) && isRecord(floating[1]));
    floating[1].ignoreVoid = true;
    testOverride.rules["typescript/no-explicit-any"] = "off";
    config.overrides.push({
      files: ["extensions/**/*.ts"],
      rules: { "typescript/strict-boolean-expressions": "off" },
    });

    const configPath = join(scratch, ".oxlintrc.json");
    writeFileSync(configPath, JSON.stringify(config));
    const result = runNode(["scripts/check-policy.ts", "--lint-config", configPath]);
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL .*test override typescript\/no-floating-promises/);
    assert.match(
      result.output,
      /FAIL .*\(test override\): required rule typescript\/no-explicit-any/,
    );
    assert.match(
      result.output,
      /FAIL .*\(override\): required rule typescript\/strict-boolean-expressions/,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

nodeTest("run-gates executes every requested gate independently and fails on failure", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-gates-"));
  try {
    const downgraded = structuredClone(readLintConfig());
    assert.ok(isRecord(downgraded.rules));
    downgraded.rules["no-var"] = "off";
    const badLint = join(scratch, "downgraded.json");
    writeFileSync(badLint, JSON.stringify(downgraded));

    // Exercise gate independence by checking a failing check-policy run alongside format:check.
    const check = runNode(["scripts/check-policy.ts", "--lint-config", badLint]);
    assert.notEqual(check.code, 0, "a weakened baseline rule must fail check-policy");
    assert.match(check.output, /no-var/);

    const aggregate = runNode(["scripts/run-gates.ts", "format:check", "nonexistent-gate-script"]);
    assert.notEqual(aggregate.code, 0, "the aggregate must fail when a gate fails");
    assert.match(aggregate.output, /pass: format:check/);
    assert.match(aggregate.output, /fail \(\d+\): nonexistent-gate-script/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

nodeTest("check-policy rejects unowned maintained files and suppression directives", () => {
  const toolsDir = join(repo, "tools");
  const toolsExisted = existsSync(toolsDir);
  const orphanDir = join(toolsDir, `orphan-control-${process.pid}`);
  const directiveFile = join(repo, "tests", `directive-control-${process.pid}.ts`);
  try {
    mkdirSync(orphanDir, { recursive: true });
    writeFileSync(join(orphanDir, "control-probe.ts"), "export const probeValue = 1;\n");
    const orphan = runNode(["scripts/check-policy.ts"]);
    assert.notEqual(
      orphan.code,
      0,
      "a maintained source without a compiler owner must fail check-policy",
    );
    assert.match(orphan.output, /tools\/[^\s]*control-probe\.ts/);
    rmSync(orphanDir, { recursive: true, force: true });
    if (!toolsExisted) {
      rmSync(toolsDir, { recursive: true, force: true });
    }

    writeFileSync(
      directiveFile,
      "// oxlint-disable-next-line no-var -- QX-001: unauthorized probe.\nexport const carried = 1;\n",
    );
    const directive = runNode(["scripts/check-policy.ts"]);
    assert.notEqual(directive.code, 0, "an unauthorized directive must fail check-policy");
    assert.match(directive.output, /directive-control-/);
    rmSync(directiveFile);
    assert.equal(
      runNode(["scripts/check-policy.ts"]).code,
      0,
      "check-policy must pass once scratch controls are removed",
    );
  } finally {
    rmSync(orphanDir, { recursive: true, force: true });
    if (!toolsExisted) {
      rmSync(toolsDir, { recursive: true, force: true });
    }
    rmSync(directiveFile, { force: true });
  }
});

nodeTest("check-policy permits stricter local rules without acting as a ceiling", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-ceiling-"));
  try {
    const stricter = structuredClone(readLintConfig());
    assert.ok(isRecord(stricter.rules));
    stricter.rules["max-params"] = ["error", { max: 3 }];
    stricter.rules["no-console"] = "error";
    const configPath = join(scratch, "stricter.json");
    writeFileSync(configPath, JSON.stringify(stricter));
    const result = runNode(["scripts/check-policy.ts", "--lint-config", configPath]);
    assert.equal(result.code, 0, `stricter local rules must pass check-policy: ${result.output}`);

    const repeatedPlugins = structuredClone(readLintConfig());
    const overrides: unknown[] = Array.isArray(repeatedPlugins.overrides)
      ? repeatedPlugins.overrides
      : [];
    const firstOverride: unknown = overrides[0];
    assert.ok(isRecord(firstOverride));
    firstOverride.plugins = ["eslint", "typescript"];
    const badPluginsPath = join(scratch, "repeated-plugins.json");
    writeFileSync(badPluginsPath, JSON.stringify(repeatedPlugins));
    const badResult = runNode(["scripts/check-policy.ts", "--lint-config", badPluginsPath]);
    assert.notEqual(
      badResult.code,
      0,
      "repeating root plugins inside overrides[].plugins must fail check-policy",
    );
    assert.match(badResult.output, /overrides\[\]\.plugins/);
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});
