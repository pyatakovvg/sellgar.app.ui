import 'reflect-metadata';

import assert from 'node:assert/strict';
import React from 'react';
import { renderToString } from 'react-dom/server';
import { test } from 'node:test';
import { Application } from '../../../application/lifecycle/application';
import type { ApplicationFactoryContext, ApplicationFactory } from '../../../application/runtime/routing-application';
import type { ApplicationConfiguratorInterface } from '../../../application/config/application-configurator';
import { ApplicationStateInterface } from '../../../application/state/application-state';
import { Module } from '../../../module/declaration/module';
import { UseBindings } from '../../../../core/di/composition/use-bindings';
import { Controller, Initializer, Policy } from '../../../../core';
import type { BindingRegistryInterface } from '../../../../core/di/binding/binding-registry';
import { SessionRuntimeStateInterface } from '../../../../core/application/session/session-runtime-state';
import { ApplicationInitializerInterface } from '../../../../core/application/initializer/application-initializer';
import { RouteQueryServiceInterface } from '../../../../core/router/service/route-query-service';
import { NavigateServiceInterface } from '../../../../core/router/service/navigate-service';
import { PolicyInterface } from '../../../../core/policy/contract/policy';
import type { RouteRuntimeContextInterface } from '../../../../core/router/runtime/route-runtime-context';
import { Route } from '../../../../core/router/declaration/route';
import { Router } from '../../../../core/router/declaration/router';
import { segments, param } from '../../../../core/router/declaration/address';
import { BrowserBridge, ServerBridge } from '../../bridge/route-bridge';
import { startRoutingApplication } from '../../../application/runtime/routing-application';
import { captureRoutingSnapshot } from './routing-snapshot';

abstract class IndexRoute {}
abstract class ItemRoute {
  abstract readonly uuid: string;
}
abstract class LoginRoute {}
abstract class GroupRoute {}
abstract class DetailRoute {}
abstract class PrivateRoute {
  abstract readonly uuid: string;
}

class Probe {
  first = 0;
  second = 0;
  protected = 0;
  wait?: Promise<void>;
  onLoad?: () => void;
}
class ValueState extends ApplicationStateInterface<string> {
  static readonly key = 'value';
  static deserialize = (input: unknown) => String(input);
  constructor(private value: string) {
    super();
  }
  getSnapshot = () => this.value;
  subscribe = () => () => {};
  hydrate(value: string) {
    this.value = value;
  }
  serialize() {
    return this.value;
  }
}
abstract class FirstController {
  abstract loader(args: { readonly params: Readonly<Record<string, unknown>> }): Promise<unknown>;
}
abstract class SecondController {
  abstract loader(): Promise<unknown>;
}
@Controller()
class First implements FirstController {
  constructor(
    private readonly probe: Probe,
    private readonly query: RouteQueryServiceInterface,
    private readonly state: ValueState,
  ) {}
  async loader(args: Parameters<FirstController['loader']>[0]) {
    this.probe.first++;
    this.probe.onLoad?.();
    await this.probe.wait;
    if (args.params.uuid === 'error') throw new Error('loader-failed');
    return {
      uuid: args.params.uuid,
      query: this.query.current(),
      value: this.state.getSnapshot(),
      nonce: crypto.randomUUID(),
    };
  }
}
@Controller()
class Second implements SecondController {
  constructor(private readonly probe: Probe) {}
  async loader() {
    this.probe.second++;
    return { second: crypto.randomUUID() };
  }
}
class ItemBindings {
  register(registry: BindingRegistryInterface) {
    registry.bind(FirstController).to(First).inSingletonScope();
    registry.bind(SecondController).to(Second).inSingletonScope();
  }
}
@UseBindings(ItemBindings)
@Module({ view: () => React.createElement('p', null, 'ready route') })
class ItemModule {}
@Module({ view: () => React.createElement('p', null, 'sign-in route') })
class LoginModule {}

