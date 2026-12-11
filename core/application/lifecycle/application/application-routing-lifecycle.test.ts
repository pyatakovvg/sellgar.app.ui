import { afterEach, describe, expect, it, vi } from 'vitest';

import { ApplicationStoreInterface } from '../../store/application-store';
import { DisposableRegistryInterface } from '../../disposable/disposable-registry';
import { SessionRuntimeStateInterface } from '../../session/session-runtime-state';
import type { RuntimeContextInterface } from '../../../runtime/context/runtime-context';
import { createModuleRuntimeDefinition } from '../../../module/contract/module-runtime-definition';
import type { ModuleExportResolverInterface } from '../../../module/resolution/module-export-resolver';
import type { ControllerArgs, WithPayload } from '../../../controller/contract/controller';
import { createRuntimeExceptionSignal } from '../../../runtime/exception/runtime-exception';
import { RevalidateServiceInterface } from '../../../revalidate/contract/revalidate-service';
import { Controller } from '../../../controller/contract/controller';
import type { BindingModuleInterface } from '../../../di/binding/binding-module';
import type { BindingRegistryInterface } from '../../../di/binding/binding-registry';
import { UseBindings } from '../../../di/composition/use-bindings';
import { Inject } from '../../../di/injection/decorators';
import { Policy } from '../../../policy/contract/policy';
import type { PolicyResult } from '../../../policy/contract/policy-result';
import type {
  RouterBridgeCommitContextInterface,
  RouterBridgeInitializeContextInterface,
  RouterBridgeInterface,
  RouterBridgeLocationInterface,
  RouterBridgeRuntimeRetention,
} from '../../../router/bridge/router-bridge';
import { param, segments } from '../../../router/declaration/address';
import { getRouteDefinition, Route } from '../../../router/declaration/route';
import { Router } from '../../../router/declaration/router';
import type { NavigationState } from '../../../router/runtime/navigation-state';
import { RoutePolicyInterface } from '../../../router/runtime/route-policy';
import type { RouteRuntimeContextInterface } from '../../../router/runtime/route-runtime-context';
import type { RouteRuntime } from '../../../router/runtime/route-runtime';
import { createScopedNavigate, NavigateServiceInterface } from '../../../router/service/navigate-service';
import { RouteQueryServiceInterface } from '../../../router/service/route-query-service';
import { BackServiceInterface, type BackInterception } from '../../../router/service/back-service';
import { Provider, ProviderInterface } from '../../../runtime/provider/provider';
import { ApplicationConfig } from '../../config/application-config';
import type { ApplicationConfiguratorInterface } from '../../config/application-configurator';

import { Application } from './application.ts';

abstract class WorkspaceRoute {
  abstract readonly workspaceId: string;
}

abstract class FirstRoute {}
abstract class SecondRoute {}
abstract class OtherRoute {}
abstract class SlowRoute {}
abstract class BoundaryRoute {}
abstract class IndexParentRoute {}
abstract class IndexRoute {}
abstract class DefaultParentRoute {}
abstract class DefaultRoute {}
abstract class FirstAvailableParentRoute {}
abstract class DeniedRoute {}
abstract class AvailableRoute {}
abstract class RevalidationParentRoute {}
abstract class RevalidationLeafRoute {}
abstract class QueryModuleRoute {}
abstract class QueryFrameRoute {}
abstract class ParentScreenRoute {}
abstract class ChildScreenRoute {}
abstract class ProductsRoute {}
abstract class ProductRoute {
  abstract readonly productId: string;
}

abstract class NavigateActionControllerInterface {
  abstract action(): Promise<void>;
}

abstract class BackControllerInterface {
  abstract readonly handled: number;
  abstract enabled: boolean;
}

@Controller()
class BackController implements BackControllerInterface {
  enabled = false;
  handled = 0;
  private readonly interception: BackInterception;

  constructor(@Inject(BackServiceInterface) back: BackServiceInterface) {
    this.interception = back.intercept(
      () => this.enabled,
      () => {
        this.handled += 1;
      },
    );
  }

  dispose(): void {
    this.interception.dispose();
  }
}

@Controller()
class NavigateActionController implements NavigateActionControllerInterface {
  constructor(
    @Inject(NavigateServiceInterface)
    private readonly navigate: NavigateServiceInterface,
  ) {}

  action(): Promise<void> {
    return this.navigate.to(SecondRoute);
  }
}

class TestBindings implements BindingModuleInterface {
  register(registry: BindingRegistryInterface): void {
    registry.bind(BackControllerInterface).to(BackController);
    registry.bind(NavigateActionControllerInterface).to(NavigateActionController);
  }
}

@UseBindings(TestBindings)
class TestModule {}

@Provider()
class RevalidationProvider implements ProviderInterface {
  static revalidations = 0;

  revalidate(): void {
    RevalidationProvider.revalidations += 1;
  }

  dispose(): void {}
}

interface Deferred<TValue> {
  readonly promise: Promise<TValue>;
  reject(reason?: unknown): void;
  resolve(value: TValue): void;
}

class TestModuleExportResolver implements ModuleExportResolverInterface<null> {
  resolve(moduleExports: Readonly<Record<string, unknown>>) {
    const token = (moduleExports['module'] as typeof TestModule | undefined) ?? TestModule;

    return createModuleRuntimeDefinition({ presentation: null, token });
  }
}

type InitialNavigation = (navigate: NavigateServiceInterface) => Promise<void>;

class TestRouterBridge implements RouterBridgeInterface {
  readonly runtimeRetention: RouterBridgeRuntimeRetention;
  private context: RouterBridgeInitializeContextInterface | null = null;
  lastBackResult: boolean | null = null;

  constructor(
    private readonly initialNavigation: InitialNavigation,
    runtimeRetention: RouterBridgeRuntimeRetention,
  ) {
    this.runtimeRetention = runtimeRetention;
  }

  async back(): Promise<void> {
    this.lastBackResult = (await this.context?.back()) ?? false;
  }

  confirm(location: RouterBridgeLocationInterface, signal: AbortSignal): Promise<boolean> {
    if (!this.context) throw new Error('Router bridge не инициализирован.');

    return this.context.confirm(location, signal);
  }

  async initialize(context: RouterBridgeInitializeContextInterface): Promise<void> {
    this.context = context;
    await this.initialNavigation(context.navigate);
  }

  commit(_navigation: NavigationState, _context: RouterBridgeCommitContextInterface): void {}

  restore(location: RouterBridgeLocationInterface, blockersConfirmed: boolean): Promise<boolean> {
    if (!this.context) throw new Error('Router bridge не инициализирован.');

    return this.context.restore(location, { blockersConfirmed });
  }

  dispose(): void {}
}

class TestApplication extends Application<null> {
  readonly bridge: TestRouterBridge;

  constructor(
    private readonly router: Router,
    initialNavigation: InitialNavigation,
    runtimeRetention: RouterBridgeRuntimeRetention,
  ) {
    const bridge = new TestRouterBridge(initialNavigation, runtimeRetention);

    super(bridge, new ApplicationConfig(), new TestModuleExportResolver());
    this.bridge = bridge;
  }

  get navigate(): NavigateServiceInterface {
    return this.getApplicationScope().get(NavigateServiceInterface);
  }

  get activeRoutes(): readonly RouteRuntime<null>[] {
    return this.getRouterRuntime().getActiveRouteRuntimes();
  }

  get pendingRoutes(): readonly RouteRuntime<null>[] {
    return this.getRouterRuntime().getPendingRouteRuntimes();
  }

  get routerPhase(): string {
    return this.getRouterRuntime().getSnapshot().phase;
  }

  get routerSnapshot() {
    return this.getRouterRuntime().getSnapshot();
  }

  get routerRuntime() {
    return this.getRouterRuntime();
  }

  get runtimeEntries() {
    return this.getRouterRuntimeEntries();
  }

  get historyEntries() {
    return this.getRouterHistoryEntries();
  }

  protected configure(app: ApplicationConfiguratorInterface): void {
    app.router(this.router);
  }
}

@Policy()
class DenyPolicy extends RoutePolicyInterface {
  execute(_context: RouteRuntimeContextInterface): PolicyResult {
    return { reason: 'test-denied', type: 'fail' };
  }
}

