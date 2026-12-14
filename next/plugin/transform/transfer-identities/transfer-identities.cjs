const path = require('node:path');
const { createHash } = require('node:crypto');
const ts = require('typescript');

const IDENTITY_KEY = '@sellgar/app:transfer:identity';

function createIdentityTransformer(rootDir, filename) {
  const moduleId = path.relative(rootDir, filename).split(path.sep).join('/');
  return (context) => {
    const f = context.factory;
    const identify = (expression, node) => {
      const identity = createHash('sha256')
        .update(moduleId + ':' + node.getStart())
        .digest('hex');
      return f.createCallExpression(
        f.createPropertyAccessExpression(f.createIdentifier('Object'), 'defineProperty'),
        undefined,
        [
          expression,
          f.createCallExpression(f.createPropertyAccessExpression(f.createIdentifier('Symbol'), 'for'), undefined, [
            f.createStringLiteral(IDENTITY_KEY),
          ]),
          f.createObjectLiteralExpression([
            f.createPropertyAssignment('value', f.createStringLiteral(identity)),
            f.createPropertyAssignment('configurable', f.createTrue()),
          ]),
        ],
      );
    };
    const visit = (node) => {
      if (
        ts.isClassDeclaration(node) &&
        !node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DeclareKeyword)
      ) {
        const name = node.name ?? f.createIdentifier('__sellgarTransferClass_' + node.getStart());
        const declaration = f.updateClassDeclaration(
          node,
          node.modifiers,
          name,
          node.typeParameters,
          node.heritageClauses,
          node.members,
        );
        return [ts.visitEachChild(declaration, visit, context), f.createExpressionStatement(identify(name, node))];
      }
      if (ts.isClassExpression(node)) {
        return identify(ts.visitEachChild(node, visit, context), node);
      }
      return ts.visitEachChild(node, visit, context);
    };
    return (source) => (source.isDeclarationFile ? source : ts.visitNode(source, visit));
  };
}

module.exports = function transferIdentities(source) {
  if (!/\bclass\b/.test(source)) return source;
  const { rootDir } = this.getOptions();
  const file = ts.createSourceFile(this.resourcePath, source, ts.ScriptTarget.Latest, true);
  const result = ts.transform(file, [createIdentityTransformer(rootDir, this.resourcePath)]);
  try {
    return ts.createPrinter().printFile(result.transformed[0]);
  } finally {
    result.dispose();
  }
};

module.exports.createIdentityTransformer = createIdentityTransformer;
