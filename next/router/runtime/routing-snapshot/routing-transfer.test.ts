import { ApplicationRequestInterface } from '../../../application/runtime/application-request';

import 'reflect-metadata';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Controller, Inject, InjectCollector, Initializer, Provider, UseBindings } from '../../../../core';
import type { CollectorInterface } from '../../../../core/collection/runtime/collector';
import type { BindingRegistryInterface } from '../../../../core/di/binding/binding-registry';
import { ApplicationInitializerInterface } from '../../../../core/application/initializer/application-initializer';
import type { RuntimeContextInterface } from '../../../../core/runtime/context/runtime-context';
import { WidgetPreloaderInterface } from '../../../../core/widget/service/widget-preloader';
import { WidgetRuntimeRegistry } from '../../../../core/widget/runtime/widget-runtime-registry';
import type { WidgetRuntime } from '../../../../core/widget/runtime/widget-runtime';
import { getProviderScope, type ProviderRuntimeContextInterface } from '../../../../core/runtime/provider/provider';
import { MetadataServiceInterface } from '../../../../core/metadata/service/metadata-service';
import { SessionRuntimeStateInterface } from '../../../../core/application/session/session-runtime-state';
import { NavigateServiceInterface } from '../../../../core/router/service/navigate-service';
import { Route } from '../../../../core/router/declaration/route';
import { Router } from '../../../../core/router/declaration/router';
import { Application } from '../../../application/lifecycle/application';
import type { ApplicationConfiguratorInterface } from '../../../application/config/application-configurator';
import type { ApplicationFactory } from '../../../application/runtime/routing-application';
import { startRoutingApplication } from '../../../application/runtime/routing-application';
import { Module } from '../../../module/declaration/module';
import { Widget, WidgetDefinition } from '../../../widget/declaration/widget';
import { ServerBridge } from '../../bridge/route-bridge';
import { captureRoutingSnapshot } from './routing-snapshot';

class Probe {
  readonly collectors = new Map<string, CollectorInterface<string, { cursor: number }>>();
  readonly widgets = new Map<string, WidgetRuntime<object>>();
  readonly requests = new Map<string, number>();
  readonly creationOrder: string[] = [];
  sessionRequests = 0;
  initialPhase?: string;
  userKey!: abstract new (...args: never[]) => { id: string };

  constructor(
    readonly reverse: boolean,
    readonly userId: string,
  ) {}
}

class Source {
  constructor(readonly name: string) {}
}

abstract class ListController {
  abstract loader(): Promise<string[]>;
}

@Controller()
class List implements ListController {
  constructor(
    @InjectCollector('items') private readonly collector: CollectorInterface<string, { cursor: number }>,
    private readonly source: Source,
    private readonly probe: Probe,
    private readonly metadata: MetadataServiceInterface,
  ) {
    probe.collectors.set(source.name, collector);
    probe.creationOrder.push(source.name);
  }

  loader(): Promise<string[]> {
    return this.collector.execute(async (collection, state) => {
      const name = this.source.name;
      this.probe.requests.set(name, (this.probe.requests.get(name) ?? 0) + 1);
      const cursor = state.get('cursor') ?? 0;
      state.set('cursor', cursor + 1);
      if (name === 'module') this.metadata.set.title('Prepared collection');
      return collection.append([name + ':' + (cursor + 1)]);
    });
  }
}

const bindList = (registry: BindingRegistryInterface, name: string) => {
  registry.bind(Source).toConstantValue(new Source(name));
  registry.bind(ListController).to(List).inSingletonScope();
};

class ModuleBindings {
  register(registry: BindingRegistryInterface) {
    bindList(registry, 'module');
  }
}
class FirstWidgetBindings {
  register(registry: BindingRegistryInterface) {
    bindList(registry, 'first');
  }
}
class SecondWidgetBindings {
  register(registry: BindingRegistryInterface) {
    bindList(registry, 'second');
  }
}

@UseBindings(FirstWidgetBindings)
@Widget({ view: () => null })
class FirstWidget extends WidgetDefinition {}

@UseBindings(SecondWidgetBindings)
@Widget({ view: () => null })
class SecondWidget extends WidgetDefinition {}

@Provider()
class PreloadWidgets {
  constructor(
    @Inject(WidgetPreloaderInterface) private readonly preload: WidgetPreloaderInterface,
    @Inject(WidgetRuntimeRegistry) private readonly registry: WidgetRuntimeRegistry,
    private readonly probe: Probe,
  ) {}

  async prepare(context: ProviderRuntimeContextInterface) {
    const widgets = this.probe.reverse ? [SecondWidget, FirstWidget] : [FirstWidget, SecondWidget];
    const releases: (() => void | Promise<void>)[] = [];
    try {
      for (const token of widgets) {
        const release = await this.preload.preload(context, token);
        if (release) releases.push(release);
        const runtime = this.registry.get({ ownerScope: getProviderScope(context), token });
        assert.ok(runtime);
        this.probe.widgets.set(token === FirstWidget ? 'first' : 'second', runtime);
      }
    } catch (error) {
      for (const release of releases.reverse()) await release();
      throw error;
    }
    return async () => {
      for (const release of releases.reverse()) await release();
    };
  }

  dispose() {}
}

@UseBindings(ModuleBindings)
@Module({ view: () => null, providers: [PreloadWidgets] })
class ListModule {}

@Initializer()
class PrepareUser extends ApplicationInitializerInterface {
  constructor(private readonly probe: Probe) {
    super();
  }

