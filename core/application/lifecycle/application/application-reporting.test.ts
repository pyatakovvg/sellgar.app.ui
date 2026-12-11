import { Initializer } from '../../initializer/application-initializer';
import { Feature } from '../../feature/application-feature';
import { Metric } from '../../metric/declaration/metric';
import { Provider } from '../../../runtime/provider/provider';
import { DisposableRegistryInterface } from '../../disposable/disposable-registry';
import { SessionRuntimeStateInterface } from '../../session/session-runtime-state';
import type { RuntimeContextInterface } from '../../../runtime/context/runtime-context';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BindingModuleInterface } from '../../../di/binding/binding-module';
import {
  ApplicationReporterInterface,
  type ApplicationReport,
  type ApplicationReportHandlerInterface,
} from '../../reporting/application-report';
import { ApplicationStoreInterface } from '../../store/application-store';
import { LocationServiceInterface } from '../../../router/service/location-service';
import type { RouterBridgeInitializeContextInterface } from '../../../router/bridge/router-bridge';
import { RouteScope } from '../../../runtime/scope/kind/route-scope';
import { createModuleRuntimeDefinition } from '../../../module/contract/module-runtime-definition';
import { Reporter } from '../../reporting/reporter';
import type { BindingRegistryInterface } from '../../../di/binding/binding-registry';
import { UseBindings } from '../../../di/composition/use-bindings';
import { Inject } from '../../../di/injection/decorators';
import type { ModuleExportResolverInterface } from '../../../module/resolution/module-export-resolver';
import type { RouterBridgeInterface } from '../../../router/bridge/router-bridge';
import { segments } from '../../../router/declaration/address';
import { Route } from '../../../router/declaration/route';
import { Router } from '../../../router/declaration/router';
import { ApplicationConfig } from '../../config/application-config';
import type { ApplicationConfiguratorInterface } from '../../config/application-configurator';

import { Application } from './application.ts';

class TestRuntimeConfig {
  readonly endpoint = 'https://example.test';
}

class TestBindings implements BindingModuleInterface {
  register(registry: BindingRegistryInterface): void {
    registry.bind(TestRuntimeConfig).toConstantValue(new TestRuntimeConfig());
  }
}

@UseBindings(TestBindings)
@Reporter()
class TestReporter implements ApplicationReportHandlerInterface {
  static initialize = vi.fn();
  static report = vi.fn();

  constructor(
    @Inject(TestRuntimeConfig)
    private readonly config: TestRuntimeConfig,
  ) {}

  initialize(context: RuntimeContextInterface): void | Promise<void> {
    return TestReporter.initialize(this.config, context);
  }

  report(report: ApplicationReport, context: RuntimeContextInterface): void {
    TestReporter.report(report, context);
  }
}

class TestModule {}

class TestApplication extends Application<null> {
  constructor(
    bridge: RouterBridgeInterface = {
      back: () => undefined,
      commit: () => undefined,
      dispose: () => undefined,
      initialize: () => undefined,
      runtimeRetention: 'release',
    },
  ) {
    super(bridge, new ApplicationConfig(), {
      resolve: () => createModuleRuntimeDefinition({ token: TestModule, presentation: null }),
    } satisfies ModuleExportResolverInterface<null>);
  }

  get scope() {
    return this.getApplicationScope();
  }

  protected configure(app: ApplicationConfiguratorInterface): void {
    app.router(
      new Router({
        routes: [new Route({ address: segments('test'), load: async () => ({}) })],
      }),
    );
  }
}

const createBridge = (initialState: unknown) => {
  let context: RouterBridgeInitializeContextInterface;
  const publish = (state: unknown) =>
    context.restore(
      {
        address: ['test'],
        nested: null,
        query: {},
        revalidate: true,
        state,
      },
      { blockersConfirmed: true },
    );
  const bridge: RouterBridgeInterface = {
    runtimeRetention: 'release',
    back: () => undefined,
    commit: () => undefined,
    dispose: () => undefined,
    initialize: async (value) => {
      context = value;
      await publish(initialState);
    },
  };
  return { bridge, publish };
};