@Policy()
class Authenticated extends PolicyInterface<RouteRuntimeContextInterface> {
  execute(context: RouteRuntimeContextInterface) {
    return { type: context.session.phase === 'authenticated' ? ('pass' as const) : ('fail' as const) };
  }
}
@Policy()
class Anonymous extends PolicyInterface<RouteRuntimeContextInterface> {
  execute(context: RouteRuntimeContextInterface) {
    return { type: context.session.phase === 'authenticated' ? ('fail' as const) : ('pass' as const) };
  }
}
@Initializer()
class SessionInitializer extends ApplicationInitializerInterface {
  constructor(private readonly session: SessionRuntimeStateInterface) {
    super();
  }
  async execute() {
    this.session.setAnonymous();
  }
}

const factory =
  (name: string): ApplicationFactory =>
  (context?: ApplicationFactoryContext) => {
    class Bindings {
      register(registry: BindingRegistryInterface) {
        registry.bind(Probe).toConstantValue(new Probe());
        registry.bind(ValueState).toConstantValue(new ValueState(name));
      }
    }
    @UseBindings(Bindings)
    class TestApplication extends Application {
      protected configure(config: ApplicationConfiguratorInterface) {
        config.initializers([SessionInitializer]);
        config.states([ValueState]);
        config.components({ fallback: React.createElement('p', null, 'loading route') });
        config.router(
          new Router({
            routes: [
              new Route({ token: IndexRoute, load: async () => ({ ItemModule }) }),
              new Route({
                token: ItemRoute,
                address: segments('items', param('uuid')),
                load: async () => ({ ItemModule }),
              }),
              new Route({
                token: GroupRoute,
                address: segments('group'),
                load: async () => ({ ItemModule }),
                routing: [
                  new Router({
                    routes: [
                      new Route({
                        token: DetailRoute,
                        address: segments('details'),
                        load: async () => ({ ItemModule }),
                      }),
                    ],
                  }),
                ],
              }),
              new Route({
                token: LoginRoute,
                address: segments('sign-in'),
                canMatch: [Anonymous.configure().onFail(Router.redirectToSaved({ replace: true }))],
                load: async () => ({ LoginModule }),
              }),
              new Route({
                canMatch: [
                  Authenticated.configure().onFail(
                    Router.redirectTo(LoginRoute, { replace: true, saveCurrentLocation: true }),
                  ),
                ],
                routes: [
                  new Route({
                    token: PrivateRoute,
                    address: segments('private', param('uuid')),
                    load: async () => {
                      this.getDependency(Probe).protected++;
                      return { ItemModule };
                    },
                  }),
                ],
              }),
            ],
          }),
        );
      }
    }
    return new TestApplication({ routerBridge: context!.routerBridge! });
  };

test('SSR captures multiple controllers, current core query and request-owned state', async () => {
  const session = await startRoutingApplication(factory('server'), {}, new ServerBridge('/items/one?brand=nike'));
  try {
    const snapshot = captureRoutingSnapshot(session.app, '/items/one?brand=nike');
    assert.equal(snapshot.modules.length, 1);
    assert.equal(snapshot.modules[0]!.snapshot.controllers.length, 2);
    assert.deepEqual(snapshot.states, { value: 'server' });
    assert.deepEqual(snapshot.modules[0]!.snapshot.controllers[0]!.data, {
      uuid: 'one',
      query: { brand: 'nike' },
      value: 'server',
      nonce: (snapshot.modules[0]!.snapshot.controllers[0]!.data as { nonce: string }).nonce,
    });
  } finally {
    await session.dispose();
  }
});

test('hydration restores all initial results once; later query navigation uses actual core loaders', async () => {
  const server = await startRoutingApplication(factory('server'), {}, new ServerBridge('/items/one?brand=nike'));
  const snapshot = captureRoutingSnapshot(server.app, '/items/one?brand=nike');
  await server.dispose();
  const browser = await startRoutingApplication(
    factory('browser'),
    { snapshot: snapshot.states },
    new ServerBridge(snapshot.bootUrl),
    snapshot,
  );
  try {
    assert.deepEqual(
      captureRoutingSnapshot(browser.app, snapshot.bootUrl).modules[0]!.snapshot.controllers,
      snapshot.modules[0]!.snapshot.controllers,
    );
    const probe = browser.app.getDependency(Probe);
    assert.equal(probe.first, 0);
    assert.equal(probe.second, 0);
    await browser.app.getDependency(NavigateServiceInterface).query({ brand: 'apple' }, { revalidate: true });
    assert.equal(probe.first, 1);
    assert.equal(probe.second, 1);
    const data = captureRoutingSnapshot(browser.app, snapshot.bootUrl).modules[0]!.snapshot.controllers[0]!.data as {
      query: unknown;
      value: string;
    };
    assert.deepEqual(data.query, { brand: 'apple' });
    assert.equal(data.value, 'server');
  } finally {
    await browser.dispose();
  }
});

