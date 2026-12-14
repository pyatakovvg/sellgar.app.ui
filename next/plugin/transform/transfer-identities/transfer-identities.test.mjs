import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

import identities from './transfer-identities.cjs';

test('the configured source loader preserves files without classes and transforms TSX declarations', () => {
  const context = { getOptions: () => ({ rootDir: '/app' }), resourcePath: '/app/widget.tsx' };
  const plain = "'use client';\nexport const view = <div />;\n";
  assert.equal(identities.call(context, plain), plain);
  const source = identities.call(context, 'export class WidgetToken {}\nexport const view = <div />;');
  const result = ts.transpileModule(source, {
    fileName: context.resourcePath,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.Preserve,
    },
  });
  assert.match(result.outputText, /Symbol.for\("@sellgar\/app:transfer:identity"\)/);
  assert.match(result.outputText, /<div \/>/);
});

function compile(source, fileName = '/app/widget.ts', rename = false) {
  let { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true },
    transformers: { before: [identities.createIdentityTransformer('/app', fileName)] },
  });
  if (rename) outputText = outputText.replaceAll('WidgetToken', 'Minified');
  const exports = {};
  vm.runInNewContext(outputText, { exports, Symbol, Object });
  return exports;
}

test('declaration IDs survive separate bundles and renamed constructors without application configuration', () => {
  const source = 'export class WidgetToken {}';
  const server = compile(source).WidgetToken;
  const browser = compile(source, '/app/widget.ts', true).Minified;
  const id = Symbol.for('@sellgar/app:transfer:identity');
  assert.notEqual(server, browser);
  assert.notEqual(server.name, browser.name);
  assert.equal(server[id], browser[id]);
  assert.notEqual(server[id], compile(source, '/app/another-widget.ts').WidgetToken[id]);
});

test('factory classes, class expressions and decorator replacements retain declaration identity', () => {
  const source = `
    function Replace(target) { return class Replacement extends target {}; }
    @Replace export class WidgetToken {}
    export function key() { return class StoreKey {}; }
    export default class {}
  `;
  const first = compile(source);
  const second = compile(source);
  const id = Symbol.for('@sellgar/app:transfer:identity');
  assert.equal(first.WidgetToken.name, 'Replacement');
  assert.equal(first.WidgetToken[id], second.WidgetToken[id]);
  assert.notEqual(first.WidgetToken[id], first.key()[id]);
  assert.equal(first.key()[id], second.key()[id]);
  assert.equal(first.default[id], second.default[id]);
});