  execute(context: RuntimeContextInterface): void {
    this.probe.initialPhase = context.session.phase;
    if (!context.store.has(this.probe.userKey)) {
      this.probe.sessionRequests++;
      context.store.set(this.probe.userKey, { id: this.probe.userId });
    }
    context.session.setAuthenticated();
  }
}

abstract class IndexRoute {}

function factory(reverse = false, userId = 'server-user'): ApplicationFactory {
  return (context) => {
    // Different constructor objects in the two applications, with one build identity.
    class CurrentUser {
      id!: string;
    }
    const probe = new Probe(reverse, userId);
    probe.userKey = CurrentUser;
    class Bindings {
      register(registry: BindingRegistryInterface) {
        registry.bind(Probe).toConstantValue(probe);
      }
    }
    @UseBindings(Bindings)
    class TestApplication extends Application {
      protected configure(config: ApplicationConfiguratorInterface) {
        config.initializers([PrepareUser]);
        config.router(new Router({ routes: [new Route({ token: IndexRoute, load: async () => ({ ListModule }) })] }));
      }
    }
    return new TestApplication({ routerBridge: context!.routerBridge! });
  };
}

test('JSON restores a store, session, metadata and three collectors across module/widget owners in another creation order', async () => {
  const server = await startRoutingApplication(factory(), {}, new ServerBridge('/'));
  const original = server.app.getDependency(Probe);
  assert.deepEqual(
    [...original.requests],
    [
      ['module', 1],
      ['first', 1],
      ['second', 1],
    ],
  );
  const serialized = JSON.stringify(captureRoutingSnapshot(server.app, '/'));
  const snapshot = JSON.parse(serialized);
  assert.equal(
    snapshot.transfer.entries.filter((entry: { address: string[] }) => entry.address.includes('collector')).length,
    3,
  );
  await server.dispose();

  const browser = await startRoutingApplication(
    factory(true, 'must-not-load'),
    { snapshot: snapshot.states },
    new ServerBridge('/'),
    snapshot,
  );
  try {
    const probe = browser.app.getDependency(Probe);
    assert.notEqual(probe.userKey, original.userKey);
    assert.equal(probe.sessionRequests, 0);
    assert.equal(probe.initialPhase, 'authenticated');
    assert.equal(browser.app.getDependency(SessionRuntimeStateInterface).phase, 'authenticated');
    assert.deepEqual([...probe.requests], []);
    assert.deepEqual(
      probe.creationOrder.filter((name) => name !== 'module'),
      ['second', 'first'],
    );
    const context = browser.app.routingRuntime.getActiveRouteRuntimes()[0]!.getModuleRuntime().getActiveModule();
    assert.deepEqual(context.scope.createContext(new AbortController().signal).store.get(probe.userKey), {
      id: 'server-user',
    });
    assert.equal(context.scope.get(MetadataServiceInterface).get.title(), 'Prepared collection');
    for (const collector of probe.collectors.values()) assert.equal(collector.state.get('cursor'), 1);

    await browser.app.getDependency(NavigateServiceInterface).query({ page: 'next' }, { revalidate: true });
    for (const name of ['first', 'second']) await probe.widgets.get(name)!.revalidate();
    for (const [name, collector] of probe.collectors) {
      assert.equal(collector.state.get('cursor'), 2, name);
      assert.equal(probe.requests.get(name), 1, name);
    }
    const moduleData = browser.app.routingRuntime
      .getActiveRouteRuntimes()[0]!
      .getModuleRuntime()
      .getLoaderData(ListController);
    assert.deepEqual(moduleData, ['module:1', 'module:2']);
    for (const name of ['first', 'second']) {
      assert.deepEqual(probe.widgets.get(name)!.getLoaderData(ListController), [name + ':1', name + ':2']);
    }
  } finally {
    await browser.dispose();
  }
});

test('parallel SSR applications keep their store and collector payloads isolated', async () => {
  const [first, second] = await Promise.all([
    startRoutingApplication(factory(false, 'alice'), {}, new ServerBridge('/')),
    startRoutingApplication(factory(true, 'bob'), {}, new ServerBridge('/')),
  ]);
  try {
    const a = JSON.stringify(captureRoutingSnapshot(first.app, '/').transfer);
    const b = JSON.stringify(captureRoutingSnapshot(second.app, '/').transfer);
    assert.ok(a.includes('alice'));
    assert.ok(!a.includes('bob'));
    assert.ok(b.includes('bob'));
    assert.ok(!b.includes('alice'));
  } finally {
    await Promise.all([first.dispose(), second.dispose()]);
  }
});


test('SSR request headers are scoped to each application and never enter transfer', async () => {
  const [first, second] = await Promise.all([
    startRoutingApplication(factory(), { request: { headers: { cookie: 'alice-secret' } } }, new ServerBridge('/')),
    startRoutingApplication(factory(), { request: { headers: { cookie: 'bob-secret' } } }, new ServerBridge('/')),
  ]);
  try {
    assert.equal(first.app.getDependency(ApplicationRequestInterface).headers.cookie, 'alice-secret');
    assert.equal(second.app.getDependency(ApplicationRequestInterface).headers.cookie, 'bob-secret');
    const snapshot = captureRoutingSnapshot(first.app, '/');
    assert.equal(JSON.stringify(snapshot).includes('alice-secret'), false);
    const restored = await startRoutingApplication(factory(), { snapshot: snapshot.states }, new ServerBridge('/'), snapshot);
    try {
      assert.deepEqual(restored.app.getDependency(ApplicationRequestInterface).headers, {});
    } finally { await restored.dispose(); }
  } finally { await Promise.all([first.dispose(), second.dispose()]); }
});
