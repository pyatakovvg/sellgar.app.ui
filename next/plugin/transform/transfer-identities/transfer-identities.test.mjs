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

function compile(source, fileName = '/app/widget.ts', rename = false, modules = {}) {
  let { outputText } = ts.transpileModule(source, {
    fileName,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, experimentalDecorators: true },
    transformers: { before: [identities.createIdentityTransformer('/app', fileName)] },
  });
  if (rename) outputText = outputText.replaceAll('WidgetToken', 'Minified');
  const exports = {};
  const constructors = new Map();
  const registration = {
    registerTransferConstructor: (id, target) => {
      constructors.set(id, target);
      return target;
    },
  };
  vm.runInNewContext(outputText, {
    exports,
    Symbol,
    Object,
    require: (name) => (name.endsWith('/transfer-identity/index.ts') ? registration : modules[name]),
  });
  return Object.assign(exports, { constructors });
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

test('SSR registers only domain constructors, including aliases, namespaces and decorator replacements', () => {
  const source = `
    import { Entity as Model } from '@sellgar/app';
    import * as App from '@sellgar/app';
    @Model({ identity: 'id' }) export class Item { id: string; }
    @App.EntityCollection({ entity: Item, property: 'items' }) export class Page { items: Item[]; }
    export class Service {}
  `;
  const replacement = () => (target) => class Decorated extends target {};
  const values = compile(source, '/app/domain.ts', false, {
    '@sellgar/app': { Entity: replacement, EntityCollection: replacement },
  });
  const id = Symbol.for('@sellgar/app:transfer:identity');
  assert.equal(values.constructors.size, 2);
  assert.equal(values.constructors.get(values.Item[id]), values.Item);
  assert.equal(values.constructors.get(values.Page[id]), values.Page);
  assert.equal(values.constructors.has(values.Service[id]), false);
  assert.equal(values.Item.name, 'Decorated');
});

test('separate bundles keep their own constructor registries for identical declaration IDs', () => {
  const source = `import { Entity } from '@sellgar/app'; @Entity() export class Item {}`;
  const modules = { '@sellgar/app': { Entity: () => (target) => target } };
  const server = compile(source, '/app/domain.ts', false, modules);
  const browser = compile(source, '/app/domain.ts', false, modules);
  const key = Symbol.for('@sellgar/app:transfer:identity');
  assert.equal(server.Item[key], browser.Item[key]);
  assert.notEqual(server.Item, browser.Item);
  assert.equal(server.constructors.get(server.Item[key]), server.Item);
  assert.equal(browser.constructors.get(browser.Item[key]), browser.Item);
});