test('a policy runs without any Layout and restores the saved target after a session change', async () => {
  const bridge = new ServerBridge('/private/buyer?source=mail');
  const session = await startRoutingApplication(factory('session'), {}, bridge);
  try {
    assert.equal(bridge.url, '/sign-in');
    assert.equal(session.app.getDependency(Probe).protected, 0);
    const returned = new Promise<void>((resolve, reject) => {
      const unsubscribe = session.app.subscribeRouting(() => {
        if (bridge.url === '/private/buyer?source=mail') {
          unsubscribe();
          resolve();
        }
        if (session.app.routingSnapshot.decision) {
          unsubscribe();
          reject(new Error('Session refresh failed'));
        }
      });
    });
    session.app.getDependency(SessionRuntimeStateInterface).setAuthenticated();
    await returned;
    assert.equal(session.app.getDependency(Probe).protected, 1);
    assert.deepEqual(session.app.routingSnapshot.navigation?.root.query, { source: 'mail' });
  } finally {
    await session.dispose();
  }
});

test('SSR renders the policy-selected screen and hydration applies core navigation without a document redirect', async () => {
  const originalUrl = '/private/buyer?source=mail';
  const server = await startRoutingApplication(factory('server'), {}, new ServerBridge(originalUrl));
  let snapshot: ReturnType<typeof captureRoutingSnapshot>;
  try {
    const View = server.app.createView();
    assert.match(renderToString(React.createElement(View)), /sign-in route/);
    assert.equal(server.app.getDependency(Probe).protected, 0);
    snapshot = captureRoutingSnapshot(server.app, originalUrl);
  } finally {
    await server.dispose();
  }

  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const browser = Object.assign(new EventTarget(), {
    location: new URL(originalUrl, 'https://storefront.test'),
    history: {
      state: null as unknown,
      replaceState(state: unknown, _title: string, url?: string | URL | null) {
        this.state = state;
        if (url != null) browser.location = new URL(url, browser.location);
      },
      pushState(state: unknown, title: string, url?: string | URL | null) {
        this.replaceState(state, title, url);
      },
    },
  });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: browser });
  let session: Awaited<ReturnType<typeof startRoutingApplication>> | undefined;
  try {
    const bridge = new BrowserBridge(snapshot.bootUrl);
    session = await startRoutingApplication(
      factory('browser'),
      { snapshot: snapshot.states },
      bridge,
      snapshot,
    );
    assert.equal(browser.location.pathname + browser.location.search, originalUrl);
    // The Next hydration shell writes its original canonical URL before the adapter mounts.
    browser.history.replaceState(null, '', originalUrl);
    bridge.mount();
    assert.equal(browser.location.pathname + browser.location.search, '/sign-in');
    assert.equal(session.app.getDependency(Probe).protected, 0);
    const returned = Promise.withResolvers<void>();
    const unsubscribe = session.app.subscribeRouting(() => {
      if (browser.location.pathname + browser.location.search === originalUrl) returned.resolve();
    });
    const timer = setTimeout(() => returned.reject(new Error('Core did not restore the saved URL')), 3000);
    try {
      session.app.getDependency(SessionRuntimeStateInterface).setAuthenticated();
      await returned.promise;
      assert.equal(session.app.getDependency(Probe).protected, 1);
      assert.deepEqual(session.app.routingSnapshot.navigation?.root.query, { source: 'mail' });
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  } finally {
    await session?.dispose();
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});

