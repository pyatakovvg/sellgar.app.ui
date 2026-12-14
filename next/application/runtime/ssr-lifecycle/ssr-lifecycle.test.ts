import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openRenderingScope, registerServerDisposal, closeRenderingScope } from './server';

test('server rendering cleanup isolates requests, releases every owner once and closes registration', async () => {
  const left = crypto.randomUUID(),
    right = crypto.randomUUID();
  const disposed: string[] = [];
  openRenderingScope(left);
  openRenderingScope(right);
  registerServerDisposal(left, async () => {
    disposed.push('left');
  });
  registerServerDisposal(right, async () => {
    disposed.push('right');
  });
  await closeRenderingScope(left);
  assert.deepEqual(disposed, ['left']);
  assert.throws(() => registerServerDisposal(left, async () => {}), /closed/);
  await closeRenderingScope(left);
  await closeRenderingScope(right);
  assert.deepEqual(disposed, ['left', 'right']);
});

test('a cleanup failure does not retain the request or prevent the other owners from disposing', async () => {
  const id = crypto.randomUUID();
  let disposed = false;
  openRenderingScope(id);
  registerServerDisposal(id, async () => {
    throw new Error('cleanup-failed');
  });
  registerServerDisposal(id, async () => {
    disposed = true;
  });
  await assert.rejects(closeRenderingScope(id), AggregateError);
  assert.equal(disposed, true);
  assert.throws(() => registerServerDisposal(id, async () => {}), /closed/);
});
