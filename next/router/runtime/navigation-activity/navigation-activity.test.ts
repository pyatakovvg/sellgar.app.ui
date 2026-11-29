import 'reflect-metadata';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isRuntimeInterruption } from '../../../../core/runtime/operation/runtime-interruption';
import { executeRuntimeOperation } from '../../../../core/runtime/operation/runtime-operation';

import { Application, getApplicationRuntime, startApplication } from '../../../application/lifecycle/application';
import { NextNavigateServiceInterface } from '../../service/navigate-service';
import { NavigationActivity } from './navigation-activity';
import type { NavigationDriver } from './navigation-driver';

const setup = () => {
  const activity = new NavigationActivity();
  let url = 'http://localhost/cart';
  const requests: Parameters<NavigationDriver['navigate']>[] = [];
  const disconnect = activity.connect({
    currentUrl: () => url,
    navigate: (...args) => {
      requests.push(args);
    },
  });
  const initial = activity.enterPage('cart');
  initial.ready();
  return {
    activity,
    initial,
    requests,
    disconnect,
    location: (path: string) => {
      url = new URL(path, url).href;
    },
  };
};

test('command, transport and prepared module share one navigation lifetime', async () => {
  const { activity, requests, location } = setup();
  const changes: boolean[] = [];
  activity.subscribe(() => changes.push(activity.getSnapshot()));
  let completed = false;
  const pending = activity.to('/checkout/42?access=test', { replace: true, scroll: false });
  void pending.then(() => {
    completed = true;
  });
  assert.equal(activity.getSnapshot(), true);
  assert.deepEqual(requests[0].slice(1), ['/checkout/42?access=test', { replace: true, scroll: false }]);
  const page = activity.enterPage('checkout');
  location('/checkout/42?access=test');
  activity.transportSettled(requests[0][0]);
  await Promise.resolve();
  assert.equal(completed, false);
  assert.equal(activity.getSnapshot(), true);
  page.ready();
  await pending;
  assert.equal(completed, true);
  assert.deepEqual(changes, [true, false]);
});

test('module ready alone does not complete an unsettled Next transition', async () => {
  const { activity, requests } = setup();
  const pending = activity.to('/checkout/42');
  activity.enterPage('checkout').ready();
  assert.equal(activity.getSnapshot(), true);
  activity.transportSettled(requests[0][0]);
  await pending;
  assert.equal(activity.getSnapshot(), false);
});

test('same URL is a no-op; hash uses the Next driver without a page loader indicator', async () => {
  const { activity, requests, location } = setup();
  await activity.to('/cart');
  assert.equal(requests.length, 0);
  const pending = activity.to('/cart#total');
  assert.equal(activity.getSnapshot(), false);
  location('/cart#total');
  activity.transportSettled(requests[0][0]);
  await pending;
});

test('history can reuse an already mounted ready page without retaining its old navigation identity', async () => {
  const { activity, requests, location } = setup();
  const pending = activity.to('/checkout');
  activity.enterPage('checkout').ready();
  location('/checkout');
  activity.transportSettled(requests[0][0]);
  await pending;
  location('/cart');
  activity.beginNavigation('/cart');
  activity.enterPage('cart');
  activity.locationChanged('/cart');
  assert.equal(activity.getSnapshot(), false);
});

test('history observed after a cached page reconnects does not start a second preparation', async () => {
  const { activity, initial, requests, location } = setup();
  const pending = activity.to('/checkout');
  initial.release();
  const checkout = activity.enterPage('checkout');
  location('/checkout');
  activity.transportSettled(requests[0][0]);
  checkout.ready();
  await pending;
  checkout.release();
  await Promise.resolve();
  location('/cart');
  const restored = activity.enterPage('cart');
  activity.locationChanged('/cart');
  restored.ready();
  activity.beginNavigation('/cart');
  assert.equal(activity.getSnapshot(), false);
});

test('same-current-URL interrupts an outgoing request but waits if the current target is still activating', async () => {
  const { activity, requests, location } = setup();
  const outgoing = activity.to('/checkout').catch((error) => error);
  const stay = activity.to('/cart');
  assert.ok(isRuntimeInterruption(await outgoing));
  assert.equal(requests.length, 2);
  activity.transportSettled(requests[1][0]);
  await stay;
  const next = activity.to('/checkout');
  const page = activity.enterPage('checkout');
  location('/checkout');
  const duplicate = activity.to('/checkout');
  assert.equal(requests.length, 3);
  activity.transportSettled(requests[2][0]);
  assert.equal(activity.getSnapshot(), true);
  page.ready();
  await Promise.all([next, duplicate]);
});

test('superseded commands are framework interruptions; stale transport/page cannot finish the new transition', async () => {
  const { activity, requests } = setup();
  const first = activity.to('/checkout/first').catch((error) => error);
  const stale = activity.enterPage('first');
  const next = activity.to('/checkout/second');
  assert.ok(isRuntimeInterruption(await first));
  stale.ready();
  activity.transportSettled(requests[0][0]);
  assert.equal(activity.getSnapshot(), true);
  activity.enterPage('second').ready();
  activity.transportSettled(requests[1][0]);
  await next;
});

