import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Inject } from '../../../../core/di/injection/decorators';
import { Provider, type ProviderRuntimeContextInterface } from '../../../../core/runtime/provider/provider';
import { WidgetPreloaderInterface } from '../../../../core/widget/service/widget-preloader';
import { WidgetRuntimeRegistry } from '../../../../core/widget/runtime/widget-runtime-registry';
import { Widget, WidgetDefinition } from '../../../widget/declaration/widget';
import { NotificationServiceInterface } from '../../../../core/features/notification/contract/notification-service';
import { NotificationRuntimeInterface } from '../../../../core/features/notification/runtime/notification-runtime';
import { UserRequestServiceInterface } from '../../../../core/features/user-request/contract/user-request-service';
import { UserRequestRuntimeInterface } from '../../../../core/features/user-request/runtime/user-request-runtime';
import {
  NotificationFeature,
  NotificationPresentation,
  UserRequestFeature,
  UserRequestPresentation,
} from '../../../entry/client';
import type { ApplicationConfiguratorInterface } from '../../config/application-configurator';
import { Application } from './application';
import { Router } from '../../../router/declaration/router';
import { Route } from '../../../router/declaration/route';
import { Module } from '../../../module/declaration/module';
import { ApplicationConfig } from '../../config/application-config';
import { ServerBridge } from '../../../router/bridge/route-bridge';
import {
  startRoutingApplication,
  type ApplicationFactory,
  type ApplicationFactoryContext,
} from '../../runtime/routing-application';

@Module({ view: () => null })
class TestModule {}

async function startApplication(factory: ApplicationFactory, context: ApplicationFactoryContext = {}) {
  return (await startRoutingApplication(factory, context, new ServerBridge('/'))).app;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

test('Next registers notification bindings and retains the configured feature token for its presentation layer', async () => {
  const feature = NotificationFeature.configure({
    presentation: NotificationPresentation.define((registry) => {
      registry.destructive(() => null);
    }),
  });
  class TestApplication extends Application {
    protected configure(config: ApplicationConfiguratorInterface): void {
      config.router(new Router({ routes: [new Route({ load: async () => ({ TestModule }) })] }));
      config.features([feature]);
    }
  }
  const app = await startApplication(() => new TestApplication({ routerBridge: new ServerBridge('/') }));
  try {
    const handle = app
      .getDependency(NotificationServiceInterface)
      .show({ status: 'destructive', description: 'Failure' });
    const runtime = app.getDependency(NotificationRuntimeInterface);
    assert.equal(runtime.getSnapshot().length, 1);
    assert.equal(runtime.getSnapshot()[0].description, 'Failure');
    handle.close();
    assert.equal(runtime.getSnapshot().length, 0);
  } finally {
    await app.dispose();
  }
});

test('Next registers user request bindings and resolves confirmation through the existing feature runtime', async () => {
  const feature = UserRequestFeature.configure({
    presentation: UserRequestPresentation.define((registry) => {
      registry.confirm(() => null);
    }),
  });
  class TestApplication extends Application {
    protected configure(config: ApplicationConfiguratorInterface): void {
      config.router(new Router({ routes: [new Route({ load: async () => ({ TestModule }) })] }));
      config.features([feature]);
    }
  }
  const app = await startApplication(() => new TestApplication({ routerBridge: new ServerBridge('/') }));
  try {
    const service = app.getDependency(UserRequestServiceInterface);
    const runtime = app.getDependency(UserRequestRuntimeInterface);
    const confirmed = service.confirm({ title: 'Cancel order' });
    const request = runtime.getSnapshot();
    assert.equal(request?.kind, 'confirm');
    runtime.apply(request!.id);
    assert.equal(await confirmed, true);
    assert.equal(runtime.getSnapshot(), null);

    const declined = service.confirm({ title: 'Keep order' });
    runtime.cancel(runtime.getSnapshot()!.id);
    assert.equal(await declined, false);
    assert.equal(runtime.getSnapshot(), null);
  } finally {
    await app.dispose();
  }
});

test('Next configuration retains an immutable copy of configured components', () => {
  const components = { fallback: 'Preparing page' };
  const config = new ApplicationConfig();
  config.components(components);
  components.fallback = 'Changed outside configuration';
  assert.equal(config.componentsValue.fallback, 'Preparing page');
  assert.equal(Object.isFrozen(config.componentsValue), true);
});

test('Next startup waits for application-provider preload and retains one widget independently of modules', async () => {
  const loading = deferred(),
    entered = deferred();
  let loads = 0,
    disposed = 0;
  @Provider()
  class WidgetProvider {
    async prepare() {
      loads++;
      entered.resolve();
      await loading.promise;
    }
    dispose() {
      disposed++;
    }
  }
  @Widget({ view: () => null, providers: [WidgetProvider] })
  class GlobalWidget extends WidgetDefinition {}
  @Provider()
  class StartupProvider {
    constructor(@Inject(WidgetPreloaderInterface) private readonly widgets: WidgetPreloaderInterface) {}
    prepare(context: ProviderRuntimeContextInterface) {
      return this.widgets.preload(context, GlobalWidget);
    }
    dispose() {}
  }
  class TestApplication extends Application {
    protected configure(config: ApplicationConfiguratorInterface): void {
      config.router(new Router({ routes: [new Route({ load: async () => ({ TestModule }) })] }));
      config.providers([StartupProvider]);
    }

    get widgetScope() {
      return this.getApplicationScope();
    }
  }
  const app = new TestApplication({ routerBridge: new ServerBridge('/') });
  let ready = false;
  const starting = startApplication(() => app).then((value) => {
    ready = true;
    return value;
  });
  await entered.promise;
  assert.equal(app.lifecycle.phase, 'initializing');
  assert.equal(ready, false);
  loading.resolve();
  await starting;
  const scope = app.widgetScope;
  const registry = scope.get(WidgetRuntimeRegistry);
  const runtime = registry.get({ ownerScope: scope, token: GlobalWidget });
  assert.equal(runtime?.getSnapshot().phase, 'ready');
  const first = registry.attach({ ownerScope: scope, token: GlobalWidget, props: {} });
  const second = registry.attach({ ownerScope: scope, token: GlobalWidget, props: {} });
  assert.equal(first.runtime, runtime);
  assert.equal(second.runtime, runtime);
  first.release();
  second.release();
  await Promise.resolve();
  assert.equal(runtime?.getSnapshot().phase, 'ready');
  assert.equal(loads, 1);
  await app.dispose();
  assert.equal(disposed, 1);
  assert.equal(runtime?.getSnapshot().phase, 'disposed');
});

test('Next failed startup releases an application provider before disposing the app', async () => {
  let cleaned = 0,
    disposed = 0;
  @Provider()
  class StartupProvider {
    initialize() {
      return () => {
        cleaned++;
      };
    }
    prepare() {
      throw new Error('preload failed');
    }
    dispose() {
      disposed++;
    }
  }
  class TestApplication extends Application {
    protected configure(config: ApplicationConfiguratorInterface): void {
      config.router(new Router({ routes: [new Route({ load: async () => ({ TestModule }) })] }));
      config.providers([StartupProvider]);
    }
  }
  const app = new TestApplication({ routerBridge: new ServerBridge('/') });
  await assert.rejects(
    startApplication(() => app),
    /preload failed/,
  );
  assert.equal(app.lifecycle.phase, 'disposed');
  assert.equal(cleaned, 1);
  assert.equal(disposed, 1);
});