describe('Application reporters', () => {
  it('releases an application when composition fails before its runtime context is bound', async () => {
    const failure = new Error('Application bindings failed');
    class FailingBindings implements BindingModuleInterface {
      register(): void {
        throw failure;
      }
    }
    @UseBindings(FailingBindings)
    class FailedApplication extends TestApplication {}
    const disposeBridge = vi.fn();
    const cleanup = vi.fn();
    const app = new FailedApplication({
      runtimeRetention: 'release',
      back() {},
      commit() {},
      initialize() {},
      dispose: disposeBridge,
    });
    expect(() => app.compose()).toThrow(failure);
    app.scope.get(DisposableRegistryInterface).add(cleanup);
    await expect(app.dispose()).resolves.toBeUndefined();
    expect(disposeBridge).toHaveBeenCalledOnce();
    expect(cleanup).toHaveBeenCalledOnce();
    expect(app.lifecycle.phase).toBe('disposed');
  });

  it('can dispose before composition without constructing context-dependent services', async () => {
    const app = new TestApplication();
    await expect(app.dispose()).resolves.toBeUndefined();
    expect(app.lifecycle.phase).toBe('disposed');
  });

  it('shares one application context across lifecycle participants without merging operation signals', async () => {
    const contexts = new Map<string, RuntimeContextInterface>();
    @Initializer()
    class InitializerProbe {
      execute(context: RuntimeContextInterface) {
        contexts.set('initializer', context);
      }
    }
    @Feature()
    class FeatureProbe {
      initialize(context: RuntimeContextInterface) {
        contexts.set('feature', context);
      }
    }
    @Metric()
    class MetricProbe {
      initialize(context: RuntimeContextInterface) {
        contexts.set('metric', context);
      }
      track() {}
    }
    @Provider()
    class ProviderProbe {
      initialize(context: RuntimeContextInterface) {
        contexts.set('provider', context);
      }
      dispose() {}
    }
    @Reporter()
    class ReporterProbe {
      initialize(context: RuntimeContextInterface) {
        contexts.set('reporter', context);
      }
      report() {}
    }
    class UnifiedApplication extends TestApplication {
      protected override configure(config: ApplicationConfiguratorInterface): void {
        super.configure(config);
        config.initializers([InitializerProbe]);
        config.features([FeatureProbe]);
        config.metrics([MetricProbe]);
        config.providers([ProviderProbe]);
      }
    }
    const app = new UnifiedApplication({
      runtimeRetention: 'release',
      back() {},
      commit() {},
      dispose() {},
      initialize(context) {
        contexts.set('bridge', context);
      },
    });
    app.reporter([ReporterProbe]);
    app.compose();
    await app.initialize();
    try {
      await vi.waitFor(() => expect(contexts.size).toBe(6));
      for (const context of contexts.values()) {
        expect(context.app).toBe(app);
        expect(context.session).toBe(app.scope.get(SessionRuntimeStateInterface));
        expect(context.store).toBe(app.scope.get(ApplicationStoreInterface));
        expect(context.disposables).toBe(app.scope.get(DisposableRegistryInterface));
        expect(Object.isFrozen(context)).toBe(true);
      }
      expect(contexts.get('metric')!.signal).not.toBe(contexts.get('reporter')!.signal);
    } finally {
      await app.dispose();
    }
    expect(contexts.get('reporter')!.signal.aborted).toBe(true);
  });

  beforeEach(() => {
    TestReporter.initialize.mockReset();
    TestReporter.report.mockReset();
  });

  it('provides the same application store to the bridge and reporter', async () => {
    const initialize = vi.fn<RouterBridgeInterface['initialize']>();
    const app = new TestApplication({
      runtimeRetention: 'release',
      back: () => undefined,
      commit: () => undefined,
      dispose: () => undefined,
      initialize,
    });
    app.reporter([TestReporter]);
    app.compose();
    await app.initialize();
    try {
      const reporterContext = TestReporter.initialize.mock.calls[0]![1] as RuntimeContextInterface;
      expect(initialize.mock.calls[0]![0].store).toBe(reporterContext.store);
    } finally {
      await app.dispose();
    }
  });

  it('initializes configured reporters with application dependencies during compose', async () => {
    const app = new TestApplication();
    const failure = new Error('Render failed');

    app.reporter([TestReporter]);
    app.compose();
    await app.initialize();

    expect(TestReporter.initialize).toHaveBeenCalledOnce();
    const context = TestReporter.initialize.mock.calls[0]![1] as RuntimeContextInterface;
    expect(TestReporter.initialize).toHaveBeenCalledWith(expect.any(TestRuntimeConfig), context);
    expect(context.app).toBe(app);
    expect(context.store).toBe(app.scope.get(ApplicationStoreInterface));
    expect(context.app.location).toBeNull();
    expect(context.signal.aborted).toBe(false);

    await app.failRender(failure);

    expect(TestReporter.report).toHaveBeenCalledWith(
      expect.objectContaining({
        disposition: 'application.failed',
        failure: expect.objectContaining({ cause: failure }),
      }),
      context,
    );

    await app.dispose();
    expect(context.signal.aborted).toBe(true);
  });

  it('shares the live application store with reporter initialization and delivery', async () => {
    const app = new TestApplication();
    app.reporter([TestReporter]);
    app.compose();
    await app.initialize();
    const context = TestReporter.initialize.mock.calls[0]![1] as RuntimeContextInterface;
    const store = app.scope.get(ApplicationStoreInterface);
    const reporter = app.scope.get(ApplicationReporterInterface);
    const observed: (TestRuntimeConfig | undefined)[] = [];
    TestReporter.report.mockImplementation((_report: ApplicationReport, current: RuntimeContextInterface) => {
      observed.push(current.store.get(TestRuntimeConfig));
    });

    try {
      expect(context.store).toBe(store);
      const first = new TestRuntimeConfig();
      store.set(TestRuntimeConfig, first);
      reporter.info({ event: 'store.first' });
      await vi.waitFor(() => expect(observed).toHaveLength(1));
      expect(observed[0]).toBe(first);

      const second = new TestRuntimeConfig();
      context.store.set(TestRuntimeConfig, second);
      expect(store.get(TestRuntimeConfig)).toBe(second);
      reporter.info({ event: 'store.second' });
      await vi.waitFor(() => expect(observed).toHaveLength(2));
      expect(observed[1]).toBe(second);

      context.store.clear();
      expect(store.has(TestRuntimeConfig)).toBe(false);
      reporter.info({ event: 'store.cleared' });
      await vi.waitFor(() => expect(observed).toHaveLength(3));
      expect(observed[2]).toBeUndefined();
    } finally {
      await app.dispose();
    }
  });

  it('exposes current root location and changes without leaking route-local state', async () => {
    const first = { selected: 'first' };
    const second = { selected: 'second' };
    const source = createBridge(first);
    const app = new TestApplication(source.bridge);
    app.reporter([TestReporter]);
    app.compose();
    await app.initialize();
    const context = TestReporter.initialize.mock.calls[0]![1] as RuntimeContextInterface;
    const listener = vi.fn();
    const unsubscribe = context.app.subscribeLocation(listener);
    const child = new RouteScope(app.scope, (registry) => {
      registry.bind(LocationServiceInterface).toConstantValue({
        location: { params: {}, state: { selected: 'staged' } },
        paramsToObject: vi.fn(),
        subscribe: vi.fn(() => () => undefined),
      });
    });
    try {
      const previousLocation = context.app.location;
      expect(previousLocation?.state).toBe(first);
      expect(child.get(LocationServiceInterface).location?.state).toEqual({ selected: 'staged' });
      await source.publish(second);
      expect(context.app.location?.state).toBe(second);
      expect(previousLocation?.state).toBe(first);
      expect(listener).toHaveBeenCalledExactlyOnceWith(context.app.location);
      app.scope.get(ApplicationReporterInterface).info({ event: 'location.changed' });
      await vi.waitFor(() =>
        expect(TestReporter.report).toHaveBeenCalledWith(
          expect.objectContaining({ event: 'location.changed' }),
          context,
        ),
      );
      unsubscribe();
      await source.publish(undefined);
      expect(context.app.location?.state).toBeUndefined();
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
      child.dispose();
      await app.dispose();
    }
  });

  it('keeps reporter contexts and location subscriptions isolated between applications', async () => {
    const firstSource = createBridge({ name: 'first' });
    const secondSource = createBridge({ name: 'second' });
    const first = new TestApplication(firstSource.bridge);
    const second = new TestApplication(secondSource.bridge);
    first.reporter([TestReporter]);
    second.reporter([TestReporter]);
    first.compose();
    second.compose();
    await Promise.all([first.initialize(), second.initialize()]);
    const contexts = TestReporter.initialize.mock.calls.map((call) => call[1] as RuntimeContextInterface);
    expect(contexts.map((context) => context.app)).toEqual([first, second]);
    expect(contexts[0]!.store).toBe(first.scope.get(ApplicationStoreInterface));
    expect(contexts[1]!.store).toBe(second.scope.get(ApplicationStoreInterface));
    expect(contexts[0]!.store).not.toBe(contexts[1]!.store);
    const firstValue = new TestRuntimeConfig();
    const secondValue = new TestRuntimeConfig();
    contexts[0]!.store.set(TestRuntimeConfig, firstValue);
    contexts[1]!.store.set(TestRuntimeConfig, secondValue);
    expect(contexts[0]!.store.get(TestRuntimeConfig)).toBe(firstValue);
    expect(contexts[1]!.store.get(TestRuntimeConfig)).toBe(secondValue);
    const listener = vi.fn();
    const unsubscribe = second.subscribeLocation(listener);
    try {
      await firstSource.publish({ name: 'updated' });
      expect(first.location?.state).toEqual({ name: 'updated' });
      expect(second.location?.state).toEqual({ name: 'second' });
      expect(listener).not.toHaveBeenCalled();
      expect(contexts[0]!.signal).not.toBe(contexts[1]!.signal);
    } finally {
      unsubscribe();
      await Promise.all([first.dispose(), second.dispose()]);
    }
  });

  it('delivers early reports with the application context after reporter initialization', async () => {
    const fallback = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const gate = Promise.withResolvers<void>();
    TestReporter.initialize.mockReturnValueOnce(gate.promise);
    const app = new TestApplication();
    app.reporter([TestReporter]);
    app.compose();
    app.scope.get(ApplicationReporterInterface).info({ event: 'early.report' });
    const initialization = app.initialize();
    try {
      await vi.waitFor(() => expect(TestReporter.initialize).toHaveBeenCalledOnce());
      expect(TestReporter.report).not.toHaveBeenCalled();
      gate.resolve();
      await initialization;
      const context = TestReporter.initialize.mock.calls[0]![1] as RuntimeContextInterface;
      await vi.waitFor(() =>
        expect(TestReporter.report).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ event: 'early.report' }),
          context,
        ),
      );
      expect(context.app).toBe(app);
      expect(fallback).toHaveBeenCalledOnce();
    } finally {
      gate.resolve();
      await initialization;
      await app.dispose();
      fallback.mockRestore();
    }
  });

  it('contains initialization failures and delivers cleanup reports with a readable context', async () => {
    const fallback = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failedReport = vi.fn();
    @Reporter()
    class FailedReporter implements ApplicationReportHandlerInterface {
      initialize(): void {
        throw new Error('Initialization failed');
      }
      report = failedReport;
    }
    const source = createBridge({ value: 'current' });
    const app = new TestApplication(source.bridge);
    app.reporter([FailedReporter, TestReporter]);
    app.compose();
    await app.initialize();
    const context = TestReporter.initialize.mock.calls[0]![1] as RuntimeContextInterface;
    const failure = new Error('Bridge cleanup failed');
    source.bridge.dispose = () => {
      throw failure;
    };
    try {
      await app.dispose();
      expect(failedReport).not.toHaveBeenCalled();
      expect(TestReporter.report).toHaveBeenCalledWith(
        expect.objectContaining({
          event: 'runtime.failure',
          failure: expect.objectContaining({ cause: failure }),
        }),
        context,
      );
      expect(context.signal.aborted).toBe(true);
      expect(context.app.location?.state).toEqual({ value: 'current' });
      expect(fallback).toHaveBeenCalledWith(expect.objectContaining({ operation: 'initialize' }));
    } finally {
      await app.dispose();
      fallback.mockRestore();
    }
  });

  it('rejects a reporter without the reporter declaration', () => {
    class UndeclaredReporter implements ApplicationReportHandlerInterface {
      report(): void {}
    }

    const app = new TestApplication();

    app.reporter([UndeclaredReporter]);

    expect(() => app.compose()).toThrow('Reporter class must be decorated with @Reporter().');
  });
});
