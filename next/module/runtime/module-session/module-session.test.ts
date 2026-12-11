import { Metadata } from '../../../../core/metadata/declaration/metadata';
import { MetadataServiceInterface } from '../../../../core/metadata/service/metadata-service';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Controller, type ControllerArgs, type WithPayload } from '../../../../core/controller/contract/controller';
import type { RuntimeContextInterface } from '../../../../core/runtime/context/runtime-context';
import { Injectable, Inject } from '../../../../core/di/injection/decorators';
import { UseBindings } from '../../../../core/di/composition/use-bindings';
import type { BindingRegistryInterface } from '../../../../core/di/binding/binding-registry';
import { Module } from '../../../../react/module/declaration/module';
import { Provider } from '../../../../core/runtime/provider/provider';
import { Application, getApplicationRuntime, startApplication } from '../../../application/lifecycle/application';
import { ClientModule } from '../client-module';
import { captureModuleSnapshot, createModuleRuntime, hydrateModuleSession } from './module-session';
import { NextNavigateServiceInterface } from '../../../router/service/navigate-service';

function fixture(hanging = false) {
  const calls = { loaders: 0, disposed: 0 };
  const events: string[] = [];
  abstract class CounterToken {
    abstract increment(): number;
  }
  abstract class ControllerToken {
    abstract loader(args: { readonly signal: AbortSignal }): Promise<{ initial: number }>;
    abstract increment(): number;
  }
  @Injectable()
  class Counter extends CounterToken {
    #value = 0;
    increment() {
      return ++this.#value;
    }
  }
  @Controller()
  class TestController extends ControllerToken {
    #private = 1;
    constructor(
      @Inject(CounterToken) private readonly counter: CounterToken,
      @Inject(MetadataServiceInterface) private readonly metadata: MetadataServiceInterface,
    ) {
      super();
    }
    async loader(args: { readonly signal: AbortSignal }) {
      events.push('loader');
      calls.loaders++;
      this.metadata.set.title('Loaded title');
      this.metadata.set.description('Loaded description');
      if (hanging)
        await new Promise((_resolve, reject) => {
          args.signal.addEventListener('abort', () => reject(new Error('loader aborted')), { once: true });
        });
      return { initial: this.#private };
    }
    increment() {
      return this.counter.increment();
    }
    dispose() {
      events.push('controller.dispose');
      calls.disposed++;
    }
  }
  class Bindings {
    register(registry: BindingRegistryInterface) {
      registry.bind(CounterToken).to(Counter).inSingletonScope();
      registry.bind(ControllerToken).to(TestController).inSingletonScope();
    }
  }
  @Provider()
  class TestProvider {
    initialize() {
      events.push('initialize');
      return () => {
        events.push('initialize.cleanup');
      };
    }
    prepare() {
      events.push('prepare');
      return () => {
        events.push('prepare.cleanup');
      };
    }
    activate() {
      events.push('activate');
      return () => {
        events.push('activate.cleanup');
      };
    }
    dispose() {
      events.push('provider.dispose');
    }
  }
  @Metadata({ title: 'Default title' })
  @UseBindings(Bindings)
  @Module({ view: () => null, providers: [TestProvider] })
  class TestModule {}
  return { calls, events, token: ControllerToken, exports: { TestModule } };
}

async function serverSnapshot(value: ReturnType<typeof fixture>) {
  const app = await startApplication(() => new Application());
  const session = createModuleRuntime(app, async () => value.exports, 'test-render');
  const params = { id: '42' };
  const props = { searchParams: { page: '2' } };
  await session.runtime.load(getApplicationRuntime(app).scope.createContext(session.abort.signal, { params, props }));
  session.runtime.commit();
  const snapshot = captureModuleSnapshot(session.runtime, { id: 'test-render', params, props });
  return { app, session, snapshot };
}

test('Next hydration and client actions pass complete contexts at the runtime boundary and isolate applications', async () => {
  const loaderContexts: RuntimeContextInterface[] = [];
  const actionContexts: RuntimeContextInterface[] = [];
  @Controller()
  class ContextController {
    async loader(context: ControllerArgs) {
      loaderContexts.push(context);
      return { initial: 1 };
    }
    async action(context: ControllerArgs<WithPayload<number>>) {
      actionContexts.push(context);
      return context.payload;
    }
  }
  class ContextBindings {
    register(registry: BindingRegistryInterface) {
      registry.bind(ContextController).toSelf().inSingletonScope();
    }
  }
  @UseBindings(ContextBindings)
  @Module({ view: () => null })
  class ContextModule {}
  const exports = { ContextModule };
  const [server, browser] = await Promise.all([
    startApplication(() => new Application()),
    startApplication(() => new Application()),
  ]);
  const serverScope = getApplicationRuntime(server).scope;
  const browserScope = getApplicationRuntime(browser).scope;
  const params = { id: '42' };
  const props = { searchParams: { page: '2' } };
  const serverContext = serverScope.createContext(new AbortController().signal);
  const browserContext = browserScope.createContext(new AbortController().signal);
  const assertCapabilities = (context: RuntimeContextInterface, expected: RuntimeContextInterface) => {
    assert.equal(context.app, expected.app);
    assert.equal(context.session, expected.session);
    assert.equal(context.store, expected.store);
    assert.equal(context.disposables, expected.disposables);
    assert.equal(Object.isFrozen(context), true);
  };
  class ApplicationValue {}
  let releaseClient: (() => void) | undefined;
  try {
    assert.notEqual(serverContext.session, browserContext.session);
    assert.notEqual(serverContext.store, browserContext.store);
    assert.notEqual(serverContext.disposables, browserContext.disposables);
    serverContext.store.set(ApplicationValue, new ApplicationValue());
    assert.equal(browserContext.store.has(ApplicationValue), false);
    const source = createModuleRuntime(server, async () => exports, 'context-boundary');
    await source.runtime.load(serverScope.createContext(source.abort.signal, { params, props }));
    source.runtime.commit();
    assert.equal(loaderContexts.length, 1);
    assertCapabilities(loaderContexts[0]!, serverContext);
    const snapshot = captureModuleSnapshot(source.runtime, { id: source.id, params, props });

    const restored = createModuleRuntime(browser, async () => exports, snapshot.id);
    const load = restored.runtime.load.bind(restored.runtime);
    const hydration = new AbortController();
    let hydrationCalls = 0;
    restored.runtime.load = (context, navigationOperation) => {
      hydrationCalls++;
      assertCapabilities(context, browserContext);
      assert.equal(context.signal, hydration.signal);
      assert.equal(context.params, params);
      assert.equal(context.props, props);
      return load(context, navigationOperation);
    };
    await hydrateModuleSession(restored, snapshot, hydration.signal);
    assert.equal(hydrationCalls, 1);
    assert.equal(loaderContexts.length, 1);
    await restored.runtime.revalidate();
    assertCapabilities(loaderContexts[1]!, browserContext);

    const client = new ClientModule(exports, snapshot);
    const lease = client.acquire(browser);
    releaseClient = lease.release;
    await lease.ready;
    const session = client.session;
    assert.ok(session);
    const action = session.runtime.action.bind(session.runtime);
    let actionCalls = 0;
    session.runtime.action = (token, payload, context) => {
      actionCalls++;
      assertCapabilities(context, browserContext);
      assert.equal(context.signal, session.abort.signal);
      assert.equal(context.params, params);
      assert.equal(context.props, props);
      return action(token, payload, context);
    };
    assert.equal(await client.action(ContextController, 7), 7);
    assert.equal(actionCalls, 1);
    assert.equal(actionContexts.length, 1);
    assertCapabilities(actionContexts[0]!, browserContext);
    await server.dispose();
    assert.equal(browser.lifecycle.phase, 'ready');
    assert.equal(session.abort.signal.aborted, false);
    assert.equal(await client.action(ContextController, 8), 8);
  } finally {
    releaseClient?.();
    await Promise.all([server.dispose(), browser.dispose()]);
  }
});

test('navigation outlives the source action/module and waits for the target preparation', async () => {
  abstract class NavigateControllerToken {
    abstract action(): Promise<void>;
  }
  @Controller()
  class NavigateController implements NavigateControllerToken {
    constructor(@Inject(NextNavigateServiceInterface) private readonly navigation: NextNavigateServiceInterface) {}
    async action() {
      await this.navigation.to('/target');
    }
  }
  class NavigateBindings {
    register(registry: BindingRegistryInterface) {
      registry.bind(NavigateControllerToken).to(NavigateController).inSingletonScope();
    }
  }
  @UseBindings(NavigateBindings)
  @Module({ view: () => null })
  class SourceModule {}
  const app = await startApplication(() => new Application());
  const activity = getApplicationRuntime(app).getNavigation();
  const requested = Promise.withResolvers<symbol>();
  activity.connect({ currentUrl: () => 'http://localhost/source', navigate: (id) => requested.resolve(id) });
  const source = createModuleRuntime(app, async () => ({ SourceModule }), 'navigation-source');
  const args = getApplicationRuntime(app).scope.createContext(source.abort.signal, { params: {}, props: {} });
  try {
    await source.runtime.load(args);
    source.runtime.commit();
    activity.enterPage(source.id).ready();
    const action = source.runtime.action(NavigateControllerToken, undefined, args);
    const id = await requested.promise;
    await source.dispose();
    assert.equal(await action, undefined);
    assert.equal(activity.getSnapshot(), true);
    const target = activity.enterPage('navigation-target');
    activity.transportSettled(id);
    assert.equal(activity.getSnapshot(), true);
    target.ready();
    assert.equal(activity.getSnapshot(), false);
  } finally {
    await source.dispose();
    await app.dispose();
  }
});

test('server load uses module bindings and transports data without tokens or instances', async () => {
  const value = fixture();
  const { app, session, snapshot } = await serverSnapshot(value);
  assert.equal(value.calls.loaders, 1);
  assert.equal(session.runtime.invoke(value.token, 'increment', []), 1);
  assert.deepEqual(JSON.parse(JSON.stringify(snapshot)).controllers[0].data, { initial: 1 });
  assert.equal(snapshot.params.id, '42');
  assert.deepEqual(snapshot.metadata, { title: 'Loaded title', description: 'Loaded description' });
  await app.dispose();
  await session.dispose();
  assert.equal(value.calls.disposed, 1);
});

test('hydration replays loader data once, keeps core lifecycle and private controller fields, then revalidates normally', async () => {
  const value = fixture();
  const { app, snapshot } = await serverSnapshot(value);
  const browser = await startApplication(() => new Application());
  const session = createModuleRuntime(browser, async () => value.exports, snapshot.id);
  await hydrateModuleSession(session, snapshot, new AbortController().signal);
  assert.equal(value.calls.loaders, 1);
  const metadata = session.runtime.getActiveModule().scope.get(MetadataServiceInterface);
  assert.equal(metadata.get.title(), 'Loaded title');
  metadata.reset.title();
  assert.equal(metadata.get.title(), 'Default title');
  assert.deepEqual(session.runtime.getLoaderData(value.token), { initial: 1 });
  assert.equal(session.runtime.invoke(value.token, 'increment', []), 1);
  await session.runtime.revalidate();
  assert.equal(value.calls.loaders, 2);
  await Promise.all([app.dispose(), browser.dispose()]);
  assert.equal(value.calls.disposed, 2);
});

test('StrictMode effect replay keeps one module alive and the final lease releases it exactly once', async () => {
  const value = fixture();
  const { app, snapshot } = await serverSnapshot(value);
  const browser = await startApplication(() => new Application());
  const client = new ClientModule(value.exports, snapshot);
  assert.deepEqual(client.getLoaderData(value.token), { initial: 1 });
  assert.throws(() => client.invoke(value.token, 'increment', []), /не готов/);
  const first = client.acquire(browser);
  first.release();
  const second = client.acquire(browser);
  assert.equal(first.ready, second.ready);
  await second.ready;
  assert.equal(client.invoke(value.token, 'increment', []), 1);
  assert.equal(value.calls.loaders, 1);
  second.release();
  second.release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(value.calls.disposed, 1);
  await Promise.all([app.dispose(), browser.dispose()]);
  assert.equal(value.calls.disposed, 2);
});

test('failed hydration releases its scope and rejects different server/client controller bindings', async () => {
  const value = fixture();
  const { app, snapshot } = await serverSnapshot(value);
  const browser = await startApplication(() => new Application());
  const session = createModuleRuntime(browser, async () => value.exports, snapshot.id);
  await assert.rejects(
    hydrateModuleSession(session, { ...snapshot, controllers: [] }, new AbortController().signal),
    /различаются/,
  );
  await session.dispose();
  assert.equal(value.calls.disposed, 1);
  await Promise.all([app.dispose(), browser.dispose()]);
  assert.equal(value.calls.disposed, 2);
});

test('provider hooks keep core ordering and every cleanup runs before the application scope is disposed', async () => {
  const value = fixture();
  const { app } = await serverSnapshot(value);
  for (const hook of ['loader', 'prepare', 'activate']) assert.ok(value.events.includes(hook));
  assert.ok(value.events.indexOf('initialize') < value.events.indexOf('loader'));
  assert.ok(value.events.indexOf('prepare') < value.events.indexOf('activate'));
  await app.dispose();
  for (const hook of [
    'initialize.cleanup',
    'prepare.cleanup',
    'activate.cleanup',
    'provider.dispose',
    'controller.dispose',
  ]) {
    assert.equal(value.events.filter((event) => event === hook).length, 1, hook);
  }
  assert.ok(value.events.indexOf('controller.dispose') < value.events.indexOf('provider.dispose'));
  assert.equal(app.lifecycle.phase, 'disposed');
});

test('application disposal is idempotent and prevents reentrant module activation during cleanup', async () => {
  const app = await startApplication(() => new Application());
  let cleaned = 0;
  getApplicationRuntime(app).retainModule({
    async dispose() {
      assert.equal(app.lifecycle.phase, 'ready');
      assert.throws(() => getApplicationRuntime(app).retainModule({ dispose: async () => {} }), /освобождении/);
      cleaned++;
    },
  });
  const first = app.dispose();
  assert.equal(first, app.dispose());
  await first;
  assert.equal(cleaned, 1);
  assert.equal(app.lifecycle.phase, 'disposed');
});

test('renderer access does not become part of the public application instance', async () => {
  const app = await startApplication(() => new Application());

  for (const member of ['contextScope', 'contextFeatures', 'retainModule']) {
    assert.equal(member in app, false, member);
  }

  assert.equal(getApplicationRuntime(app), getApplicationRuntime(app));
  assert.equal(getApplicationRuntime(app).getFeatures().getSnapshot().phase, 'ready');
  await app.dispose();
  assert.equal(app.lifecycle.phase, 'disposed');
});

test('application disposal aborts an outstanding module load and releases its controller', async () => {
  const value = fixture(true);
  const app = await startApplication(() => new Application());
  const session = createModuleRuntime(app, async () => value.exports, 'aborted-render');
  const loading = session.runtime.load(
    getApplicationRuntime(app).scope.createContext(session.abort.signal, { params: {}, props: {} }),
  );
  const rejected = assert.rejects(loading, /aborted|прервана/);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(value.calls.loaders, 1);
  await app.dispose();
  await rejected;
  assert.equal(session.abort.signal.aborted, true);
  assert.equal(value.calls.disposed, 1);
});
