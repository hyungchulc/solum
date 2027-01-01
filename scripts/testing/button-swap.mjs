// Finds the footer of #935: one button or the other in the same place — `ready ? <button …>Next</button> : <button …>Finish</button>` —
// where the two buttons have a different `type` and no `key` of their own. React then keeps the one element, and a press on the first
// button finishes the form of the second. Read with the TypeScript parser, so that attributes and line breaks do not matter.
import ts from "typescript";

/** The `type` a button has, by what its JSX says and HTML's own default (a button without one submits). */
function buttonType(element, source) {
  const opening = element.openingElement;
  for (const property of opening.attributes.properties) {
    if (!ts.isJsxAttribute(property) || property.name.getText(source) !== "type") continue;
    const value = property.initializer;
    if (!value) return "dynamic";
    if (ts.isStringLiteral(value) || ts.isNoSubstitutionTemplateLiteral(value)) return value.text;
    if (ts.isJsxExpression(value)) {
      const expression = value.expression && ts.isParenthesizedExpression(value.expression) ? value.expression.expression : value.expression;
      if (expression && (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression))) return expression.text;
    }
    return "dynamic";
  }
  return "submit";
}

function hasKey(element, source) {
  return element.openingElement.attributes.properties.some((property) => ts.isJsxAttribute(property) && property.name.getText(source) === "key");
}

const isButton = (node) => ts.isJsxElement(node) && node.openingElement.tagName.getText().toLowerCase() === "button";
const unwrap = (node) => node && ts.isParenthesizedExpression(node) ? unwrap(node.expression) : node;

/**
 * Every place in `source` where a conditional draws one of two buttons with a different `type` and one of them has no `key`.
 * Returns each with its line and the source text of the conditional.
 */
export function findButtonSwaps(source, file = "source.tsx") {
  const sourceFile = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const visit = (node) => {
    if (ts.isConditionalExpression(node)) {
      const whenTrue = unwrap(node.whenTrue), whenFalse = unwrap(node.whenFalse);
      if (isButton(whenTrue) && isButton(whenFalse)) {
        const left = buttonType(whenTrue, sourceFile), right = buttonType(whenFalse, sourceFile);
        if (left !== right && (!hasKey(whenTrue, sourceFile) || !hasKey(whenFalse, sourceFile))) {
          const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
          found.push({ file, line: line + 1, types: [left, right], text: node.getText(sourceFile).replace(/\s+/g, " ").slice(0, 160) });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return found;
}
