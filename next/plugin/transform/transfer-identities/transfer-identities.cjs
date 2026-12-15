const path = require('node:path');
const { createHash } = require('node:crypto');
const ts = require('typescript');

const IDENTITY_KEY = '@sellgar/app:transfer:identity';
const REGISTRY_MODULE = path.resolve(__dirname, '../../../../core/runtime/transfer/transfer-identity/index.ts');

function createIdentityTransformer(rootDir, filename) {
  const moduleId = path.relative(rootDir, filename).split(path.sep).join('/');
  const relativeRegistry = path.relative(path.dirname(filename), REGISTRY_MODULE).split(path.sep).join('/');
  const registryModule = relativeRegistry.startsWith('.') ? relativeRegistry : './' + relativeRegistry;
  return (context) => {
    const f = context.factory;
    const registry = f.createUniqueName('__transfer');
    const domainDecorators = new Set();
    const namespaces = new Set();
    let needsRegistry = false;
    const isDomainDeclaration = (node) =>
      (ts.getDecorators(node) ?? []).some((decorator) => {
        const expression = ts.isCallExpression(decorator.expression)
          ? decorator.expression.expression
          : decorator.expression;
        return ts.isIdentifier(expression)
          ? domainDecorators.has(expression.text)
          : ts.isPropertyAccessExpression(expression) &&
              ts.isIdentifier(expression.expression) &&
              namespaces.has(expression.expression.text) &&
              ['Entity', 'EntityCollection'].includes(expression.name.text);
      });
    const identify = (expression, node) => {
      const identity = createHash('sha256')
        .update(moduleId + ':' + node.getStart())
        .digest('hex');
      const identified = f.createCallExpression(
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
      if (!isDomainDeclaration(node)) return identified;
      needsRegistry = true;
      return f.createCallExpression(
        f.createPropertyAccessExpression(registry, 'registerTransferConstructor'),
        undefined,
        [f.createStringLiteral(identity), identified],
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
      if (ts.isClassExpression(node)) return identify(ts.visitEachChild(node, visit, context), node);
      return ts.visitEachChild(node, visit, context);
    };
    return (source) => {
      if (source.isDeclarationFile) return source;
      for (const statement of source.statements) {
        if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
        const module = statement.moduleSpecifier.text;
        if (
          !/^@(sellgar|tiyn)\/app$/.test(module) &&
          !/^\..*\/(entity|entity-collection)(\/index)?(\.ts)?$/.test(module)
        )
          continue;
        const bindings = statement.importClause?.namedBindings;
        if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
        if (bindings && ts.isNamedImports(bindings)) {
          for (const item of bindings.elements) {
            if (['Entity', 'EntityCollection'].includes((item.propertyName ?? item.name).text))
              domainDecorators.add(item.name.text);
          }
        }
      }
      const transformed = ts.visitNode(source, visit);
      if (!needsRegistry) return transformed;
      const statements = [...transformed.statements];
      let position = 0;
      while (
        position < statements.length &&
        (ts.isImportDeclaration(statements[position]) ||
          (ts.isExpressionStatement(statements[position]) && ts.isStringLiteral(statements[position].expression)))
      )
        position++;
      statements.splice(
        position,
        0,
        f.createImportDeclaration(
          undefined,
          f.createImportClause(false, undefined, f.createNamespaceImport(registry)),
          f.createStringLiteral(registryModule),
        ),
      );
      return f.updateSourceFile(transformed, statements);
    };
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