test('a target error or a completed transition without a module rejects and clears processing', async () => {
  const { activity, requests } = setup();
  const failure = new Error('loader failed');
  const failed = activity.to('/failed').catch((error) => error);
  const page = activity.enterPage('failed');
  page.fail(failure);
  assert.equal(await failed, failure);
  assert.equal(activity.getSnapshot(), false);
  const missing = activity.to('/not-a-module');
  activity.transportSettled(requests[1][0]);
  await assert.rejects(missing, /не подготовила модуль/);
  assert.equal(activity.getSnapshot(), false);
  page.ready();
  assert.equal(activity.getSnapshot(), false);
});

test('source page release does not cancel navigation; target release does, and StrictMode replay retains its lease', async () => {
  const { activity, initial, requests } = setup();
  const pending = activity.to('/checkout');
  initial.release();
  const first = activity.enterPage('checkout');
  first.release();
  const replay = activity.enterPage('checkout');
  await Promise.resolve();
  assert.equal(activity.getSnapshot(), true);
  replay.ready();
  activity.transportSettled(requests[0][0]);
  await pending;
  const abandoned = activity.to('/abandoned').catch((error) => error);
  activity.enterPage('abandoned').release();
  assert.ok(isRuntimeInterruption(await abandoned));
  assert.equal(activity.getSnapshot(), false);
});

test('history and redirects use the same page completion; separate applications stay isolated', () => {
  const { activity, location } = setup();
  const other = setup().activity;
  activity.beginNavigation('/previous?filter=1');
  assert.equal(activity.getSnapshot(), true);
  assert.equal(other.getSnapshot(), false);
  location('/redirected');
  activity.enterPage('redirected').ready();
  activity.locationChanged('/redirected');
  assert.equal(activity.getSnapshot(), false);
  activity.beginNavigation('/redirected#section');
  assert.equal(activity.getSnapshot(), false);
});

test('history URL comparison accepts equivalent query encodings from Next and the browser', () => {
  const { activity, location } = setup();
  location('/catalog?q=blue%20shirt');
  activity.beginNavigation('/catalog?q=blue%20shirt');
  activity.enterPage('catalog').ready();
  activity.locationChanged('/catalog?q=blue+shirt');
  assert.equal(activity.getSnapshot(), false);
});

test('a delayed URL effect cannot settle a newer command or a newer history entry', async () => {
  const { activity, requests, location } = setup();
  const first = activity.to('/first').catch((error) => error);
  activity.enterPage('first');
  location('/first');
  const second = activity.to('/second');
  activity.locationChanged('/first');
  assert.ok(isRuntimeInterruption(await first));
  assert.equal(activity.getSnapshot(), true);
  activity.enterPage('second').ready();
  location('/second');
  activity.transportSettled(requests[1][0]);
  await second;
  location('/history-first');
  activity.beginNavigation('/history-first');
  location('/history-second');
  activity.beginNavigation('/history-second');
  activity.locationChanged('/history-first');
  assert.equal(activity.getSnapshot(), true);
  activity.enterPage('history-second').ready();
  activity.locationChanged('/history-second');
  assert.equal(activity.getSnapshot(), false);
});

test('driver exceptions, unsafe URLs and disconnection leave no pending waiter', async () => {
  const { activity, disconnect } = setup();
  await assert.rejects(activity.to('javascript:alert(1)'), /текущего приложения/);
  await assert.rejects(activity.to('https://other.example/cart'), /текущего приложения/);
  assert.equal(activity.getSnapshot(), false);
  const pending = activity.to('/checkout').catch((error) => error);
  disconnect();
  assert.ok(isRuntimeInterruption(await pending));
  assert.equal(activity.getSnapshot(), false);
  await assert.rejects(activity.to('/checkout'), /browser host/);
  const fail = new Error('router unavailable');
  activity.connect({
    currentUrl: () => 'http://localhost/cart',
    navigate: () => {
      throw fail;
    },
  });
  await assert.rejects(activity.to('/checkout'), (error) => error === fail);
  assert.equal(activity.getSnapshot(), false);
});

test('replacing navigation is an interrupted core operation, not a reported failure', async () => {
  const { activity, requests } = setup();
  const first = executeRuntimeOperation({
    guard: null,
    source: { operation: 'action', owner: { kind: 'route', id: 'cart' }, participant: { kind: 'runtime' } },
    operation: () => activity.to('/first'),
  });
  const next = activity.to('/second');
  assert.equal((await first).type, 'interrupted');
  activity.enterPage('second').ready();
  activity.transportSettled(requests[1][0]);
  await next;
});

test('Next application DI supplies the same owner; application disposal cancels pending navigation', async () => {
  const app = await startApplication(() => new Application());
  const activity = getApplicationRuntime(app).getNavigation();
  assert.equal(app.getDependency(NextNavigateServiceInterface), activity);
  activity.connect({ currentUrl: () => 'http://localhost/cart', navigate: () => {} });
  const pending = app
    .getDependency(NextNavigateServiceInterface)
    .to('/checkout')
    .catch((error) => error);
  await app.dispose();
  assert.ok(isRuntimeInterruption(await pending));
  assert.equal(activity.getSnapshot(), false);
});