describe('Application routing lifecycle', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('rejects a duplicate Route class token during application composition', async () => {
    const router = new Router({
      routes: [createModuleRoute(FirstRoute, 'first'), createModuleRoute(FirstRoute, 'duplicate')],
    });
    const app = new TestApplication(router, async () => undefined);

    expect(() => app.compose()).toThrow('Route token зарегистрирован повторно: FirstRoute');

    await app.dispose();
  });

  it('allows a screen Route to own child screen Routes without an artificial index token', async () => {
    const router = new Router({
      routes: [
        new Route({
          address: segments('parent'),
          load: loadTestModule,
          routes: [createModuleRoute(ChildScreenRoute, 'child')],
          token: ParentScreenRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(ParentScreenRoute));
    const parentRuntime = app.activeRoutes[0]!;

    expect(app.activeRoutes).toEqual([parentRuntime]);

    await app.navigate.through(ParentScreenRoute).to(ChildScreenRoute);

    expect(app.activeRoutes[0]).toBe(parentRuntime);
    expect(app.activeRoutes).toHaveLength(2);

    await app.dispose();
  });

  it('retains a replaced sibling and restores it on Back without creating another runtime', async () => {
    const app = await createApplication(createBranchRouter(), (navigate) =>
      navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(FirstRoute),
    );
    const [workspaceRuntime, firstRuntime] = app.activeRoutes;

    await app.navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(SecondRoute);

    const [reusedWorkspaceRuntime, secondRuntime] = app.activeRoutes;

    expect(reusedWorkspaceRuntime).toBe(workspaceRuntime);
    expect(firstRuntime!.getSnapshot().phase).toBe('retained');
    expect(secondRuntime!.getSnapshot().phase).toBe('active');

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([workspaceRuntime, firstRuntime]);
    expect(firstRuntime!.getSnapshot().phase).toBe('active');
    expect(secondRuntime!.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('lets the focused Module consume Back before navigation history changes', async () => {
    const router = new Router({
      routes: [createModuleRoute(FirstRoute, 'first'), createModuleRoute(SecondRoute, 'second')],
    });
    const app = await createApplication(router, (navigate) => navigate.to(FirstRoute));

    await app.navigate.to(SecondRoute);

    const secondRuntime = app.activeRoutes[0]!;
    const controller = secondRuntime.getController(BackControllerInterface);

    controller.enabled = true;
    await app.navigate.back();

    expect(controller.handled).toBe(1);
    expect(app.activeRoutes).toEqual([secondRuntime]);
    expect(app.historyEntries).toHaveLength(2);
    expect(app.bridge.lastBackResult).toBe(true);

    controller.enabled = false;
    await app.navigate.back();

    expect(app.activeRoutes[0]).not.toBe(secondRuntime);
    expect(secondRuntime.getSnapshot().phase).toBe('disposed');
    expect(app.historyEntries).toHaveLength(1);

    await app.dispose();
  });

  it('does not invoke a retained Module Back interception', async () => {
    const router = new Router({
      routes: [createModuleRoute(FirstRoute, 'first'), createModuleRoute(SecondRoute, 'second')],
    });
    const app = await createApplication(router, (navigate) => navigate.to(FirstRoute));
    const firstRuntime = app.activeRoutes[0]!;
    const controller = firstRuntime.getController(BackControllerInterface);

    controller.enabled = true;
    await app.navigate.to(SecondRoute);
    await app.navigate.back();

    expect(controller.handled).toBe(0);
    expect(app.activeRoutes).toEqual([firstRuntime]);

    await app.dispose();
  });

  it('lets a bridge cancel a backward traversal consumed by the focused Module', async () => {
    const router = new Router({
      routes: [createModuleRoute(FirstRoute, 'first'), createModuleRoute(SecondRoute, 'second')],
    });
    const app = await createApplication(router, (navigate) => navigate.to(FirstRoute));
    const firstEntryId = app.historyEntries[0]!.key;

    await app.navigate.to(SecondRoute);

    const secondRuntime = app.activeRoutes[0]!;
    const controller = secondRuntime.getController(BackControllerInterface);
    const location = createBridgeLocation(['first'], firstEntryId);
    const signal = new AbortController().signal;

    controller.enabled = true;

    await expect(app.bridge.confirm(location, signal)).resolves.toBe(false);
    expect(controller.handled).toBe(1);
    expect(app.activeRoutes).toEqual([secondRuntime]);
    expect(app.historyEntries).toHaveLength(2);

    controller.enabled = false;

    await expect(app.bridge.confirm(location, signal)).resolves.toBe(true);
    await expect(app.bridge.restore(location, true)).resolves.toBe(true);
    expect(app.activeRoutes[0]).not.toBe(secondRuntime);
    expect(app.historyEntries).toHaveLength(1);

    await app.dispose();
  });

  it('settles an action that navigates its Module runtime into retained state', async () => {
    const router = new Router({
      routes: [createModuleRoute(FirstRoute, 'first'), createModuleRoute(SecondRoute, 'second')],
    });
    const app = await createApplication(router, (navigate) => navigate.to(FirstRoute));
    const firstRuntime = app.activeRoutes[0]!;

    await firstRuntime.action(NavigateActionControllerInterface, undefined);

    expect(firstRuntime.getSnapshot().phase).toBe('retained');
    expect(firstRuntime.getModuleRuntime().getActionState(NavigateActionControllerInterface)).toEqual({
      data: undefined,
      error: undefined,
      inProcess: false,
    });

    await app.navigate.back();

    expect(firstRuntime.getSnapshot().phase).toBe('active');
    expect(firstRuntime.getModuleRuntime().getActionState(NavigateActionControllerInterface).inProcess).toBe(false);

    await app.dispose();
  });

  it('restarts a released ModuleRuntime on Back when the renderer does not retain runtimes', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const firstLoad = vi.fn(loadTestModule);
    const secondLoad = vi.fn(loadTestModule);
    const router = new Router({
      routes: [
        new Route({ address: segments('first'), load: firstLoad, token: FirstRoute }),
        new Route({ address: segments('second'), load: secondLoad, token: SecondRoute }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(FirstRoute), 'release');
    const firstRuntime = app.activeRoutes[0]!;

    await app.navigate.to(SecondRoute);
    const secondRuntime = app.activeRoutes[0]!;

    expect(firstRuntime.getSnapshot().phase).toBe('disposed');

    await app.navigate.back();

    expect(app.activeRoutes[0]).not.toBe(firstRuntime);
    expect(app.activeRoutes[0]!.getSnapshot().phase).toBe('active');
    expect(secondRuntime.getSnapshot().phase).toBe('disposed');
    expect(firstLoad).toHaveBeenCalledTimes(2);
    expect(secondLoad).toHaveBeenCalledOnce();

    await app.dispose();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it.each(['release', 'retain'] as const)('cleans nested route branches once with %s retention', async (retention) => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = await createApplication(
      createBranchRouter(),
      (navigate) => navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(FirstRoute),
      retention,
    );
    const runtimes = app.activeRoutes;
    const disposals = runtimes.map((runtime) => vi.spyOn(runtime, 'dispose'));

    await app.navigate.to(OtherRoute, { replace: true });

    for (const runtime of runtimes) expect(runtime.getSnapshot().phase).toBe('disposed');
    for (const dispose of disposals) expect(dispose).toHaveBeenCalledOnce();

    await app.dispose();

    for (const dispose of disposals) expect(dispose).toHaveBeenCalledOnce();
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('keeps the active owner ModuleRuntime while a released frame is opened and closed', async () => {
    const moduleLoad = vi.fn(loadTestModule);
    const frameLoad = vi.fn(loadTestModule);
    const frameRouter = new Router({
      routes: [new Route({ address: segments('frame'), load: frameLoad, token: QueryFrameRoute })],
    });
    const router = new Router({
      routes: [
        new Route({
          address: segments('module'),
          load: moduleLoad,
          routing: [frameRouter],
          token: QueryModuleRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(QueryModuleRoute), 'release');
    const moduleRuntime = app.activeRoutes[0]!;

    await app.navigate.through(QueryModuleRoute).to(QueryFrameRoute);
    const frameRuntime = app.activeRoutes[1]!;

    expect(app.activeRoutes[0]).toBe(moduleRuntime);

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([moduleRuntime]);
    expect(moduleRuntime.getSnapshot().phase).toBe('active');
    expect(frameRuntime.getSnapshot().phase).toBe('disposed');
    expect(moduleLoad).toHaveBeenCalledOnce();
    expect(frameLoad).toHaveBeenCalledOnce();

    await app.dispose();
  });

  it('keeps parameterized activations under one Route identity and restores the previous params on Back', async () => {
    const app = await createApplication(createBranchRouter(), (navigate) =>
      navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(FirstRoute),
    );
    const [workspaceRuntime, firstRuntime] = app.activeRoutes;

    await app.navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-2' } }).to(SecondRoute);

    const nextWorkspaceRuntime = app.activeRoutes[0]!;

    expect(nextWorkspaceRuntime).not.toBe(workspaceRuntime);
    expect(workspaceRuntime!.getSnapshot().phase).toBe('retained');
    expect(firstRuntime!.getSnapshot().phase).toBe('retained');
    expect(nextWorkspaceRuntime.getParams()).toEqual({ workspaceId: 'workspace-2' });

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([workspaceRuntime, firstRuntime]);
    expect(workspaceRuntime!.getSnapshot().phase).toBe('active');
    expect(nextWorkspaceRuntime.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('reuses a retained activation on forward navigation and keeps chronological Back history', async () => {
    const firstLoad = vi.fn(loadTestModule);
    const secondLoad = vi.fn(loadTestModule);
    const router = new Router({
      routes: [
        new Route({ address: segments('first'), load: firstLoad, token: FirstRoute }),
        new Route({ address: segments('second'), load: secondLoad, token: SecondRoute }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(FirstRoute));
    const firstRuntime = app.activeRoutes[0]!;

    await app.navigate.to(SecondRoute);
    const secondRuntime = app.activeRoutes[0]!;
    await app.navigate.to(FirstRoute);

    expect(app.activeRoutes).toEqual([firstRuntime]);
    expect(firstLoad).toHaveBeenCalledOnce();
    expect(secondLoad).toHaveBeenCalledOnce();
    expect(app.runtimeEntries.map(({ key, phase }) => ({ key, phase }))).toEqual([
      { key: 'activation:1', phase: 'focused' },
      { key: 'activation:2', phase: 'retained' },
    ]);
    expect(app.historyEntries.map(({ activation, key, phase }) => ({ activation: activation.id, key, phase }))).toEqual(
      [
        { activation: 'activation:1', key: 'navigation:1', phase: 'retained' },
        { activation: 'activation:2', key: 'navigation:2', phase: 'retained' },
        { activation: 'activation:1', key: 'navigation:3', phase: 'focused' },
      ],
    );

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([secondRuntime]);
    expect(firstRuntime.getSnapshot().phase).toBe('retained');
    expect(app.runtimeEntries.map(({ key, phase }) => ({ key, phase }))).toEqual([
      { key: 'activation:1', phase: 'retained' },
      { key: 'activation:2', phase: 'focused' },
    ]);
    expect(app.historyEntries.map(({ activation, key, phase }) => ({ activation: activation.id, key, phase }))).toEqual(
      [
        { activation: 'activation:1', key: 'navigation:1', phase: 'retained' },
        { activation: 'activation:2', key: 'navigation:2', phase: 'focused' },
      ],
    );

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([firstRuntime]);
    expect(firstRuntime.getSnapshot().phase).toBe('active');
    expect(secondRuntime.getSnapshot().phase).toBe('disposed');
    expect(firstLoad).toHaveBeenCalledOnce();
    expect(secondLoad).toHaveBeenCalledOnce();
    expect(app.runtimeEntries.map(({ key, phase }) => ({ key, phase }))).toEqual([
      { key: 'activation:1', phase: 'focused' },
    ]);

    await app.dispose();
  });

  it('retains and restores a nested Router activation without reloading its owner or screen', async () => {
    const moduleLoad = vi.fn(loadTestModule);
    const frameLoad = vi.fn(loadTestModule);
    const frameRouter = new Router({
      routes: [new Route({ address: segments('frame'), load: frameLoad, token: QueryFrameRoute })],
    });
    const router = new Router({
      routes: [
        new Route({
          address: segments('module'),
          load: moduleLoad,
          routing: [frameRouter],
          token: QueryModuleRoute,
        }),
        createModuleRoute(OtherRoute, 'other'),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(QueryModuleRoute));
    const moduleRuntime = app.activeRoutes[0]!;

    await app.navigate.through(QueryModuleRoute).to(QueryFrameRoute);
    const frameRuntime = app.activeRoutes[1]!;
    await app.navigate.to(OtherRoute);

    expect(moduleRuntime.getSnapshot().phase).toBe('retained');
    expect(frameRuntime.getSnapshot().phase).toBe('retained');

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([moduleRuntime, frameRuntime]);
    expect(moduleRuntime.getSnapshot().phase).toBe('active');
    expect(frameRuntime.getSnapshot().phase).toBe('active');
    expect(moduleLoad).toHaveBeenCalledOnce();
    expect(frameLoad).toHaveBeenCalledOnce();

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([moduleRuntime]);
    expect(frameRuntime.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('closes an opened nested Router by removing its history entry and restoring its owner', async () => {
    const moduleLoad = vi.fn(loadTestModule);
    const frameLoad = vi.fn(loadTestModule);
    const frameRouter = new Router({
      routes: [new Route({ address: segments('frame'), load: frameLoad, token: QueryFrameRoute })],
    });
    const router = new Router({
      routes: [
        new Route({
          address: segments('module'),
          load: moduleLoad,
          routing: [frameRouter],
          token: QueryModuleRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(QueryModuleRoute));
    const moduleRuntime = app.activeRoutes[0]!;

    await app.navigate.through(QueryModuleRoute).to(QueryFrameRoute);
    const frameRuntime = app.activeRoutes[1]!;
    const frameNavigate = createScopedNavigate(app.navigate, frameRouter);

    await frameNavigate.close();

    expect(app.bridge.lastBackResult).toBeNull();
    expect(app.activeRoutes).toEqual([moduleRuntime]);
    expect(app.runtimeEntries).toHaveLength(1);
    expect(moduleRuntime.getSnapshot().phase).toBe('active');
    expect(frameRuntime.getSnapshot().phase).toBe('disposed');
    expect(moduleLoad).toHaveBeenCalledOnce();
    expect(frameLoad).toHaveBeenCalledOnce();

    await app.dispose();
  });

  it('closes a directly opened nested Router by replacing only its current history entry', async () => {
    const moduleLoad = vi.fn(loadTestModule);
    const frameLoad = vi.fn(loadTestModule);
    const frameRouter = new Router({
      routes: [new Route({ address: segments('frame'), load: frameLoad, token: QueryFrameRoute })],
    });
    const router = new Router({
      routes: [
        new Route({
          address: segments('module'),
          load: moduleLoad,
          routing: [frameRouter],
          token: QueryModuleRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.through(QueryModuleRoute).to(QueryFrameRoute));
    const [moduleRuntime, frameRuntime] = app.activeRoutes;
    const frameNavigate = createScopedNavigate(app.navigate, frameRouter);

    await frameNavigate.close();

    expect(app.bridge.lastBackResult).toBeNull();
    expect(app.activeRoutes).toEqual([moduleRuntime]);
    expect(app.runtimeEntries).toHaveLength(1);
    expect(moduleRuntime!.getSnapshot().phase).toBe('active');
    expect(frameRuntime!.getSnapshot().phase).toBe('disposed');
    expect(moduleLoad).toHaveBeenCalledOnce();
    expect(frameLoad).toHaveBeenCalledOnce();

    await app.dispose();
  });

  it('replaces only the current history entry when navigation targets a different activation', async () => {
    const app = await createApplication(createBranchRouter(), (navigate) =>
      navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(FirstRoute),
    );
    const [workspaceRuntime, firstRuntime] = app.activeRoutes;

    await app.navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(SecondRoute);
    const secondRuntime = app.activeRoutes[1]!;
    await app.navigate.to(OtherRoute, { replace: true });

    expect(workspaceRuntime!.getSnapshot().phase).toBe('retained');
    expect(firstRuntime!.getSnapshot().phase).toBe('retained');
    expect(secondRuntime.getSnapshot().phase).toBe('disposed');
    expect(getRouteDefinition(app.activeRoutes[0]!.route).token).toBe(OtherRoute);

    const otherRuntime = app.activeRoutes[0]!;
    await app.navigate.back();

    expect(app.activeRoutes).toEqual([workspaceRuntime, firstRuntime]);
    expect(workspaceRuntime!.getSnapshot().phase).toBe('active');
    expect(firstRuntime!.getSnapshot().phase).toBe('active');
    expect(otherRuntime.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('restores the previous screen after replacing a parameterized screen activation', async () => {
    const router = new Router({
      routes: [
        createModuleRoute(ProductsRoute, 'products'),
        new Route({
          address: segments('products', param('productId')),
          load: loadTestModule,
          token: ProductRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(ProductsRoute));
    const productsRuntime = app.activeRoutes[0]!;

    await app.navigate.to(ProductRoute, { params: { productId: 'product-45' } });
    const product45Runtime = app.activeRoutes[0]!;
    await app.navigate.to(ProductRoute, {
      params: { productId: 'product-84' },
      replace: true,
    });
    const product84Runtime = app.activeRoutes[0]!;

    expect(productsRuntime.getSnapshot().phase).toBe('retained');
    expect(product45Runtime.getSnapshot().phase).toBe('disposed');
    expect(product84Runtime.getParams()).toEqual({ productId: 'product-84' });

    await app.navigate.back();

    expect(app.activeRoutes).toEqual([productsRuntime]);
    expect(productsRuntime.getSnapshot().phase).toBe('active');
    expect(product84Runtime.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('restarts the previous screen after replace when the renderer releases inactive runtimes', async () => {
    const productsLoad = vi.fn(loadTestModule);
    const productLoad = vi.fn(loadTestModule);
    const router = new Router({
      routes: [
        new Route({ address: segments('products'), load: productsLoad, token: ProductsRoute }),
        new Route({
          address: segments('products', param('productId')),
          load: productLoad,
          token: ProductRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(ProductsRoute), 'release');
    const initialProductsRuntime = app.activeRoutes[0]!;

    await app.navigate.to(ProductRoute, { params: { productId: 'product-45' } });
    await app.navigate.to(ProductRoute, {
      params: { productId: 'product-84' },
      replace: true,
    });
    const product84Runtime = app.activeRoutes[0]!;

    expect(initialProductsRuntime.getSnapshot().phase).toBe('disposed');

    await app.navigate.back();

    expect(getRouteDefinition(app.activeRoutes[0]!.route).token).toBe(ProductsRoute);
    expect(app.activeRoutes[0]).not.toBe(initialProductsRuntime);
    expect(product84Runtime.getSnapshot().phase).toBe('disposed');
    expect(productsLoad).toHaveBeenCalledTimes(2);
    expect(productLoad).toHaveBeenCalledTimes(2);

    await app.dispose();
  });

  it('does not add Back entries for repeated activation or query-only navigation', async () => {
    const app = await createApplication(createScopedQueryRouter(), (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const routes = app.activeRoutes;

    await app.navigate.through(QueryModuleRoute).to(QueryFrameRoute);
    await app.navigate.query({ page: 2 });
    await app.navigate.back();

    expect(app.bridge.lastBackResult).toBe(false);
    expect(app.activeRoutes).toEqual(routes);

    await app.dispose();
  });

  it('discards a superseded route after its late module load completes', async () => {
    const deferred = createDeferred<Record<string, unknown>>();
    const slowLoad = vi.fn(() => deferred.promise);
    const app = await createApplication(createBranchRouter(slowLoad), (navigate) =>
      navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(FirstRoute),
    );
    const committedRoutes = app.activeRoutes;

    const slowNavigation = app.navigate
      .through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } })
      .to(SlowRoute);

    await vi.waitFor(() => expect(slowLoad).toHaveBeenCalledOnce());
    const slowRuntime = app.pendingRoutes.at(-1)!;

    const replacementNavigation = app.navigate
      .through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } })
      .to(FirstRoute);

    deferred.resolve({ module: TestModule });
    await Promise.all([slowNavigation, replacementNavigation]);

    expect(app.activeRoutes).toEqual(committedRoutes);
    expect(slowRuntime.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('owns a Router policy boundary on the Router runtime', async () => {
    const router = new Router({
      canActivate: [DenyPolicy],
      routes: [createModuleRoute(BoundaryRoute, 'boundary')],
    });
    const app = await createApplication(router, (navigate) => navigate.to(BoundaryRoute));

    expect(app.routerPhase).toBe('forbidden');
    expect(app.activeRoutes).toHaveLength(0);

    await app.dispose();
  });

  it('exposes a failed Router boundary without disguising it as a Route failure', async () => {
    const error = new Error('Router policy failed.');
    vi.spyOn(globalThis.console, 'error').mockImplementation(() => undefined);
    const router = new Router({
      canActivate: [DenyPolicy.configure().onFail(Router.error(error))],
      routes: [createModuleRoute(BoundaryRoute, 'boundary')],
    });
    const app = await createApplication(router, (navigate) => navigate.to(BoundaryRoute));

    expect(app.routerSnapshot).toMatchObject({
      exception: {
        boundary: { disposition: 'router.activation-failed', owner: { kind: 'router' }, phase: 'failed' },
        cause: error,
        error,
        origin: { owner: { kind: 'router' }, participant: { kind: 'runtime' }, phase: 'policy' },
        recovery: {
          back: expect.any(Function),
          retry: expect.any(Function),
          root: expect.any(Function),
        },
      },
      phase: 'failed',
    });
    expect(app.routerSnapshot.exception?.recovery.close).toBeUndefined();

    await app.dispose();
  });

  it('owns a Route policy boundary on the denied Route runtime', async () => {
    const router = new Router({
      routes: [
        new Route({
          address: segments('boundary'),
          canActivate: [DenyPolicy],
          load: loadTestModule,
          token: BoundaryRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(BoundaryRoute));

    expect(app.routerPhase).toBe('active');
    expect(app.activeRoutes).toHaveLength(1);
    expect(app.activeRoutes[0]!.getSnapshot().phase).toBe('forbidden');

    await app.dispose();
  });

  it('owns a module activation failure on the loading Route runtime', async () => {
    const error = new Error('Module load failed.');
    vi.spyOn(globalThis.console, 'error').mockImplementation(() => undefined);
    const router = new Router({
      routes: [
        new Route({
          address: segments('boundary'),
          load: async () => Promise.reject(error),
          token: BoundaryRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(BoundaryRoute));

    expect(app.routerPhase).toBe('active');
    expect(app.activeRoutes).toHaveLength(1);
    expect(app.activeRoutes[0]!.getSnapshot()).toMatchObject({
      exception: {
        boundary: { disposition: 'route.activation-failed', phase: 'failed' },
        cause: error,
        error,
        origin: { phase: 'load-module' },
      },
      phase: 'failed',
    });

    await app.dispose();
  });

  it('retries a failed navigation boundary through its core recovery capability', async () => {
    const error = new Error('Module load failed once.');
    let attempts = 0;
    const router = new Router({
      routes: [
        new Route({
          address: segments('boundary'),
          load: async () => {
            attempts += 1;

            if (attempts === 1) throw error;

            return loadTestModule();
          },
          token: BoundaryRoute,
        }),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(BoundaryRoute));
    const exception = app.activeRoutes[0]!.getSnapshot().exception;

    expect(exception?.recovery.retry).toEqual(expect.any(Function));

    await exception?.recovery.retry?.();

    expect(attempts).toBe(2);
    expect(app.activeRoutes[0]!.getSnapshot()).toEqual({ exception: null, phase: 'active' });

    await app.dispose();
  });

  it('retries initial loaders without reconstructing prepared dependencies or the healthy parent', async () => {
    const fixture = createRecoveryFixture();
    fixture.state.loaderError = new Error('load failed');
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const [parent, leaf] = app.activeRoutes;
    const parentController = parent!.getModuleRuntime().getController(BackControllerInterface);
    const history = app.historyEntries;
    const exception = leaf!.getSnapshot().exception!;
    expect(fixture.state.loads).toBe(1);
    expect(fixture.state.created).toBe(1);
    fixture.state.loaderError = null;
    await exception.recovery.retry!();
    expect(app.activeRoutes[0]).toBe(parent);
    expect(app.activeRoutes[1]).toBe(leaf);
    expect(parent!.getModuleRuntime().getController(BackControllerInterface)).toBe(parentController);
    expect(leaf!.getModuleRuntime().getSnapshot().phase).toBe('active');
    expect(fixture.state.loads).toBe(2);
    expect(fixture.state.created).toBe(1);
    expect(fixture.state.events).toEqual(['initialize', 'prepare', 'activate']);
    expect(app.historyEntries).toEqual(history);
    await exception.recovery.retry!();
    expect(fixture.state.loads).toBe(2);
    await app.dispose();
    expect(fixture.state.disposed).toBe(1);
    expect(fixture.state.events.filter((event) => event === 'dispose')).toHaveLength(1);
  });

  it('preserves application capabilities and operation signals through retry, revalidation and retained return', async () => {
    const observed: { operation: string; context: RuntimeContextInterface; abortedAtInvocation: boolean }[] = [];
    const fixture = createRecoveryFixture((operation, context) => {
      observed.push({ operation, context, abortedAtInvocation: context.signal.aborted });
    });
    fixture.state.loaderError = new Error('initial loader failed');
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const pending = createDeferred<void>();
    try {
      const leaf = app.activeRoutes.at(-1)!;
      const module = leaf.getModuleRuntime();
      const controller = module.getController(fixture.Controller);
      const scope = module.getBoundaryModuleOrNull()!.scope;
      const session = scope.get(SessionRuntimeStateInterface);
      const store = scope.get(ApplicationStoreInterface);
      const disposables = scope.get(DisposableRegistryInterface);
      const loaders = () => observed.filter(({ operation }) => operation === 'loader');
      const actions = () => observed.filter(({ operation }) => operation === 'action');
      const providerContexts = (hook: string) => observed.filter(({ operation }) => operation === `provider.${hook}`);
      const initial = loaders()[0]!.context;

      fixture.state.loaderError = null;
      await leaf.getSnapshot().exception!.recovery.retry!();
      const retried = loaders()[1]!.context;
      expect(retried.signal).not.toBe(initial.signal);
      expect(module.getController(fixture.Controller)).toBe(controller);

      fixture.state.loaderDeferred = pending.promise;
      const cancelled = new AbortController();
      const revalidation = leaf.revalidate({ signal: cancelled.signal });
      await vi.waitFor(() => expect(loaders()).toHaveLength(3));
      const interrupted = loaders()[2]!.context;
      expect(providerContexts('revalidate').at(-1)!.context.signal).toBe(interrupted.signal);
      const previousSignals = [initial, retried].map(({ signal }) => signal.aborted);
      expect(interrupted.signal).not.toBe(retried.signal);
      expect(interrupted.signal).not.toBe(cancelled.signal);
      cancelled.abort();
      expect(interrupted.signal.aborted).toBe(true);
      expect([initial, retried].map(({ signal }) => signal.aborted)).toEqual(previousSignals);
      pending.resolve();
      await revalidation;

      fixture.state.loaderDeferred = null;
      await leaf.revalidate();
      expect(loaders()).toHaveLength(4);
      expect(loaders()[3]!.context.signal).not.toBe(interrupted.signal);
      expect(loaders()[3]!.context.signal.aborted).toBe(false);
      expect(providerContexts('revalidate').at(-1)!.context.signal).toBe(loaders()[3]!.context.signal);

      const action = new AbortController();
      await leaf.action(fixture.Controller, { value: 'before retain' }, { signal: action.signal });
      expect(actions()[0]!.context.signal).toBe(action.signal);
      const loadsBeforeRetain = fixture.state.loads;
      const activationsBeforeRetain = providerContexts('activate').length;
      await app.navigate.to(QueryModuleRoute);
      expect(leaf.getSnapshot().phase).toBe('retained');
      const backCommit = vi.spyOn(app.bridge, 'commit');
      await app.navigate.back();
      expect(app.activeRoutes.at(-1)).toBe(leaf);
      expect(module.getController(fixture.Controller)).toBe(controller);
      expect(fixture.state.loads).toBe(loadsBeforeRetain);
      expect(providerContexts('activate')).toHaveLength(activationsBeforeRetain + 1);
      expect(providerContexts('activate').at(-1)!.context.signal).toBe(backCommit.mock.calls.at(-1)![1].signal);
      const returnedAction = new AbortController();
      await leaf.action(fixture.Controller, { value: 'after return' }, { signal: returnedAction.signal });
      expect(actions()[1]!.context.signal).toBe(returnedAction.signal);
      action.abort();
      expect(returnedAction.signal.aborted).toBe(false);
      expect(loaders()[3]!.context.signal.aborted).toBe(false);

      for (const { context, abortedAtInvocation } of observed) {
        expect(context.app).toBe(app);
        expect(context.session).toBe(session);
        expect(context.store).toBe(store);
        expect(context.disposables).toBe(disposables);
        expect(abortedAtInvocation).toBe(false);
      }
      expect(fixture.state.created).toBe(1);
    } finally {
      pending.resolve();
      await app.dispose();
    }
    expect(fixture.state.disposed).toBe(1);
  });

  it('retries an escalated action with its original payload and keeps loaders and parent untouched', async () => {
    const fixture = createRecoveryFixture();
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const [parent, leaf] = app.activeRoutes;
    const module = leaf!.getModuleRuntime();
    const controller = module.getController(fixture.Controller);
    const payload = { value: 'submitted' };
    fixture.state.actionError = new Error('action failed');
    await leaf!.action(fixture.Controller, payload);
    const first = module.getSnapshot().exception!;
    expect(first.origin.phase).toBe('action');
    await first.recovery.retry!();
    expect(fixture.state.payloads).toEqual([payload, payload]);
    const second = module.getSnapshot().exception!;
    expect(second).not.toBe(first);
    fixture.state.actionError = null;
    await second.recovery.retry!();
    expect(module.getSnapshot().phase).toBe('active');
    expect(module.getController(fixture.Controller)).toBe(controller);
    expect(app.activeRoutes[0]).toBe(parent);
    expect(fixture.state.payloads).toEqual([payload, payload, payload]);
    expect(fixture.state.loads).toBe(1);
    expect(fixture.state.created).toBe(1);
    await first.recovery.retry!();
    expect(fixture.state.payloads).toHaveLength(3);
    await app.dispose();
  });

  it('retries the failed revalidation after a successful action without submitting the action again', async () => {
    const fixture = createRecoveryFixture();
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const leaf = app.activeRoutes.at(-1)!;
    const module = leaf.getModuleRuntime();
    fixture.state.loaderError = new Error('refresh failed');
    await expect(leaf.invoke(fixture.Controller, 'submitAndRefresh', [{ value: 'saved' }])).rejects.toThrow(
      'refresh failed',
    );
    fixture.state.loaderError = null;
    await module.getSnapshot().exception!.recovery.retry!();
    expect(fixture.state.payloads).toEqual([{ value: 'saved' }]);
    expect(fixture.state.loads).toBe(3);
    expect(fixture.state.created).toBe(1);
    expect(module.getSnapshot().phase).toBe('active');
    await app.dispose();
  });

  it('recreates only the failed module after render failure and keeps the route, parent and history', async () => {
    const fixture = createRecoveryFixture();
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const [parent, leaf] = app.activeRoutes;
    const module = leaf!.getModuleRuntime();
    const controller = module.getController(fixture.Controller);
    const history = app.historyEntries;
    await module.failRender(new Error('render failed'));
    const exception = module.getSnapshot().exception!;
    expect(fixture.state.disposed).toBe(1);
    await exception.recovery.retry!();
    expect(module.getSnapshot().phase).toBe('active');
    expect(module.getController(fixture.Controller)).not.toBe(controller);
    expect(app.activeRoutes).toEqual([parent, leaf]);
    expect(fixture.state.created).toBe(2);
    expect(fixture.state.loads).toBe(2);
    expect(app.historyEntries).toEqual(history);
    await app.dispose();
    expect(fixture.state.disposed).toBe(2);
  });

  it('checks canAction again before retrying a captured action', async () => {
    const fixture = createRecoveryFixture();
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const leaf = app.activeRoutes.at(-1)!;
    fixture.state.actionError = new Error('action failed');
    await leaf.action(fixture.Controller, { value: 'submitted' });
    const exception = leaf.getModuleRuntime().getSnapshot().exception!;
    fixture.state.actionAllowed = false;
    await expect(exception.recovery.retry!()).rejects.toThrow();
    expect(fixture.state.actionPolicyChecks).toBe(2);
    expect(fixture.state.payloads).toHaveLength(1);
    expect(leaf.getModuleRuntime().getSnapshot().exception).toBe(exception);
    await app.dispose();
  });

  it('does not revive a child route closed during loader retry', async () => {
    const fixture = createRecoveryFixture();
    fixture.state.loaderError = new Error('load failed');
    const app = await createApplication(
      fixture.router,
      (navigate) => navigate.through(QueryModuleRoute).to(QueryFrameRoute),
      'release',
    );
    const [parent, leaf] = app.activeRoutes;
    const exception = leaf!.getSnapshot().exception!;
    fixture.state.loaderError = null;
    const deferred = createDeferred<void>();
    fixture.state.loaderDeferred = deferred.promise;
    const retry = exception.recovery.retry!();
    for (let attempt = 0; attempt < 100 && fixture.state.loads < 2; attempt++) await Promise.resolve();
    expect(fixture.state.loads).toBe(2);
    await app.navigate.to(QueryModuleRoute);
    deferred.resolve();
    await retry;
    expect(app.activeRoutes).toEqual([parent]);
    expect(leaf!.getSnapshot().phase).toBe('disposed');
    expect(fixture.state.disposed).toBe(1);
    await exception.recovery.retry!();
    expect(fixture.state.loads).toBe(2);
    await app.dispose();
  });

  it('can retry a loader failure encountered while recreating a render-failed module', async () => {
    const fixture = createRecoveryFixture();
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const module = app.activeRoutes.at(-1)!.getModuleRuntime();
    await module.failRender(new Error('render failed'));
    fixture.state.loaderError = new Error('reload failed');
    await module.getSnapshot().exception!.recovery.retry!();
    expect(module.getSnapshot().phase).toBe('failed');
    expect(fixture.state.created).toBe(2);
    fixture.state.loaderError = null;
    await module.getSnapshot().exception!.recovery.retry!();
    expect(module.getSnapshot().phase).toBe('active');
    expect(fixture.state.created).toBe(2);
    expect(fixture.state.loads).toBe(3);
    await app.dispose();
  });

  it('recovers a nested Router render failure while preserving its owner module', async () => {
    const fixture = createRecoveryFixture();
    const app = await createApplication(fixture.router, (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const owner = app.activeRoutes[0]!;
    const controller = owner.getModuleRuntime().getController(BackControllerInterface);
    const child = app.routerRuntime.getActiveChildRouterRuntimeOrNull()!.runtime;
    const historyKeys = app.historyEntries.map((entry) => entry.key);
    await child.failRender(new Error('router shell failed'));
    const exception = child.getSnapshot().exception!;
    expect(fixture.state.disposed).toBe(1);
    await exception.recovery.retry!();
    expect(app.activeRoutes[0]).toBe(owner);
    expect(owner.getModuleRuntime().getController(BackControllerInterface)).toBe(controller);
    expect(app.activeRoutes.at(-1)!.getModuleRuntime().getSnapshot().phase).toBe('active');
    expect(fixture.state.created).toBe(2);
    expect(app.historyEntries.map((entry) => entry.key)).toEqual(historyKeys);
    await app.dispose();
  });

  it('resolves index, explicit default and first available routes deterministically', async () => {
    const indexApp = await createApplication(createIndexRouter(), (navigate) => navigate.to(IndexParentRoute));

    expect(indexApp.activeRoutes.map((runtime) => runtime.route)).toHaveLength(2);
    expect(indexApp.activeRoutes.at(-1)!.getModuleRuntime().getSnapshot().phase).toBe('active');
    await indexApp.dispose();

    const defaultApp = await createApplication(createDefaultRouter(), (navigate) => navigate.to(DefaultParentRoute));

    expect(defaultApp.activeRoutes).toHaveLength(2);
    expect(getRouteDefinition(defaultApp.activeRoutes.at(-1)!.route).token).toBe(DefaultRoute);
    await defaultApp.dispose();

    const firstAvailableApp = await createApplication(createFirstAvailableRouter(), (navigate) =>
      navigate.to(FirstAvailableParentRoute),
    );

    expect(firstAvailableApp.activeRoutes).toHaveLength(2);
    expect(firstAvailableApp.activeRoutes.at(-1)!.getSnapshot().phase).toBe('active');
    expect(getRouteDefinition(firstAvailableApp.activeRoutes.at(-1)!.route).token).toBe(AvailableRoute);
    await firstAvailableApp.dispose();
  });

  it.each(['release', 'retain'] as const)(
    'returns from a forbidden section to the first available root with a reused ancestor (%s)',
    async (runtimeRetention) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const router = new Router({
        routes: [
          new Route({
            defaultTo: Router.firstAvailable(),
            token: FirstAvailableParentRoute,
            routes: [
              new Route({
                address: segments('denied'),
                canMatch: [DenyPolicy],
                load: loadTestModule,
                token: DeniedRoute,
              }),
              createModuleRoute(AvailableRoute, 'available'),
            ],
          }),
        ],
      });
      const app = await createApplication(router, (navigate) => navigate.to(DeniedRoute), runtimeRetention);
      try {
        expect(app.activeRoutes.at(-1)!.getSnapshot().phase).toBe('forbidden');
        await app.navigate.root();
        expect(error).not.toHaveBeenCalled();
        expect(getRouteDefinition(app.activeRoutes.at(-1)!.route).token).toBe(AvailableRoute);
        expect(app.activeRoutes.at(-1)!.getSnapshot().phase).toBe('active');
      } finally {
        await app.dispose();
      }
    },
  );

  it.each(['release', 'retain'] as const)(
    'probes denied candidates without running their onFail after reusing a firstAvailable ancestor (%s)',
    async (runtimeRetention) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const rejectedLoad = vi.fn(loadTestModule);
      const router = new Router({
        routes: [
          new Route({
            defaultTo: Router.firstAvailable(),
            token: FirstAvailableParentRoute,
            routes: [
              new Route({
                address: segments('other-denied'),
                token: BoundaryRoute,
                load: rejectedLoad,
                canMatch: [DenyPolicy.configure().onFail(Router.error(new Error('Candidate onFail must not execute')))],
              }),
              new Route({
                address: segments('denied'),
                canMatch: [DenyPolicy],
                load: loadTestModule,
                token: DeniedRoute,
              }),
              createModuleRoute(AvailableRoute, 'available'),
            ],
          }),
        ],
      });
      const app = await createApplication(router, (navigate) => navigate.to(DeniedRoute), runtimeRetention);
      try {
        await app.navigate.root();
        expect(error).not.toHaveBeenCalled();
        expect(rejectedLoad).not.toHaveBeenCalled();
        expect(getRouteDefinition(app.activeRoutes.at(-1)!.route).token).toBe(AvailableRoute);
      } finally {
        await app.dispose();
      }
    },
  );

  it.each(['index', 'default', 'first-available'] as const)(
    'restores the nested Router through %s resolution with independent scope queries',
    async (kind) => {
      const deniedLoad = vi.fn(loadTestModule);
      const frame = new Route({ address: segments('frame'), load: loadTestModule, token: QueryFrameRoute });
      const host = new Route({
        address: kind === 'index' ? undefined : segments('module'),
        load: loadTestModule,
        routing: [new Router({ routes: [frame] })],
        token: QueryModuleRoute,
      });
      const denied = new Route({
        address: segments('denied'),
        canMatch: [DenyPolicy],
        load: deniedLoad,
        token: DeniedRoute,
      });
      const router = new Router({
        routes: [
          ...(kind === 'index'
            ? [host]
            : [
                new Route({
                  address: segments('group'),
                  defaultTo: kind === 'default' ? QueryModuleRoute : Router.firstAvailable(),
                  routes: kind === 'default' ? [host] : [denied, host],
                }),
              ]),
          createModuleRoute(OtherRoute, 'other'),
        ],
      });
      const app = await createApplication(router, (navigate) => navigate.to(OtherRoute));

      try {
        await expect(
          app.bridge.restore(
            {
              address: kind === 'index' ? [] : ['group'],
              nested: { address: ['frame'], query: { modal: 'yes' } },
              query: { main: 'yes' },
              state: undefined,
            },
            true,
          ),
        ).resolves.toBe(true);

        const moduleRuntime = app.activeRoutes.find((runtime) => runtime.route === host);
        const frameRuntime = app.activeRoutes.find((runtime) => runtime.route === frame);

        expect(moduleRuntime?.getSnapshot().phase).toBe('active');
        expect(frameRuntime?.getSnapshot().phase).toBe('active');
        expect(moduleRuntime?.getRouteScope().get(RouteQueryServiceInterface).current()).toEqual({ main: 'yes' });
        expect(frameRuntime?.getRouteScope().get(RouteQueryServiceInterface).current()).toEqual({ modal: 'yes' });
        expect(deniedLoad).not.toHaveBeenCalled();
      } finally {
        await app.dispose();
      }
    },
  );

  it('does not coalesce deferred nested restorations with different query values', async () => {
    const deferred = createDeferred<Record<string, unknown>>();
    const moduleLoad = vi.fn(() => deferred.promise);
    const frame = new Route({ address: segments('frame'), load: loadTestModule, token: QueryFrameRoute });
    const host = new Route({
      address: segments('module'),
      load: moduleLoad,
      routing: [new Router({ routes: [frame] })],
      token: QueryModuleRoute,
    });
    const router = new Router({
      routes: [
        new Route({ address: segments('group'), defaultTo: QueryModuleRoute, routes: [host] }),
        createModuleRoute(OtherRoute, 'other'),
      ],
    });
    const app = await createApplication(router, (navigate) => navigate.to(OtherRoute));
    const location = (tab: string): RouterBridgeLocationInterface => ({
      address: ['group'],
      nested: { address: ['frame'], query: { tab } },
      query: { main: 'yes' },
      state: undefined,
    });

    try {
      const first = app.bridge.restore(location('first'), true);

      await vi.waitFor(() => expect(moduleLoad).toHaveBeenCalledOnce());
      const second = app.bridge.restore(location('second'), true);

      deferred.resolve({ module: TestModule });
      await Promise.all([first, second]);

      const frameRuntime = app.activeRoutes.find((runtime) => runtime.route === frame);

      expect(frameRuntime?.getSnapshot().phase).toBe('active');
      expect(frameRuntime?.getRouteScope().get(RouteQueryServiceInterface).current()).toEqual({ tab: 'second' });
    } finally {
      deferred.resolve({ module: TestModule });
      await app.dispose();
    }
  });

  it('keeps a Module render failure inside its ModuleRuntime', async () => {
    const app = await createApplication(createBranchRouter(), (navigate) =>
      navigate.through(WorkspaceRoute, { params: { workspaceId: 'workspace-1' } }).to(FirstRoute),
    );
    const routeRuntime = app.activeRoutes.at(-1)!;
    const moduleRuntime = routeRuntime.getModuleRuntime();
    const error = new Error('module render failed');

    await moduleRuntime.failRender(error);

    expect(moduleRuntime.getSnapshot()).toMatchObject({
      exception: {
        boundary: { disposition: 'module.failed', phase: 'failed' },
        cause: error,
        error,
        origin: { phase: 'render' },
      },
      phase: 'failed',
    });
    expect(routeRuntime.getSnapshot()).toEqual({ exception: null, phase: 'active' });
    expect(app.routerPhase).toBe('active');

    await app.dispose();
  });

  it.each(['release', 'retain'] as const)(
    'keeps a nested Router and its healthy route prefix after a child module fails (%s)',
    async (retention) => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const gate = createDeferred<Record<string, unknown>>();
      const child = new Router({
        routes: [
          new Route({
            routes: [
              createModuleRoute(FirstRoute, 'first'),
              new Route({ token: SlowRoute, address: segments('slow'), load: () => gate.promise }),
            ],
          }),
        ],
      });
      const router = new Router({
        routes: [
          new Route({
            token: ParentScreenRoute,
            address: segments('parent'),
            load: loadTestModule,
            routing: [child],
          }),
        ],
      });
      const app = await createApplication(
        router,
        (navigate) => navigate.through(ParentScreenRoute).to(FirstRoute),
        retention,
      );
      const owner = app.activeRoutes[0]!;
      const nested = app.routerRuntime.getActiveChildRouterRuntimeOrNull()!.runtime;
      const [parent, failed] = nested.getActiveLocalRouteRuntimes();
      await failed!.getModuleRuntime().failRender(new Error('Child module failed'));
      const navigation = app.navigate.through(ParentScreenRoute).to(SlowRoute);

      try {
        await vi.waitFor(() => expect(app.routerRuntime.getBranchSnapshot().pending).toBe(true));
        expect(app.routerRuntime.getBranchSnapshot().pendingLocalChange).toBeNull();
        expect(app.routerRuntime.getActiveChildRouterRuntimeOrNull()!.runtime).toBe(nested);
        expect(nested.getBranchSnapshot().pendingLocalChange).toEqual({ commonRouteCount: 1 });
        expect(nested.getActiveLocalRouteRuntimes()[0]).toBe(parent);
        gate.resolve(await loadTestModule());
        await navigation;
        expect(app.activeRoutes[0]).toBe(owner);
        expect(app.routerRuntime.getActiveChildRouterRuntimeOrNull()!.runtime).toBe(nested);
        expect(nested.getActiveLocalRouteRuntimes()[0]).toBe(parent);
        await app.navigate.back();
        expect(app.activeRoutes[0]).toBe(owner);
        expect(app.routerRuntime.getActiveChildRouterRuntimeOrNull()!.runtime).toBe(nested);
        expect(nested.getActiveLocalRouteRuntimes()[0]).toBe(parent);
        const restored = nested.getActiveLocalRouteRuntimes()[1]!;
        if (retention === 'retain') {
          expect(restored).toBe(failed);
          expect(restored.getModuleRuntime().getSnapshot().phase).toBe('failed');
        } else {
          expect(restored).not.toBe(failed);
          expect(restored.getModuleRuntime().getSnapshot().phase).toBe('active');
        }
      } finally {
        gate.resolve(await loadTestModule());
        await navigation;
        await app.dispose();
      }
    },
  );

  it('moves the Application to failed and releases its Router branch after an application render failure', async () => {
    const app = await createApplication(createBranchRouter(), (navigate) => navigate.to(OtherRoute));
    const routeRuntime = app.activeRoutes[0]!;
    const error = new Error('application render failed');

    await app.failRender(error);

    expect(app.lifecycle).toMatchObject({
      exception: {
        boundary: { disposition: 'application.failed', phase: 'failed' },
        cause: error,
        error,
        origin: { phase: 'render' },
      },
      phase: 'failed',
    });
    expect(app.routerPhase).toBe('disposed');
    expect(routeRuntime.getSnapshot().phase).toBe('disposed');

    await app.dispose();
  });

  it('revalidates the complete active branch for repeated navigation from every navigation scope', async () => {
    RevalidationProvider.revalidations = 0;
    const app = await createApplication(createRevalidationRouter(), (navigate) =>
      navigate.through(RevalidationParentRoute).to(RevalidationLeafRoute),
    );
    const [parentRuntime, leafRuntime] = app.activeRoutes;
    const navigateToActiveLeaf = (navigate: NavigateServiceInterface): Promise<void> =>
      navigate.through(RevalidationParentRoute).to(RevalidationLeafRoute);
    let leafRevision = leafRuntime!.getRevalidateRevision();

    await navigateToActiveLeaf(app.navigate);

    expect(app.activeRoutes).toEqual([parentRuntime, leafRuntime]);
    expect(RevalidationProvider.revalidations).toBe(1);
    expect(leafRuntime!.getRevalidateRevision()).toBeGreaterThan(leafRevision);
    leafRevision = leafRuntime!.getRevalidateRevision();

    await navigateToActiveLeaf(parentRuntime!.getRouteScope().get(NavigateServiceInterface));

    expect(app.activeRoutes).toEqual([parentRuntime, leafRuntime]);
    expect(RevalidationProvider.revalidations).toBe(2);
    expect(leafRuntime!.getRevalidateRevision()).toBeGreaterThan(leafRevision);
    leafRevision = leafRuntime!.getRevalidateRevision();

    await navigateToActiveLeaf(leafRuntime!.getRouteScope().get(NavigateServiceInterface));

    expect(app.activeRoutes).toEqual([parentRuntime, leafRuntime]);
    expect(RevalidationProvider.revalidations).toBe(3);
    expect(leafRuntime!.getRevalidateRevision()).toBeGreaterThan(leafRevision);

    await app.dispose();
  });

  it('revalidates only the Router that owns the changed query', async () => {
    const app = await createApplication(createScopedQueryRouter(), (navigate) =>
      navigate.through(QueryModuleRoute).to(QueryFrameRoute),
    );
    const [moduleRuntime, frameRuntime] = app.activeRoutes;
    const moduleRevision = moduleRuntime!.getRevalidateRevision();
    const frameRevision = frameRuntime!.getRevalidateRevision();

    await app.navigate.query({ page: 2 });

    expect(moduleRuntime!.getRevalidateRevision()).toBeGreaterThan(moduleRevision);
    expect(frameRuntime!.getRevalidateRevision()).toBe(frameRevision);

    const nextModuleRevision = moduleRuntime!.getRevalidateRevision();
    await frameRuntime!.getRouteScope().get(NavigateServiceInterface).query({ tab: 'history' });

    expect(moduleRuntime!.getRevalidateRevision()).toBe(nextModuleRevision);
    expect(frameRuntime!.getRevalidateRevision()).toBeGreaterThan(frameRevision);

    await app.dispose();
  });
});

const createBridgeLocation = (address: readonly string[], entryId: string): RouterBridgeLocationInterface => ({
  address,
  entryId,
  nested: null,
  query: {},
  state: undefined,
});

const createApplication = async (
  router: Router,
  initialNavigation: InitialNavigation,
  runtimeRetention: RouterBridgeRuntimeRetention = 'retain',
): Promise<TestApplication> => {
  const app = new TestApplication(router, initialNavigation, runtimeRetention);

  app.compose();
  await app.initialize();

  return app;
};

const createBranchRouter = (slowLoad: () => Promise<Record<string, unknown>> = loadTestModule): Router => {
  return new Router({
    routes: [
      new Route({
        address: segments('workspaces', param('workspaceId')),
        routes: [
          createModuleRoute(FirstRoute, 'first'),
          createModuleRoute(SecondRoute, 'second'),
          new Route({ address: segments('slow'), load: slowLoad, token: SlowRoute }),
        ],
        token: WorkspaceRoute,
      }),
      createModuleRoute(OtherRoute, 'other'),
    ],
  });
};

const createIndexRouter = (): Router => {
  return new Router({
    routes: [
      new Route({
        address: segments('index-parent'),
        routes: [new Route({ load: loadTestModule, token: IndexRoute })],
        token: IndexParentRoute,
      }),
    ],
  });
};

const createDefaultRouter = (): Router => {
  return new Router({
    routes: [
      new Route({
        address: segments('default-parent'),
        defaultTo: DefaultRoute,
        routes: [createModuleRoute(FirstRoute, 'first'), createModuleRoute(DefaultRoute, 'default')],
        token: DefaultParentRoute,
      }),
    ],
  });
};

const createFirstAvailableRouter = (): Router => {
  return new Router({
    routes: [
      new Route({
        address: segments('first-available-parent'),
        defaultTo: Router.firstAvailable(),
        routes: [
          new Route({
            address: segments('denied'),
            canMatch: [DenyPolicy],
            load: loadTestModule,
            token: DeniedRoute,
          }),
          createModuleRoute(AvailableRoute, 'available'),
        ],
        token: FirstAvailableParentRoute,
      }),
    ],
  });
};

const createRevalidationRouter = (): Router => {
  return new Router({
    routes: [
      new Route({
        address: segments('revalidation'),
        providers: [RevalidationProvider],
        routes: [createModuleRoute(RevalidationLeafRoute, 'leaf')],
        token: RevalidationParentRoute,
      }),
    ],
  });
};

const createScopedQueryRouter = (): Router => {
  const frameRouter = new Router({ routes: [createModuleRoute(QueryFrameRoute, 'frame')] });
  return new Router({
    routes: [
      new Route({
        address: segments('module'),
        load: loadTestModule,
        routing: [frameRouter],
        token: QueryModuleRoute,
      }),
    ],
  });
};

const createModuleRoute = (token: abstract new (...args: never[]) => object, address: string): Route => {
  return new Route({ address: segments(address), load: loadTestModule, token });
};

const loadTestModule = async (): Promise<Record<string, unknown>> => ({ module: TestModule });

const createDeferred = <TValue>(): Deferred<TValue> => {
  let reject!: (reason?: unknown) => void;
  let resolve!: (value: TValue) => void;
  const promise = new Promise<TValue>((resolvePromise, rejectPromise) => {
    reject = rejectPromise;
    resolve = resolvePromise;
  });

  return { promise, reject, resolve };
};

const createRecoveryFixture = (observeContext?: (operation: string, context: RuntimeContextInterface) => void) => {
  const state = {
    loaderError: null as Error | null,
    actionError: null as Error | null,
    loads: 0,
    created: 0,
    disposed: 0,
    actionAllowed: true,
    actionPolicyChecks: 0,
    loaderDeferred: null as Promise<void> | null,
    payloads: [] as unknown[],
    events: [] as string[],
  };
  @Controller()
  class RecoveryController {
    constructor(@Inject(RevalidateServiceInterface) private readonly revalidation: RevalidateServiceInterface) {
      state.created++;
    }
    async loader(context: ControllerArgs): Promise<string> {
      observeContext?.('loader', context);
      state.loads++;
      await state.loaderDeferred;
      if (state.loaderError) throw state.loaderError;
      return 'loaded';
    }
    action(args: ControllerArgs<WithPayload<unknown>>): string {
      observeContext?.('action', args);
      state.payloads.push(args.payload);
      if (state.actionError) throw createRuntimeExceptionSignal(state.actionError);
      return 'saved';
    }
    async submitAndRefresh(payload: unknown): Promise<void> {
      this.action({ payload, signal: new AbortController().signal });
      try {
        await this.revalidation.revalidate();
      } catch (error) {
        throw createRuntimeExceptionSignal(error);
      }
    }
    dispose(): void {
      state.disposed++;
    }
  }
  @Provider()
  class RecoveryProvider implements ProviderInterface {
    initialize(context: RuntimeContextInterface): void {
      observeContext?.('provider.initialize', context);
      state.events.push('initialize');
    }
    prepare(context: RuntimeContextInterface): void {
      observeContext?.('provider.prepare', context);
      state.events.push('prepare');
    }
    activate(context: RuntimeContextInterface): void {
      observeContext?.('provider.activate', context);
      state.events.push('activate');
    }
    revalidate(context: RuntimeContextInterface): void {
      observeContext?.('provider.revalidate', context);
      state.events.push('revalidate');
    }
    dispose(): void {
      state.events.push('dispose');
    }
  }
  class RecoveryBindings implements BindingModuleInterface {
    register(registry: BindingRegistryInterface): void {
      registry.bind(RecoveryController).toSelf().inSingletonScope();
    }
  }
  @UseBindings(RecoveryBindings)
  class RecoveryModule {}
  @Policy()
  class RecoveryActionPolicy extends RoutePolicyInterface {
    execute(): PolicyResult {
      state.actionPolicyChecks++;
      return state.actionAllowed ? { type: 'pass' } : { type: 'fail', reason: 'denied' };
    }
  }
  const router = new Router({
    routes: [
      new Route({
        token: QueryModuleRoute,
        address: segments('parent'),
        load: loadTestModule,
        routing: [
          new Router({
            routes: [
              new Route({
                token: QueryFrameRoute,
                address: segments('child'),
                load: async () => ({ module: RecoveryModule }),
                providers: [RecoveryProvider],
                canAction: [RecoveryActionPolicy],
              }),
            ],
          }),
        ],
      }),
    ],
  });
  return { state, router, Controller: RecoveryController };
};