test('concurrent requests have isolated application scopes and disposal', async () => {
  const [left, right] = await Promise.all(
    ['left', 'right'].map((value) => startRoutingApplication(factory(value), {}, new ServerBridge('/items/' + value))),
  );
  try {
    assert.notEqual(left.app.getDependency(Probe), right.app.getDependency(Probe));
    assert.equal(left.app.getDependency(ValueState).getSnapshot(), 'left');
    assert.equal(right.app.getDependency(ValueState).getSnapshot(), 'right');
    await left.dispose();
    await right.app.getDependency(NavigateServiceInterface).to(ItemRoute, { params: { uuid: 'other' } });
    assert.equal(right.app.getDependency(Probe).first, 2);
  } finally {
    await Promise.all([left.dispose(), right.dispose()]);
  }
});

test('an unmatched route remains missing and a loader exception remains an exception', async () => {
  const missing = await startRoutingApplication(factory('missing'), {}, new ServerBridge('/missing'));
  try {
    assert.equal(captureRoutingSnapshot(missing.app, '/missing').modules.length, 0);
    assert.ok(missing.app.routingSnapshot.decision);
  } finally {
    await missing.dispose();
  }
  await assert.rejects(async () => {
    const session = await startRoutingApplication(factory('error'), {}, new ServerBridge('/items/error'));
    try {
      captureRoutingSnapshot(session.app, '/items/error');
    } finally {
      await session.dispose();
    }
  }, /loader-failed/);
});

test('the copied React renderer shows its route fallback during a real core loader transition', async () => {
  const session = await startRoutingApplication(factory('render'), {}, new ServerBridge('/items/one'));
  const started = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  try {
    const View = session.app.createView();
    assert.match(renderToString(React.createElement(View)), /ready route/);
    const probe = session.app.getDependency(Probe);
    probe.wait = gate.promise;
    probe.onLoad = () => started.resolve();
    const changing = session.app.getDependency(NavigateServiceInterface).to(ItemRoute, { params: { uuid: 'two' } });
    await started.promise;
    const pending = renderToString(React.createElement(View));
    assert.match(pending, /loading route/);
    assert.doesNotMatch(pending, /ready route/);
    gate.resolve();
    await changing;
    assert.match(renderToString(React.createElement(View)), /ready route/);
  } finally {
    gate.resolve();
    await session.dispose();
  }
});

test('initial snapshots replay both the root and the nested core router without repeating loaders', async () => {
  const server = await startRoutingApplication(factory('nested'), {}, new ServerBridge('/group#details'));
  const snapshot = captureRoutingSnapshot(server.app, '/group#details');
  await server.dispose();
  assert.equal(snapshot.modules.length, 2);
  const restored = await startRoutingApplication(
    factory('restored'),
    { snapshot: snapshot.states },
    new ServerBridge(snapshot.bootUrl),
    snapshot,
  );
  try {
    assert.equal(restored.app.getDependency(Probe).first, 0);
    assert.equal(restored.app.getDependency(Probe).second, 0);
    assert.deepEqual(captureRoutingSnapshot(restored.app, snapshot.bootUrl).modules, snapshot.modules);
  } finally {
    await restored.dispose();
  }
});

test('a typed link to the index route stays in the same core application and preserves query', async () => {
  const bridge = new ServerBridge('/items/one');
  const session = await startRoutingApplication(factory('index'), {}, bridge);
  try {
    const probe = session.app.getDependency(Probe);
    await session.app.getDependency(NavigateServiceInterface).to(IndexRoute, { query: { category: 'books' } });
    assert.equal(bridge.url, '/?category=books');
    assert.equal(session.app.getDependency(Probe), probe);
    assert.equal(probe.first, 2);
    const snapshot = captureRoutingSnapshot(session.app, bridge.url);
    assert.equal(snapshot.modules[0]?.id, '0');
    assert.deepEqual(snapshot.modules[0]?.snapshot.params, {});
    assert.deepEqual((snapshot.modules[0]?.snapshot.controllers[0]?.data as { query: unknown }).query, {
      category: 'books',
    });
  } finally {
    await session.dispose();
  }
});
