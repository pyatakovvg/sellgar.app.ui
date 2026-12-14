import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withRouting } from './with-routing.mjs';

test('routing setup preserves host configuration and adds automatic SSR declaration identities', () => {
  const projectDir = path.dirname(fileURLToPath(import.meta.url));
  const existingRule = { loaders: ['existing-loader'] };
  const configured = withRouting(
    {
      turbopack: {
        root: path.resolve(projectDir, '../../../..'),
        rules: { '*': existingRule },
        resolveAlias: { existing: './source.ts' },
      },
      poweredByHeader: false,
    },
    { projectDir, application: './with-routing.mjs' },
  );
  assert.equal(configured.poweredByHeader, false);
  assert.equal(configured.turbopack.resolveAlias.existing, './source.ts');
  assert.equal(configured.turbopack.resolveAlias['sellgar-next-routed-application'], './with-routing.mjs');
  const [preserved, appended, identities] = configured.turbopack.rules['*'];
  assert.equal(preserved, existingRule);
  assert.ok(appended.condition.path.test('next/entry/node/index.mjs'));
  assert.ok(!appended.condition.path.test('next/entry/node/indexXmjs'));
  assert.ok(!appended.condition.path.test('next/entry/client/index.ts'));
  const [source, excludeDependencies] = identities.condition.all;
  assert.ok(source.path.test('src/application.ts'));
  assert.ok(source.path.test('src/widget.tsx'));
  assert.ok(!source.path.test('styles/theme.css'));
  assert.ok(excludeDependencies.not.path.test('node_modules/typescript/lib/typescript.js'));
  assert.equal(identities.loaders[0].options.rootDir, configured.turbopack.root);
  assert.throws(() => withRouting({}, { projectDir }), /factory/);
  assert.throws(() => withRouting({}, { projectDir, application: './missing.ts' }), /factory/);
});
