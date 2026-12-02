/**
 * @typedef {Parameters<import("oxlint/plugins-dev").RuleTester["run"]>[1]} OxlintRule
 * @typedef {Parameters<NonNullable<OxlintRule["create"]>>[0]} OxlintContext
 * @typedef {ReturnType<OxlintContext["sourceCode"]["getDisableDirectives"]>["directives"][number]} OxlintDirective
 */

const policyRule = "repo-policy/no-disables";
const unsuppressableTargets = new Set([policyRule, "repo-policy", "*"]);
const jsFilePattern = /\.[cm]?jsx?$/iu;
const tsSuppressionComment = /(?:^|\r?\n)[\s/*]*@ts-(?:ignore|nocheck|expect-error)/u;

/**
 * @param {OxlintContext} context
 * @param {OxlintDirective} directive
 */
function checkDirective(context, directive) {
  const { type, node, value } = directive;
  const rules = value
    .split(",")
    .map((rule) => rule.trim())
    .filter(Boolean);
  // These directives could suppress the diagnostic from this rule itself.
  if (rules.length === 0 || rules.some((rule) => unsuppressableTargets.has(rule))) {
    throw new Error(`Blanket or self-targeted lint directive in ${context.filename}`);
  }
  if (
    type !== "disable-next-line" ||
    !/^\s*oxlint-disable-next-line\b/u.test(node.value) ||
    node.loc.start.line !== node.loc.end.line ||
    rules.length !== 1
  ) {
    context.report({
      node,
      message:
        "Lint suppression directives are not authorized; non-single-line-next-line, eslint, and multi-rule directives are forbidden.",
    });
    return;
  }
  context.report({
    node,
    message: "Lint suppression directives are not authorized in this repository.",
  });
}

/**
 * Oxlint's `typescript/ban-ts-comment` skips JS/MJS/CJS files even when checked via `checkJs`.
 * @param {OxlintContext} context
 */
function checkJsTsComments(context) {
  if (!jsFilePattern.test(context.filename)) {
    return;
  }
  for (const comment of context.sourceCode.getAllComments()) {
    if (tsSuppressionComment.test(comment.value)) {
      context.report({
        node: comment,
        message:
          "TypeScript suppression comments (@ts-ignore, @ts-nocheck, @ts-expect-error) are forbidden in checked JS files.",
      });
    }
  }
}

/** @type {{ meta: { name: string }; rules: Record<string, OxlintRule> }} */
const plugin = {
  meta: { name: "repo-policy" },
  rules: {
    "no-disables": {
      create(context) {
        return {
          Program() {
            const { directives, problems } = context.sourceCode.getDisableDirectives();
            for (const problem of problems) {
              throw new Error(`${problem.message} (${context.filename})`);
            }
            for (const directive of directives) {
              checkDirective(context, directive);
            }
            checkJsTsComments(context);
          },
        };
      },
    },
  },
};

export default plugin;
