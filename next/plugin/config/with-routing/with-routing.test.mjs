import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { withRouting } from './with-routing.mjs';

test('routing setup preserves host configuration and transforms only the adapter node entry', () => {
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
  const [preserved, appended] = configured.turbopack.rules['*'];
  assert.equal(preserved, existingRule);
  assert.ok(appended.condition.path.test('next/entry/node/index.mjs'));
  assert.ok(!appended.condition.path.test('next/entry/node/indexXmjs'));
  assert.ok(!appended.condition.path.test('next/entry/client/index.ts'));
  assert.throws(() => withRouting({}, { projectDir }), /factory/);
  assert.throws(() => withRouting({}, { projectDir, application: './missing.ts' }), /factory/);
});
