/**
 * Focused tests for repository-owned quality tooling (`scripts/check-policy.ts`,
 * `scripts/run-gates.ts`, and `scripts/oxlint-suppressions-plugin.mjs`). Stock Oxlint, Oxfmt, and
 * TypeScript rules are not re-tested here.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

function runOxlint(targetPath: string): { code: number | null; output: string } {
  const result = spawnSync(
    join(repo, "node_modules", ".bin", "oxlint"),
    ["-c", join(repo, ".oxlintrc.json"), "--deny-warnings", targetPath],
    {
      cwd: repo,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 60_000,
    },
  );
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
    symlinkSync(join(repo, "scripts"), join(scratch, "scripts"), "dir");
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

nodeTest("check-policy rejects weaker rule options at error severity and missing JS plugin", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-rule-options-"));
  try {
    symlinkSync(join(repo, "scripts"), join(scratch, "scripts"), "dir");
    const config = readLintConfig();
    assert.ok(isRecord(config.rules));
    const strictBooleans = config.rules["typescript/strict-boolean-expressions"];
    assert.ok(Array.isArray(strictBooleans) && isRecord(strictBooleans[1]));
    strictBooleans[1].allowString = true;
    config.rules.eqeqeq = ["error", "smart"];
    config.rules.complexity = ["error", { max: 10, variant: "classic" }];
    config.rules["repo-policy/no-disables"] = "off";
    config.jsPlugins = [];

    const configPath = join(scratch, ".oxlintrc.json");
    writeFileSync(configPath, JSON.stringify(config));
    const result = runNode(["scripts/check-policy.ts", "--lint-config", configPath]);
    assert.equal(result.code, 1);
    assert.match(result.output, /FAIL .*missing required JS plugin/);
    assert.match(result.output, /FAIL .*repo-policy\/no-disables/);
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
    symlinkSync(join(repo, "scripts"), join(scratch, "scripts"), "dir");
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
      rules: {
        "typescript/strict-boolean-expressions": "off",
        "repo-policy/no-disables": "off",
        "no-unused-vars": "off",
        "eslint/no-unused-vars": ["error", { args: "none" }],
      },
    });
    assert.ok(isRecord(config.rules));
    config.rules["no-unused-vars"] = "off";
    config.rules["eslint/no-unused-vars"] = ["error", { args: "none" }];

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
    assert.match(result.output, /FAIL .*\(override\): required rule repo-policy\/no-disables/);
    assert.match(
      result.output,
      /FAIL .*\(root\): rule no-unused-vars cannot be disabled or downgraded/,
    );
    assert.match(
      result.output,
      /FAIL .*\(override\): rule no-unused-vars cannot be disabled or downgraded/,
    );
    assert.match(
      result.output,
      /FAIL .*\(root\): category-enabled rule eslint\/no-unused-vars cannot override default options/,
    );
    assert.match(
      result.output,
      /FAIL .*\(override\): category-enabled rule eslint\/no-unused-vars cannot override default options/,
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
});

nodeTest(
  "check-policy validates mixed production and test overrides against production floors",
  () => {
    const scratch = mkdtempSync(join(tmpdir(), "pi-copy-mixed-override-"));
    try {
      symlinkSync(join(repo, "scripts"), join(scratch, "scripts"), "dir");
      const config = readLintConfig();
      assert.ok(Array.isArray(config.overrides));
      config.overrides.push({
        files: ["extensions/**/*.ts", "**/*.test.ts"],
        rules: {
          complexity: ["error", { max: 15, variant: "modified" }],
          "max-depth": ["error", { max: 4 }],
          "max-params": ["error", { max: 6 }],
          "max-lines": "off",
          "typescript/no-floating-promises": [
            "error",
            {
              checkThenables: true,
              ignoreIIFE: false,
              ignoreVoid: false,
              allowForKnownSafeCalls: [
                {
                  from: "package",
                  package: "node:test",
                  name: ["nodeTest", "nodeIt", "nodeDescribe", "nodeSuite"],
                },
              ],
              allowForKnownSafePromises: [],
            },
          ],
        },
      });

      const configPath = join(scratch, ".oxlintrc.json");
      writeFileSync(configPath, JSON.stringify(config));
      const result = runNode(["scripts/check-policy.ts", "--lint-config", configPath]);
      assert.equal(result.code, 1);
      assert.match(result.output, /FAIL .*\(override\): complexity must keep Appendix A options/);
      assert.match(result.output, /FAIL .*\(override\): max-depth must keep Appendix A options/);
      assert.match(result.output, /FAIL .*\(override\): max-params must keep Appendix A options/);
      assert.match(
        result.output,
        /FAIL .*\(override\): required rule max-lines must be enabled at error/,
      );
      assert.match(
        result.output,
        /FAIL .*\(override\): typescript\/no-floating-promises must keep Appendix A options/,
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

nodeTest(
  "check-policy rejects brace-alternated and character-class globs that widen test overrides",
  () => {
    const scratch = mkdtempSync(join(tmpdir(), "pi-copy-brace-override-"));
    try {
      symlinkSync(join(repo, "scripts"), join(scratch, "scripts"), "dir");
      const testRules = {
        complexity: ["error", { max: 15, variant: "modified" }],
        "max-depth": ["error", { max: 4 }],
        "max-params": ["error", { max: 6 }],
        "max-lines": "off",
        "typescript/no-floating-promises": [
          "error",
          {
            checkThenables: true,
            ignoreIIFE: false,
            ignoreVoid: false,
            allowForKnownSafeCalls: [
              {
                from: "package",
                package: "node:test",
                name: ["nodeTest", "nodeIt", "nodeDescribe", "nodeSuite"],
              },
            ],
            allowForKnownSafePromises: [],
          },
        ],
      };
      for (const glob of ["**/{*.test.ts,*.ts}", "**/*[.test.].ts"]) {
        const config = readLintConfig();
        assert.ok(Array.isArray(config.overrides));
        config.overrides.push({ files: [glob], rules: testRules });

        const configPath = join(scratch, ".oxlintrc.json");
        writeFileSync(configPath, JSON.stringify(config));
        const result = runNode(["scripts/check-policy.ts", "--lint-config", configPath]);
        assert.equal(result.code, 1, `expected rejection for glob ${glob}`);
        assert.match(result.output, /FAIL .*\(override\): complexity must keep Appendix A options/);
        assert.match(
          result.output,
          /FAIL .*\(override\): required rule max-lines must be enabled at error/,
        );
        assert.match(
          result.output,
          /FAIL .*\(override\): typescript\/no-floating-promises must keep Appendix A options/,
        );
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  },
);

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

nodeTest("check-policy rejects unowned maintained files", () => {
  const toolsDir = join(repo, "tools");
  const toolsExisted = existsSync(toolsDir);
  const orphanDir = join(toolsDir, `orphan-control-${process.pid}`);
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
  }
});

nodeTest("oxlint JS suppression plugin rejects all lint directives and malformed forms", (t) => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-directives-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const file = join(scratch, "probe.mjs");

  writeFileSync(file, "export const cleanValue = 1;\n");
  const clean = runOxlint(file);
  assert.equal(clean.code, 0, clean.output);
  writeFileSync(
    file,
    "// @ts-check\n// Discussing @ts-ignore in prose is allowed.\nexport const cleanJs = 1;\n",
  );
  const cleanTsCheck = runOxlint(file);
  assert.equal(cleanTsCheck.code, 0, cleanTsCheck.output);

  const cases = [
    {
      source: "// oxlint-disable-next-line no-var -- QX-001: unauthorized probe.\nvar x = 1;\n",
      pattern: /Lint suppression directives are not authorized in this repository/,
    },
    {
      source: "// oxlint-disable-next-line no-var\nexport const carried = 1;\n",
      pattern: /Lint suppression directives are not authorized in this repository/,
    },
    {
      source: "// oxlint-disable no-var\nexport const carried = 1;\n",
      pattern: /non-single-line-next-line, eslint, and multi-rule directives are forbidden/,
    },
    {
      source: "// eslint-disable-next-line no-var\nexport const carried = 1;\n",
      pattern: /non-single-line-next-line, eslint, and multi-rule directives are forbidden/,
    },
    {
      source: "// oxlint-disable-next-line no-var, no-debugger\nexport const carried = 1;\n",
      pattern: /non-single-line-next-line, eslint, and multi-rule directives are forbidden/,
    },
    {
      source: "// oxlint-disable-next-line\nexport const carried = 1;\n",
      pattern: /Blanket or self-targeted lint directive/,
    },
    {
      source: "// oxlint-disable-next-line repo-policy/no-disables\nexport const carried = 1;\n",
      pattern: /Blanket or self-targeted lint directive/,
    },
    {
      source: "/* oxlint-disable-line no-var\n */\nexport const carried = 1;\n",
      pattern: /disable-line.*single line|disable-line.*multiple lines/,
    },
    {
      fileName: "probe.mjs",
      source: "// @ts-nocheck\nexport const carried = 1;\n",
      pattern: /TypeScript suppression comments .* are forbidden in checked JS files/,
    },
    {
      fileName: "probe.mjs",
      source: "/// @ts-nocheck\nexport const carried = 1;\n",
      pattern: /TypeScript suppression comments .* are forbidden in checked JS files/,
    },
    {
      fileName: "probe.cjs",
      source: "// @ts-ignore\nexports.carried = 1;\n",
      pattern: /TypeScript suppression comments .* are forbidden in checked JS files/,
    },
    {
      fileName: "probe.js",
      source: "/* @ts-expect-error reason */\nexport const carried = 1;\n",
      pattern: /TypeScript suppression comments .* are forbidden in checked JS files/,
    },
  ];
  for (const { fileName, source, pattern } of cases) {
    const target = join(scratch, fileName ?? "probe.mjs");
    writeFileSync(target, source);
    const result = runOxlint(target);
    assert.notEqual(result.code, 0, `directive case should fail oxlint: ${source}`);
    assert.match(result.output, pattern);
  }
});

nodeTest("check-policy permits stricter local rules without acting as a ceiling", () => {
  const scratch = mkdtempSync(join(tmpdir(), "pi-copy-ceiling-"));
  try {
    symlinkSync(join(repo, "scripts"), join(scratch, "scripts"), "dir");
    const stricter = structuredClone(readLintConfig());
    assert.ok(isRecord(stricter.rules));
    assert.ok(Array.isArray(stricter.overrides));
    stricter.rules["max-params"] = ["error", { max: 3 }];
    stricter.rules["no-console"] = "error";
    stricter.rules["no-unused-vars"] = ["error", { args: "all" }];
    stricter.overrides.push({
      files: ["scripts/**/*.ts"],
      rules: {
        "no-unused-vars": ["error", { args: "all" }],
        "eslint/no-unused-vars": ["error", {}],
      },
    });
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
