import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TransferSession } from './transfer-session';
import { ApplicationStore } from '../../../application/store/application-store';
import { SessionRuntimeState } from '../../../application/session/session-runtime-state';
import { MetadataService } from '../../../metadata/runtime/metadata-service';

test('JSON preserves null, undefined entries, single/many stores and distinct local class keys', () => {
  function keys() {
    class User {
      id!: string;
    }
    class Missing {}
    class Undefined {}
    return { User, Missing, Undefined };
  }
  const serverKeys = keys();
  const server = new TransferSession();
  const store = new ApplicationStore(server.root);
  store.set(serverKeys.User, { id: '</script><user>' });
  store.set(serverKeys.Missing, null as never);
  store.set(serverKeys.Undefined, undefined as never);
  const state = new SessionRuntimeState(server.root);
  state.setAuthenticated();
  const metadata = new MetadataService({}, server.root);
  metadata.set.title('server title');
  const text = JSON.stringify(server.capture());
  const browser = new TransferSession(JSON.parse(text));
  const clientKeys = keys();
  assert.notEqual(clientKeys.User, serverKeys.User);
  const restored = new ApplicationStore(browser.root);
  assert.deepEqual(restored.get(clientKeys.User), { id: '</script><user>' });
  assert.equal(restored.has(clientKeys.Missing), true);
  assert.equal(restored.get(clientKeys.Missing), null);
  assert.equal(restored.has(clientKeys.Undefined), true);
  assert.equal(restored.get(clientKeys.Undefined), undefined);
  assert.equal(new SessionRuntimeState(browser.root).phase, 'authenticated');
  assert.equal(new MetadataService({}, browser.root).get.title(), 'server title');
  browser.completeRestore();
  restored.setMany(clientKeys.User, [{ id: 'one' }, { id: 'two' }]);
  assert.deepEqual(restored.getMany(clientKeys.User), [{ id: 'one' }, { id: 'two' }]);
  assert.equal(restored.get(clientKeys.User), undefined);
  restored.delete(clientKeys.Undefined);
  assert.equal(restored.has(clientKeys.Undefined), false);
  restored.clear();
  assert.equal(restored.has(clientKeys.User), false);
});

test('constructor rollback releases a claim, successful boot consumes it, and a late cleanup cannot remove a new state', () => {
  const server = new TransferSession();
  server.root.connect('value', { capture: () => 7, restore: () => {} });
  const client = new TransferSession(JSON.parse(JSON.stringify(server.capture())));
  const received: unknown[] = [];
  const first = client.root.connect('value', { capture: () => 1, restore: (value) => received.push(value) });
  assert.throws(() => client.root.connect('value', { capture: () => 2, restore: () => {} }), /live state/);
  first();
  const second = client.root.connect('value', { capture: () => 3, restore: (value) => received.push(value) });
  first();
  assert.equal(client.capture().entries.length, 1);
  assert.deepEqual(received, [7, 7]);
  client.completeRestore();
  second();
  client.root.connect('value', { capture: () => 4, restore: () => assert.fail('Must not replay after boot') });
  assert.equal(client.capture().entries.length, 0);
});

test('unclaimed lazy consumers restore after startup and scope cleanup unregisters their state', () => {
  const server = new TransferSession();
  server.root.child('widget', 'lazy').connect('cursor', { capture: () => 'next', restore: () => {} });
  const client = new TransferSession(JSON.parse(JSON.stringify(server.capture())));
  client.completeRestore();
  const widget = client.root.child('widget', 'lazy');
  let cursor: unknown;
  widget.connect('cursor', {
    capture: () => cursor,
    restore: (value) => {
      cursor = value;
    },
  });
  assert.equal(cursor, 'next');
  widget.dispose();
  assert.equal(client.capture().entries.length, 0);
  widget.connect('cursor', { capture: () => 'fresh', restore: () => assert.fail('Must not replay') });
});

test('invalid snapshots and unsupported payloads fail instead of silently losing state', () => {
  assert.throws(() => new TransferSession({ version: 2, entries: [] }), /Unsupported/);
  const entry = { address: ['application', 'x'], value: null };
  assert.throws(() => new TransferSession({ version: 1, entries: [entry, entry] }), /Duplicate/);
  const session = new TransferSession();
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const remove = session.root.connect('cycle', { capture: () => cyclic, restore: () => {} });
  assert.throws(() => session.capture(), /cycles/);
  remove();
  session.root.connect('function', { capture: () => () => {}, restore: () => {} });
  assert.throws(() => session.capture(), /JSON-compatible/);
  session.dispose();
  assert.throws(() => session.capture(), /disposed/);
});


test('typed store entries become instances of the receiving application class', async () => {
  const { Expose, Type } = await import('class-transformer');
  function keys() {
    class User { @Expose() id!: string; }
    class Profile { @Expose() @Type(() => User) user!: User; }
    return { User, Profile };
  }
  const serverKeys = keys();
  const clientKeys = keys();
  const server = new TransferSession();
  const store = new ApplicationStore(server.root);
  store.set(serverKeys.Profile, Object.assign(new serverKeys.Profile(), { user: Object.assign(new serverKeys.User(), { id: 'buyer' }) }));
  const client = new TransferSession(JSON.parse(JSON.stringify(server.capture())));
  const restored = new ApplicationStore(client.root).get(clientKeys.Profile)!;

  assert.ok(restored instanceof clientKeys.Profile);
  assert.ok(restored.user instanceof clientKeys.User);
  assert.equal(restored instanceof serverKeys.Profile, false);
  assert.equal(restored.user.id, 'buyer');
});


test('completed browser restoration releases addresses before overlapping runtime replacements', () => {
  const server = new TransferSession();
  server.root.child('widget', 'cart').connect('loader-results', { capture: () => ['prepared'], restore() {} });
  server.completeRestore();
  const client = new TransferSession(JSON.parse(JSON.stringify(server.capture())));
  const first = client.root.child('widget', 'cart');
  let restored: unknown;
  first.connect('loader-results', { capture: () => [], restore: (value) => { restored = value; } });
  assert.deepEqual(restored, ['prepared']);
  client.completeRestore();
  const replacement = client.root.child('widget', 'cart');
  assert.doesNotThrow(() => replacement.connect('loader-results', {
    capture: () => ['new session'],
    restore: () => assert.fail('A new runtime must not replay the previous session'),
  }));
  first.dispose();
  assert.deepEqual(client.capture().entries, []);
  replacement.dispose();
});
