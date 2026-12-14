import { RuntimeContextFactory } from '../../../runtime/context/runtime-context';
import { inheritTransferSession, setTransferScope } from '../../../runtime/transfer/transfer-context';
import type { MetadataCompositionOptions } from '../../../metadata/composition/metadata-composition';
import { getMetadataDefaults } from '../../../metadata/declaration/metadata';
import type { DependencyConstructor } from '../../../di/binding/binding-builder';
import {
  ApplicationReportDispatcherInterface,
  type ApplicationReporterDeclaration,
} from '../../reporting/application-report';
import { UseBindings } from '../../../di/composition/use-bindings';
import { ProviderPipeline } from '../../../runtime/provider/provider-pipeline';
import type { DependencyToken } from '../../../di/token/dependency-token';
import { Exception } from '../../../exception/contract/exception';
import { NavigationBlockerRuntimeInterface } from '../../../features/navigation-blocker/runtime/navigation-blocker-runtime';
import type { NavigationBlockerBoundary } from '../../../features/navigation-blocker/runtime/navigation-blocker-runtime';
import type { ModuleExportResolverInterface } from '../../../module/resolution/module-export-resolver';
import type { PolicyBoundaryDecision } from '../../../policy/contract/policy-boundary-decision';
import type {
  RouterBridgeHistoryEntryInterface,
  RouterBridgeInterface,
  RouterBridgeLocationAction,
  RouterBridgeLocationInterface,
  RouterBridgeNavigationSource,
  RouterBridgeRestoreContextInterface,
} from '../../../router/bridge/router-bridge';
import { getRouteDefinition } from '../../../router/declaration/route';
import { resolveRouterBridgeLocation } from '../../../router/runtime/router-address-resolver';
import { NavigationHistory, type NavigationHistoryMutation } from '../../../router/runtime/navigation-history';
import {
  areNavigationQueriesEqual,
  areNavigationStatesEqual,
  matchesNavigationState,
  type NavigationRouterState,
  type NavigationState,
} from '../../../router/runtime/navigation-state';
import {
  RouterRuntime,
  type RouterRuntimeActivation,
  type RouterRuntimeActivationPhase,
  type RouterRuntimeActivationTree,
} from '../../../router/runtime/router-runtime';
import { getRouterGraph } from '../../../router/runtime/router-graph';
import {
  createCoreNavigate,
  resolveCoreNavigation,
  resolveCoreRootNavigation,
  resolveNavigateRequest,
} from '../../../router/service/navigate-service';
import type { NavigateServiceInterface } from '../../../router/service/navigate-service';
import type { LocationServiceListener, RouterLocationSnapshot } from '../../../router/service/location-service';
import type { NavigationRequest } from '../../../router/service/navigation-request';
import {
  createNavigationOperation,
  type NavigationOperation,
  type NavigationTrigger,
} from '../../../router/runtime/navigation-operation';
import { BackBindings } from '../../../router/binding/back-bindings';
import { BackRuntimeInterface } from '../../../router/runtime/back-runtime';
import { RuntimeOperationCoordinator } from '../../../runtime/operation/runtime-operation-coordinator';
import {
  createRuntimeRevisionGuard,
  executeRuntimeOperation,
  executeRuntimeParticipant,
} from '../../../runtime/operation/runtime-operation';
import { reportRuntimeFailure, type RuntimeFailureSource } from '../../../runtime/failure/runtime-failure';
import { captureRuntimeFailure, throwRuntimeOperationError } from '../../../runtime/failure/runtime-failure-signal';
import {
  createRuntimeException,
  requireRuntimeException,
  type RuntimeException,
} from '../../../runtime/exception/runtime-exception';
import { ApplicationScope } from '../../../runtime/scope/kind/application-scope';
import { ApplicationConfig } from '../../config/application-config';
import type {
  ApplicationConfiguratorInterface,
  ApplicationInitializerDeclaration,
} from '../../config/application-configurator';
import { DisposableRegistry } from '../../disposable/disposable-registry';
import { RequestExecutor } from '../../request/request-executor';
import {
  type ApplicationInitializerInterface,
  type ApplicationInitializerToken,
  isApplicationInitializerToken,
} from '../../initializer/application-initializer';
import { ApplicationInitializerGroup } from '../../initializer/application-initializer-group';
import { SessionRuntimeState, type SessionRuntimeStateChange } from '../../session/session-runtime-state';
import { ApplicationEventBusBindings } from '../../event/application-event-bus';
import { ApplicationStoreBindings, ApplicationStoreInterface } from '../../store/application-store';
import { ApplicationFeaturesRuntime } from '../../feature/application-features-runtime';
import {
  ApplicationControllerInterface,
  type ApplicationLifecycleListener,
  type ApplicationLifecyclePhase,
  type ApplicationLifecycleSnapshot,
} from '../application-lifecycle';

interface AutoBindableApplicationScope {
  bindSelf<TValue>(token: DependencyConstructor<TValue>): void;

  has<TValue>(token: DependencyToken<TValue>): boolean;
}

export type ApplicationNavigationDecision = Extract<
  PolicyBoundaryDecision,
  { readonly type: 'forbidden' | 'not-found' }
>;

type ApplicationActionRedirectDecision = Extract<
  PolicyBoundaryDecision,
  { readonly type: 'redirect' | 'redirect-to-saved-location' }
>;

interface ApplicationSessionBoundary {
  readonly allowSaveCurrentLocation: boolean;
  readonly navigation: NavigationState;
  readonly revision: number;
}

interface ApplicationNavigationHistoryCommit<TPresentation> {
  readonly history: RouterBridgeHistoryEntryInterface;
  readonly released: readonly RouterRuntimeActivation<TPresentation>[];
}

interface ApplicationNavigationRequest {
  readonly blockersConfirmed: boolean;
  readonly historyTargetId: string | null;
  readonly navigation: NavigationState;
  readonly replaceCurrent: boolean;
  readonly resetHistory: boolean;
  readonly sessionBoundary: ApplicationSessionBoundary | null;
  readonly source: RouterBridgeNavigationSource;
}

export interface ApplicationNavigationSnapshot {
  readonly decision: ApplicationNavigationDecision | null;
  readonly navigation: NavigationState | undefined;
  readonly pending: NavigationState | null;
}

export interface ApplicationRouterRuntimeEntry<TPresentation> {
  readonly activation: RouterRuntimeActivation<TPresentation>;
  readonly key: string;
  readonly phase: RouterRuntimeActivationPhase;
  readonly runtime: RouterRuntime<TPresentation>;
  readonly tree: RouterRuntimeActivationTree<TPresentation>;
}

export interface ApplicationRouterHistoryEntry<TPresentation> {
  readonly activation: RouterRuntimeActivation<TPresentation>;
  readonly key: string;
  readonly phase: Extract<RouterRuntimeActivationPhase, 'focused' | 'retained'>;
  readonly runtime: RouterRuntime<TPresentation>;
  readonly tree: RouterRuntimeActivationTree<TPresentation>;
}

export type ApplicationNavigationListener = () => void;

@UseBindings(ApplicationEventBusBindings, ApplicationStoreBindings, BackBindings)
export abstract class Application<
  TPresentation = unknown,
  TConfigurator extends ApplicationConfiguratorInterface = ApplicationConfiguratorInterface,
> extends ApplicationControllerInterface {
  private readonly applicationAbortController = new AbortController();
  private readonly disposables = new DisposableRegistry();
  private readonly listeners = new Set<ApplicationLifecycleListener>();
  private readonly navigationListeners = new Set<ApplicationNavigationListener>();
  private readonly navigationHistory = new NavigationHistory<RouterRuntimeActivation<TPresentation>>();
  private reporterDeclarations: readonly ApplicationReporterDeclaration[] = [];
  private readonly scope: ApplicationScope;
  private applicationProviders: ProviderPipeline | null = null;
  private applicationProvidersDisposal: Promise<void> | null = null;
  private featuresRuntime: ApplicationFeaturesRuntime | null = null;
  private detachFeatures: (() => void) | null = null;
  private readonly session: SessionRuntimeState;

  private initializerAbortController: AbortController | null = null;
  private initializePromise: Promise<void> | null = null;
  private applicationDisposal: Promise<void> | null = null;
  private detachRuntimeRefresh: (() => void) | null = null;
  private detachSessionState: (() => void) | null = null;
  private navigationAbortController: AbortController | null = null;
  private navigationPromise: Promise<boolean> | null = null;
  private navigationRequest: ApplicationNavigationRequest | null = null;
  private navigateService: NavigateServiceInterface | null = null;
  private reporterInitializationPromise: Promise<void> = Promise.resolve();
  private navigationSnapshot: ApplicationNavigationSnapshot = Object.freeze({
    decision: null,
    navigation: undefined,
    pending: null,
  });
  private routerRuntime: RouterRuntime<TPresentation> | null = null;
  private pendingSessionBoundary: ApplicationSessionBoundary | null = null;
  private savedNavigationState: NavigationState | undefined;
  private lifecycleSnapshot: ApplicationLifecycleSnapshot = {
    exception: null,
    phase: 'created',
  };
  private state: ApplicationLifecyclePhase = 'created';

  protected constructor(
    private readonly routerBridge: RouterBridgeInterface,
    private readonly config: ApplicationConfig & TConfigurator,
    private readonly moduleExportResolver: ModuleExportResolverInterface<TPresentation>,
  ) {
    super();
    const transfer = inheritTransferSession(this, routerBridge)?.root;
    setTransferScope(this, transfer);
    this.scope = new ApplicationScope(transfer);
    this.session = new SessionRuntimeState(transfer);
    this.scope.onDispose(() => transfer?.dispose());
  }

  get metadataOptions(): MetadataCompositionOptions {
    return this.config.metadataValue;
  }

  get lifecycle(): ApplicationLifecycleSnapshot {
    return this.lifecycleSnapshot;
  }

  get location(): RouterLocationSnapshot | null {
    return this.scope.getLocationSnapshot();
  }

  subscribeLocation(listener: LocationServiceListener): () => void {
    return this.scope.subscribeLocation(listener);
  }

  createRenderException(error: unknown): RuntimeException {
    return createApplicationException(
      captureRuntimeFailure(error, createApplicationRuntimeSource('render')),
      'application.failed',
    );
  }

  async failRender(error: unknown): Promise<void> {
    if (this.state === 'disposed' || this.state === 'disposing' || this.state === 'failed') {
      return;
    }

    const failure = captureRuntimeFailure(error, createApplicationRuntimeSource('render'));

    this.navigationAbortController?.abort(error);
    this.initializerAbortController?.abort(error);
    this.setPendingNavigation(null);
    this.fail(createApplicationException(failure, 'application.failed'));
    await this.routerRuntime?.dispose();
    await reportRuntimeFailure(
      this.scope.get(ApplicationReportDispatcherInterface),
      failure,
      { kind: 'application' },
      'application.failed',
      'failed',
    );
  }

  reporter(reporters: readonly ApplicationReporterDeclaration[]): void {
    if (this.state !== 'created') {
      throw new Error('Репортеры приложения нужно настроить до compose.');
    }

    this.reporterDeclarations = [...reporters];
  }

  compose(): void {
    if (this.state === 'composed' || this.state === 'ready') {
      return;
    }

    if (this.state === 'disposed' || this.state === 'disposing') {
      throw new Error('Приложение уже освобождено.');
    }

    this.setState('composing');

    try {
      this.scope.bindMetadata(getMetadataDefaults(this.constructor));
      this.scope.bindSession(this.session);
      this.detachSessionState = this.session.subscribe((change) => this.captureSessionBoundary(change));
      this.scope.bindDisposables(this.disposables);
      this.scope.activate(this);
      this.scope.bindRuntimeContext({
        app: this,
        session: this.session,
        store: this.scope.get(ApplicationStoreInterface),
        disposables: this.disposables,
        signal: this.applicationAbortController.signal,
      });
      this.reporterInitializationPromise = this.scope.activateReporters(this.reporterDeclarations);
      this.configure(this.config);
      getRouterGraph(this.config.routerValue);

      this.navigateService = createCoreNavigate({
        back: () => this.routerBridge.back(),
        close: async (navigation) => {
          await this.closeNavigation(navigation);
        },
        current: () => this.navigationSnapshot.navigation,
        execute: async (navigation, options) => {
          if (options?.saveCurrentLocation) {
            this.savedNavigationState = this.navigationSnapshot.navigation;
          }

          await this.executeNavigation(navigation, {
            source: 'internal',
            blockersConfirmed: false,
            historyTargetId: null,
            replaceCurrent: false,
            sessionBoundary: null,
            allowActivationReuse: true,
            resetHistory: options?.resetHistory,
            trigger: options?.trigger,
          });
        },
        router: this.config.routerValue,
      });
      this.scope.bindNavigate(this.navigateService);
      this.scope.activateMetrics(this.config.metricsValue);
      this.routerRuntime = new RouterRuntime(this.config.routerValue, this.scope, this.moduleExportResolver, {
        applyActionRedirect: (decision) => this.executeActionPolicyRedirect(decision),
        confirmNavigation: (leavingBoundaries, signal) => this.confirmNavigation(leavingBoundaries, signal),
        recovery: {
          back: async () => {
            await this.routerBridge.back();
          },
          retry: () => this.retryNavigationException(),
          root: () => this.requireNavigateService().root(),
        },
      });
      this.detachRuntimeRefresh = this.scope
        .get(RuntimeOperationCoordinator)
        .attachRefresh(() => this.refreshRuntime());

      const features = this.scope.activateFeatures(this.config.featuresValue);

      this.featuresRuntime = new ApplicationFeaturesRuntime(this.scope, this.config.featuresValue, features);
      this.detachFeatures = this.featuresRuntime.subscribe(() => {
        const snapshot = this.featuresRuntime?.getSnapshot();
        if (
          (this.state === 'ready' || this.state === 'initializing') &&
          snapshot?.phase === 'failed' &&
          snapshot.exception
        ) {
          this.fail(snapshot.exception);
        }
      });
      this.setState('composed');
    } catch (error) {
      this.detachSessionState?.();
      this.detachSessionState = null;
      this.detachRuntimeRefresh?.();
      this.detachRuntimeRefresh = null;
      const failure = captureRuntimeFailure(error, createApplicationRuntimeSource('compose'));

      this.reportFailure(failure, 'application.activation-failed', 'failed');
      this.fail(createApplicationException(failure, 'application.activation-failed'));
      throw failure.cause;
    }
  }

  async initialize(): Promise<void> {
    if (this.state === 'ready') {
      return;
    }

    if (this.initializePromise) {
      return this.initializePromise;
    }

    if (this.state === 'created') {
      throw new Error('Приложение нужно скомпоновать перед initialize.');
    }

    if (this.state === 'failed') {
      throw requireRuntimeException(this.lifecycleSnapshot.exception).cause;
    }

    if (this.state === 'disposed' || this.state === 'disposing') {
      throw new Error('Приложение уже освобождено.');
    }

    this.initializerAbortController = new AbortController();
    this.initializePromise = this.runInitialization(this.initializerAbortController.signal).finally(() => {
      this.initializePromise = null;
    });

    return this.initializePromise;
  }

  dispose(): Promise<void> {
    if (this.applicationDisposal) return this.applicationDisposal;

    let resolve!: () => void;
    let reject!: (error: unknown) => void;
    this.applicationDisposal = new Promise<void>((complete, fail) => {
      resolve = complete;
      reject = fail;
    });
    void this.disposeApplication().then(resolve, reject);
    return this.applicationDisposal;
  }

  private async disposeApplication(): Promise<void> {
    this.setState('disposing');
    const metricDisposal = this.disposeResource('metrics.dispose', () => this.scope.disposeMetrics());
    this.detachFeatures?.();
    this.detachFeatures = null;
    this.detachSessionState?.();
    this.detachSessionState = null;
    this.detachRuntimeRefresh?.();
    this.detachRuntimeRefresh = null;
    this.initializerAbortController?.abort();
    if (this.scope.has(RuntimeContextFactory)) {
      this.scope.get(RequestExecutor).cancelAll();
    }
    await Promise.allSettled([this.reporterInitializationPromise]);
    this.applicationAbortController.abort(new Error('Приложение освобождено.'));
    this.navigationAbortController?.abort(new Error('Навигация остановлена при освобождении приложения.'));
    await Promise.allSettled(this.navigationPromise ? [this.navigationPromise] : []);

    await this.disposeResource('bridge.dispose', () => this.routerBridge.dispose());
    await this.disposeResource('router.dispose', () => this.routerRuntime?.dispose());
    await this.disposeResource('application.providers.dispose', () => this.disposeApplicationProviders());
    await this.disposeResource('widgets.dispose', () => this.scope.disposeWidgetRuntimes());
    await this.disposeResource('features.dispose', () => this.featuresRuntime?.dispose());
    await this.disposeResource('providers.dispose', () => this.scope.disposeProviders());
    if (this.scope.has(RuntimeOperationCoordinator)) {
      await this.disposeResource('coordinator.dispose', () => this.scope.get(RuntimeOperationCoordinator).dispose());
    }
    await this.disposables.dispose((error) => {
      const failure = captureRuntimeFailure(error, {
        operation: 'dispose',
        owner: { kind: 'application' },
        participant: { kind: 'disposable' },
      });

      this.reportFailure(failure, 'cleanup.contained', 'disposing');
    });
    await metricDisposal;
    await this.disposeResource('reporters.dispose', () => this.scope.disposeReporters());
    await this.disposeResource('scope.dispose', () => this.scope.dispose());
    this.navigationListeners.clear();
    this.setState('disposed');
  }

  private async disposeResource(operation: string, dispose: () => void | Promise<void>): Promise<void> {
    try {
      await dispose();
    } catch (error) {
      this.reportFailure(
        captureRuntimeFailure(error, {
          operation,
          owner: { kind: 'application' },
          participant: { kind: 'runtime' },
        }),
        'cleanup.contained',
        'disposing',
      );
    }
  }

  subscribe(listener: ApplicationLifecycleListener): () => void {
    this.listeners.add(listener);

    return () => {
      this.listeners.delete(listener);
    };
  }

  protected abstract configure(app: TConfigurator): void;

  protected getNavigationSnapshot(): ApplicationNavigationSnapshot {
    return this.navigationSnapshot;
  }

  protected getRouterRuntimeEntries(): readonly ApplicationRouterRuntimeEntry<TPresentation>[] {
    const activations = new Set<RouterRuntimeActivation<TPresentation>>();
    const entries: ApplicationRouterRuntimeEntry<TPresentation>[] = [];

    for (const historyEntry of this.navigationHistory.snapshot()) {
      const activation = historyEntry.activation;

      if (activation === null || activations.has(activation)) continue;

      activations.add(activation);
      const tree = activation.getTreeSnapshot();

      entries.push(
        Object.freeze({
          activation,
          key: activation.id,
          phase: activation.getSnapshot().phase,
          runtime: tree.runtime,
          tree,
        }),
      );
    }

    return Object.freeze(entries);
  }

  protected getRouterHistoryEntries(): readonly ApplicationRouterHistoryEntry<TPresentation>[] {
    const history = this.navigationHistory.snapshot();
    const current = history.at(-1);

    return Object.freeze(
      history.flatMap((entry) => {
        if (entry.activation === null) return [];

        const tree = entry.activation.getTreeSnapshot();

        return [
          Object.freeze({
            activation: entry.activation,
            key: entry.id,
            phase: entry === current ? ('focused' as const) : ('retained' as const),
            runtime: tree.runtime,
            tree,
          }),
        ];
      }),
    );
  }

  protected getApplicationScope(): ApplicationScope {
    return this.scope;
  }

  protected getFeaturesRuntime(): ApplicationFeaturesRuntime {
    if (!this.featuresRuntime) throw new Error('Features runtime недоступен до compose().');
    return this.featuresRuntime;
  }

  protected subscribeNavigation(listener: ApplicationNavigationListener): () => void {
    this.navigationListeners.add(listener);

    return () => {
      this.navigationListeners.delete(listener);
    };
  }

  protected getRouterRuntime(): RouterRuntime<TPresentation> {
    if (!this.routerRuntime) {
      throw new Error('RouterRuntime недоступен до compose().');
    }

    return this.routerRuntime;
  }

  private async runInitialization(signal: AbortSignal): Promise<void> {
    this.setState('initializing');

    try {
      await this.reporterInitializationPromise;

      if (signal.aborted) {
        return;
      }

      for (const declaration of this.config.initializersValue) {
        await this.executeInitializerDeclaration(declaration, signal);
      }

      if (signal.aborted) {
        return;
      }

      await this.prepareApplicationProviders(signal);

      await this.getFeaturesRuntime().load({ signal });
      if (signal.aborted) return;
      if (this.getFeaturesRuntime().getSnapshot().phase !== 'ready') {
        throw new Error('Подготовка features была прервана.');
      }

      await this.routerBridge.initialize(
        this.scope.createContext(signal, {
          back: () => this.backNavigation(),
          cancelNavigation: () => this.cancelPendingNavigation(),
          confirm: (location: RouterBridgeLocationInterface, confirmationSignal: AbortSignal) =>
            this.confirmBridgeLocation(location, confirmationSignal),
          navigate: this.requireNavigateService(),
          navigateRequest: (request: NavigationRequest) => this.navigateBridgeRequest(request),
          restore: (location: RouterBridgeLocationInterface, restoreContext: RouterBridgeRestoreContextInterface) =>
            this.restoreBridgeLocation(location, restoreContext),
          router: this.config.routerValue,
          shouldBlockUnload: () => this.shouldBlockUnload(),
        }),
      );

      if (signal.aborted) {
        return;
      }

      if (this.getFeaturesRuntime().getSnapshot().phase !== 'ready') {
        throw requireRuntimeException(this.getFeaturesRuntime().getSnapshot().exception).cause;
      }
      this.setState('ready');
    } catch (error) {
      await this.disposeApplicationProviders();
      if (signal.aborted) {
        return;
      }

      if (error instanceof ApplicationInitializerRejected) {
        this.fail(createApplicationException(error.failure, 'application.activation-failed'));
        throw error.failure.cause;
      }

      const failure = captureRuntimeFailure(error, createApplicationRuntimeSource('initialize'));

      await reportRuntimeFailure(
        this.scope.get(ApplicationReportDispatcherInterface),
        failure,
        { kind: 'application' },
        'application.activation-failed',
        'failed',
      );
      this.fail(createApplicationException(failure, 'application.activation-failed'));
      throw failure.cause;
    }
  }

  private async prepareApplicationProviders(signal: AbortSignal): Promise<void> {
    const providers = new ProviderPipeline(this.scope, this.config.providersValue, { kind: 'application' });
    this.applicationProviders = providers;
    const context = { params: {}, props: {}, scope: this.scope, signal };

    await providers.prepare(context);
    signal.throwIfAborted();
    await providers.activate(context);
    signal.throwIfAborted();
    providers.commit();
  }

  private disposeApplicationProviders(): Promise<void> {
    this.applicationProvidersDisposal ??= this.applicationProviders?.dispose() ?? Promise.resolve();

    return this.applicationProvidersDisposal;
  }

  private async executeInitializerDeclaration(
    declaration: ApplicationInitializerDeclaration,
    signal: AbortSignal,
  ): Promise<void> {
    if (declaration instanceof ApplicationInitializerGroup) {
      await Promise.all(
        declaration.initializers.map((initializer) => {
          return this.executeInitializer(initializer, signal);
        }),
      );
      return;
    }

    await this.executeInitializer(declaration, signal);
  }

  private async executeInitializer(initializerToken: ApplicationInitializerToken, signal: AbortSignal): Promise<void> {
    const initializer = this.resolveInitializer(initializerToken);
    const context = this.scope.createContext(signal);

    const result = await executeRuntimeOperation({
      guard: createRuntimeRevisionGuard(this.session),
      operation: () =>
        executeRuntimeParticipant(
          {
            operation: 'execute',
            owner: { kind: 'application' },
            participant: {
              kind: 'initializer',
              token: initializerToken,
            },
          },
          () => initializer.execute(context),
        ),
      signal,
      source: createApplicationRuntimeSource('initialize'),
    });

    switch (result.type) {
      case 'completed':
      case 'interrupted':
        return;
      case 'rejected':
        throw new ApplicationInitializerRejected(captureRuntimeFailure(result.error, result.source));
      case 'failed':
        return throwRuntimeOperationError(result.failure.cause, result.failure.source);
      case 'escalated':
        return throwRuntimeOperationError(result.failure.cause, result.failure.source);
    }
  }

  private resolveInitializer(initializerToken: ApplicationInitializerToken): ApplicationInitializerInterface {
    if (isAutoBindableApplicationScope(this.scope) && !this.scope.has(initializerToken)) {
      this.assertInitializerToken(initializerToken);
      this.scope.bindSelf(initializerToken as DependencyConstructor<ApplicationInitializerInterface>);
    }

    return this.scope.get(initializerToken);
  }

  private async navigateBridgeRequest(request: NavigationRequest): Promise<boolean> {
    const navigation = resolveNavigateRequest(this.requireNavigateService(), request);

    return this.executeNavigation(navigation, {
      source: 'external',
      blockersConfirmed: false,
      resetHistory: request.history === 'reset',
      trigger: 'bridge-request',
    });
  }

  private async restoreBridgeLocation(
    location: RouterBridgeLocationInterface,
    context: RouterBridgeRestoreContextInterface,
  ): Promise<boolean> {
    if (!context.blockersConfirmed && this.isBackwardBridgeLocation(location) && (await this.handleBack())) {
      return false;
    }

    const entry = location.entryId ? this.navigationHistory.find(location.entryId) : null;
    const navigation = resolveRouterBridgeLocation(this.config.routerValue, location);

    if (entry) {
      return this.restoreHistoryEntry(entry.id, navigation, context.blockersConfirmed);
    }

    return this.executeNavigation(navigation, {
      source: 'external',
      blockersConfirmed: context.blockersConfirmed,
      trigger: 'restore',
    });
  }

  private async confirmBridgeLocation(location: RouterBridgeLocationInterface, signal: AbortSignal): Promise<boolean> {
    if (this.isBackwardBridgeLocation(location) && (await this.handleBack())) {
      return false;
    }

    return this.getRouterRuntime().confirm(
      resolveRouterBridgeLocation(this.config.routerValue, location),
      this.scope.createContext(signal),
    );
  }

  private isBackwardBridgeLocation(location: RouterBridgeLocationInterface): boolean {
    if (!location.entryId) return false;

    const entries = this.navigationHistory.snapshot();
    const targetIndex = entries.findIndex((entry) => entry.id === location.entryId);

    return targetIndex >= 0 && targetIndex < entries.length - 1;
  }

  private cancelPendingNavigation(): boolean {
    if (this.navigationSnapshot.pending === null || this.navigationAbortController === null) {
      return false;
    }

    this.navigationAbortController.abort(new Error('Навигация отменена Back operation.'));
    return true;
  }

  private async backNavigation(): Promise<boolean> {
    if (this.cancelPendingNavigation()) return true;

    const linkedSignal = createLinkedAbortController(this.applicationAbortController.signal);

    try {
      if (await this.handleBack()) return true;

      const target = this.navigationHistory.previous();

      if (!target) return false;

      if (target.activation === null) {
        return this.executeNavigation(target.navigation, {
          source: 'external',
          blockersConfirmed: false,
          historyTargetId: target.id,
          trigger: 'history',
        });
      }

      if (!(await this.getRouterRuntime().confirmActivation(target.activation, linkedSignal.controller.signal))) {
        return false;
      }

      this.getRouterRuntime().cancelRequests();
      await this.getRouterRuntime().focusActivation(
        target.activation,
        target.navigation,
        linkedSignal.controller.signal,
      );

      const mutation = this.navigationHistory.pop(target.id);

      if (!mutation) return false;

      this.setNavigationSnapshot(mutation.current.navigation, null);
      try {
        await this.routerBridge.commit(
          mutation.current.navigation,
          this.scope.createContext(linkedSignal.controller.signal, {
            history: this.createBridgeHistoryEntry('pop', mutation.current.id),
            locationAction: 'preserve',
            source: 'external',
          }),
        );
      } finally {
        await this.releaseRouterActivations(mutation.released);
      }
      return true;
    } finally {
      linkedSignal.dispose();
    }
  }

  private handleBack(): Promise<boolean> {
    const activation = this.getRouterRuntime().getFocusedActivation();

    if (!activation) return Promise.resolve(false);

    const boundaries = activation
      .getRouteRuntimes()
      .map((runtime) => runtime.getBackBoundary())
      .reverse();

    return this.scope.get(BackRuntimeInterface).handle(boundaries);
  }

  private async closeNavigation(navigation: NavigationState): Promise<void> {
    const previous = this.navigationHistory.previous();
    const ownerEntryId = previous && areNavigationStatesEqual(previous.navigation, navigation) ? previous.id : null;

    await this.executeNavigation(navigation, {
      source: 'internal',
      blockersConfirmed: false,
      historyTargetId: ownerEntryId,
      replaceCurrent: ownerEntryId === null,
      trigger: 'close',
    });
  }

  private async restoreHistoryEntry(
    entryId: string,
    navigation: NavigationState,
    blockersConfirmed: boolean,
  ): Promise<boolean> {
    const entry = this.navigationHistory.find(entryId);

    if (!entry) return false;
    if (this.navigationHistory.current?.id === entry.id) return true;

    if (entry.activation === null) {
      return this.executeNavigation(navigation, {
        source: 'external',
        blockersConfirmed,
        historyTargetId: entry.id,
        trigger: 'history',
      });
    }

    const linkedSignal = createLinkedAbortController(this.applicationAbortController.signal);

    try {
      if (
        !blockersConfirmed &&
        !(await this.getRouterRuntime().confirmActivation(entry.activation, linkedSignal.controller.signal))
      ) {
        return false;
      }

      await this.getRouterRuntime().focusActivation(entry.activation, entry.navigation, linkedSignal.controller.signal);
      const mutation = this.navigationHistory.pop(entry.id);

      if (!mutation) return false;

      this.setNavigationSnapshot(mutation.current.navigation, null);
      try {
        await this.routerBridge.commit(
          mutation.current.navigation,
          this.scope.createContext(linkedSignal.controller.signal, {
            history: this.createBridgeHistoryEntry('pop', mutation.current.id),
            locationAction: 'preserve',
            source: 'external',
          }),
        );
      } finally {
        await this.releaseRouterActivations(mutation.released);
      }
      return true;
    } finally {
      linkedSignal.dispose();
    }
  }

  private executeNavigation(
    navigation: NavigationState,
    {
      source = 'internal',
      blockersConfirmed = false,
      historyTargetId = null,
      replaceCurrent = false,
      sessionBoundary = null,
      allowActivationReuse = true,
      resetHistory = false,
      trigger = 'target',
    }: {
      readonly source?: RouterBridgeNavigationSource;
      readonly blockersConfirmed?: boolean;
      readonly historyTargetId?: string | null;
      readonly replaceCurrent?: boolean;
      readonly sessionBoundary?: ApplicationSessionBoundary | null;
      readonly allowActivationReuse?: boolean;
      readonly resetHistory?: boolean;
      readonly trigger?: NavigationTrigger;
    } = {},
  ): Promise<boolean> {
    const request: ApplicationNavigationRequest = Object.freeze({
      blockersConfirmed,
      historyTargetId,
      navigation,
      replaceCurrent,
      resetHistory,
      sessionBoundary,
      source,
    });

    if (this.navigationPromise && this.navigationRequest && isSameNavigationRequest(this.navigationRequest, request)) {
      return this.navigationPromise;
    }

    if (
      !blockersConfirmed &&
      this.scope.has(NavigationBlockerRuntimeInterface) &&
      this.scope.get(NavigationBlockerRuntimeInterface).hasAcceptedDecision()
    ) {
      return Promise.resolve(false);
    }

    const operation = createNavigationOperation(trigger, source, navigation);
    const previous = this.navigationPromise;

    this.navigationAbortController?.abort(new Error('Навигация заменена новым переходом.'));

    const linkedSignal = createLinkedAbortController(this.applicationAbortController.signal);
    const abortController = linkedSignal.controller;
    const cancelRequests = (): void => {
      const { navigation: current, pending } = this.navigationSnapshot;
      if (!pending || (current && matchesNavigationState(current, pending) && matchesNavigationState(pending, current)))
        return;
      this.scope.get(RequestExecutor).cancelAll();
    };
    abortController.signal.addEventListener('abort', cancelRequests, { once: true });

    this.navigationAbortController = abortController;
    const promise = (async () => {
      await previous?.catch(() => undefined);

      if (abortController.signal.aborted) {
        return false;
      }

      return await this.runNavigation(navigation, abortController.signal, 0, {
        source,
        blockersConfirmed,
        historyTargetId,
        replaceCurrent,
        sessionBoundary,
        allowActivationReuse,
        resetHistory,
        operation,
      });
    })().finally(() => {
      if (this.scope.has(NavigationBlockerRuntimeInterface)) {
        this.scope.get(NavigationBlockerRuntimeInterface).complete();
      }

      abortController.signal.removeEventListener('abort', cancelRequests);
      linkedSignal.dispose();

      if (this.navigationAbortController === abortController) {
        this.navigationAbortController = null;
      }

      if (this.navigationPromise === promise) {
        this.navigationPromise = null;
        this.navigationRequest = null;
        this.setPendingNavigation(null);
      }
    });

    this.navigationPromise = promise;
    this.navigationRequest = request;

    return promise;
  }

  private confirmNavigation(
    leavingBoundaries: readonly NavigationBlockerBoundary[],
    signal: AbortSignal,
  ): Promise<boolean> {
    if (!this.scope.has(NavigationBlockerRuntimeInterface)) {
      return Promise.resolve(true);
    }

    return this.scope.get(NavigationBlockerRuntimeInterface).confirm(leavingBoundaries, signal);
  }

  private shouldBlockUnload(): boolean {
    return (
      this.scope.has(NavigationBlockerRuntimeInterface) &&
      this.scope.get(NavigationBlockerRuntimeInterface).shouldBlockUnload()
    );
  }

  private async runNavigation(
    navigation: NavigationState,
    signal: AbortSignal,
    redirectDepth: number,
    {
      source,
      blockersConfirmed,
      historyTargetId,
      replaceCurrent,
      sessionBoundary,
      allowActivationReuse,
      resetHistory,
      locationAction = source === 'internal' ? 'apply' : 'preserve',
      operation,
    }: {
      readonly source: RouterBridgeNavigationSource;
      readonly blockersConfirmed: boolean;
      readonly historyTargetId: string | null;
      readonly replaceCurrent: boolean;
      readonly sessionBoundary: ApplicationSessionBoundary | null;
      readonly allowActivationReuse: boolean;
      readonly resetHistory: boolean;
      readonly locationAction?: RouterBridgeLocationAction;
      readonly operation: NavigationOperation;
    },
  ): Promise<boolean> {
    if (redirectDepth > MAX_POLICY_REDIRECT_DEPTH) {
      throw new Error('Policy navigation превысила допустимую глубину redirect.');
    }

    let navigationAccepted = false;
    const prepareContext = this.scope.createContext(signal, {
      blockersConfirmed,
      navigationOperation: operation,
      onNavigationAccepted: (acceptedNavigation: NavigationState): void => {
        if (navigationAccepted) return;

        navigationAccepted = true;
        this.setPendingNavigation(acceptedNavigation);
      },
    });
    const result =
      sessionBoundary || !allowActivationReuse
        ? await this.getRouterRuntime().restart(navigation, prepareContext)
        : await this.getRouterRuntime().prepare(navigation, prepareContext);

    if (result.type === 'interrupted') {
      return false;
    }

    const resolvedNavigation = result.type === 'decision' ? result.navigation : result.transition.navigation;
    const resolvedLocationAction =
      resolvedNavigation.boundary === null && !areNavigationAddressesEqual(navigation.root, resolvedNavigation.root)
        ? 'apply'
        : locationAction;

    this.setPendingNavigation(resolvedNavigation);

    if (result.type === 'decision') {
      return await this.applyNavigationDecision(result.decision, result.navigation, signal, redirectDepth, {
        source,
        blockersConfirmed,
        historyTargetId,
        replaceCurrent,
        sessionBoundary,
        allowActivationReuse,
        resetHistory,
        locationAction: resolvedLocationAction,
        operation,
      });
    }

    const { transition } = result;
    let committed = false;

    try {
      const activation = await transition.commit();
      committed = true;
      const historyCommit = this.commitNavigationHistory(
        transition.navigation,
        activation,
        historyTargetId,
        replaceCurrent,
        resetHistory || sessionBoundary !== null,
      );

      try {
        let bridgeCommit: Promise<void> | void;

        try {
          if (signal.aborted) return false;

          bridgeCommit = this.routerBridge.commit(
            transition.navigation,
            this.scope.createContext(signal, {
              history: historyCommit.history,
              locationAction: resolvedLocationAction,
              source,
            }),
          );
        } finally {
          transition.publish();
        }

        await bridgeCommit;

        this.setNavigationSnapshot(
          transition.navigation,
          transition.navigation.boundary === null ? null : NOT_FOUND_DECISION,
        );
        await transition.complete({ signal });
      } finally {
        await this.releaseRouterActivations(historyCommit.released);
      }
      return true;
    } catch (error) {
      if (!committed) {
        await transition.discard().catch(() => undefined);
      }

      if (signal.aborted) {
        return false;
      }

      throw error;
    }
  }

  private commitNavigationHistory(
    navigation: NavigationState,
    activation: RouterRuntimeActivation<TPresentation>,
    historyTargetId: string | null = null,
    replaceCurrent = false,
    resetHistory = false,
  ): ApplicationNavigationHistoryCommit<TPresentation> {
    const action = this.resolveNavigationHistoryAction(
      navigation,
      activation,
      historyTargetId,
      replaceCurrent,
      resetHistory,
    );
    const mutation = this.mutateNavigationHistory(navigation, activation, action, historyTargetId);

    if (!mutation) {
      throw new Error('Navigation history target отсутствует во время restore commit.');
    }

    const released = new Set(mutation.released);

    if (this.routerBridge.runtimeRetention === 'release') {
      for (const inactive of this.navigationHistory.releaseInactiveActivations()) {
        released.add(inactive);
      }
    }

    return Object.freeze({
      history: this.createBridgeHistoryEntry(action, mutation.current.id),
      released: Object.freeze([...released]),
    });
  }

  private resolveNavigationHistoryAction(
    navigation: NavigationState,
    activation: RouterRuntimeActivation<TPresentation>,
    historyTargetId: string | null,
    replaceCurrent: boolean,
    resetHistory: boolean,
  ): RouterBridgeHistoryEntryInterface['action'] {
    if (resetHistory) return 'reset';
    if (historyTargetId) return 'pop';
    const current = this.navigationHistory.current;
    if (current === null || replaceCurrent || navigation.replace) return 'replace';
    return current.activation === activation ? 'update' : 'push';
  }

  private mutateNavigationHistory(
    navigation: NavigationState,
    activation: RouterRuntimeActivation<TPresentation>,
    action: RouterBridgeHistoryEntryInterface['action'],
    historyTargetId: string | null,
  ): NavigationHistoryMutation<RouterRuntimeActivation<TPresentation>> | null {
    if (action === 'reset') return this.navigationHistory.reset(navigation, activation);
    if (historyTargetId) return this.navigationHistory.restore(historyTargetId, navigation, activation);
    if (action === 'push') return this.navigationHistory.push(navigation, activation);
    if (action === 'replace') return this.navigationHistory.replace(navigation, activation);
    return this.navigationHistory.updateCurrent(navigation);
  }

  private async releaseRouterActivations(
    activations: readonly RouterRuntimeActivation<TPresentation>[],
  ): Promise<void> {
    await Promise.all(activations.map((activation) => this.getRouterRuntime().releaseActivation(activation)));
  }

  private createBridgeHistoryEntry(
    action: RouterBridgeHistoryEntryInterface['action'],
    id: string,
  ): RouterBridgeHistoryEntryInterface {
    const entries = this.navigationHistory.snapshot();
    const index = entries.findIndex((entry) => entry.id === id);

    if (index < 0) throw new Error('Navigation history entry отсутствует в core history.');

    return Object.freeze({ action, id, index, length: entries.length });
  }

  private async applyNavigationDecision(
    decision: PolicyBoundaryDecision,
    navigation: NavigationState,
    signal: AbortSignal,
    redirectDepth: number,
    {
      source,
      blockersConfirmed,
      historyTargetId,
      replaceCurrent,
      sessionBoundary,
      allowActivationReuse,
      resetHistory,
      locationAction,
      operation,
    }: {
      readonly source: RouterBridgeNavigationSource;
      readonly blockersConfirmed: boolean;
      readonly historyTargetId: string | null;
      readonly replaceCurrent: boolean;
      readonly sessionBoundary: ApplicationSessionBoundary | null;
      readonly allowActivationReuse: boolean;
      readonly resetHistory: boolean;
      readonly locationAction: RouterBridgeLocationAction;
      readonly operation: NavigationOperation;
    },
  ): Promise<boolean> {
    switch (decision.type) {
      case 'continue':
        throw new Error('RouterRuntime не должен возвращать continue как terminal decision.');
      case 'error':
        throw decision.error;
      case 'redirect': {
        if (decision.saveCurrentLocation && (sessionBoundary?.allowSaveCurrentLocation ?? true)) {
          this.savedNavigationState = navigation;
        }

        const target = resolveCoreNavigation(
          this.config.routerValue,
          decision.to,
          {
            params: decision.params,
            replace: decision.replace,
          },
          this.navigationSnapshot.navigation,
        );

        this.setPendingNavigation(target);
        return await this.runNavigation(target, signal, redirectDepth + 1, {
          source,
          blockersConfirmed,
          historyTargetId: null,
          replaceCurrent,
          sessionBoundary,
          allowActivationReuse,
          resetHistory,
          locationAction: 'apply',
          operation: createNavigationOperation('redirect', source, target, operation),
        });
      }
      case 'redirect-to-saved-location': {
        const saved = this.savedNavigationState;

        this.savedNavigationState = undefined;

        const target = saved
          ? Object.freeze({ ...saved, replace: decision.replace })
          : resolveCoreRootNavigation(
              this.config.routerValue,
              { replace: decision.replace },
              this.navigationSnapshot.navigation,
            );

        this.setPendingNavigation(target);
        return await this.runNavigation(target, signal, redirectDepth + 1, {
          source,
          blockersConfirmed,
          historyTargetId: null,
          replaceCurrent,
          sessionBoundary,
          allowActivationReuse,
          resetHistory,
          locationAction: 'apply',
          operation: createNavigationOperation('redirect', source, target, operation),
        });
      }
      case 'forbidden':
      case 'not-found': {
        const activation = await this.getRouterRuntime().commitBoundary(
          navigation,
          decision.type,
          signal,
          sessionBoundary === null,
        );
        const historyCommit = this.commitNavigationHistory(
          navigation,
          activation,
          historyTargetId,
          replaceCurrent,
          resetHistory || sessionBoundary !== null,
        );

        try {
          await this.routerBridge.commit(
            navigation,
            this.scope.createContext(signal, {
              history: historyCommit.history,
              locationAction,
              source,
            }),
          );
        } finally {
          await this.releaseRouterActivations(historyCommit.released);
        }

        if (signal.aborted) {
          return false;
        }

        this.setNavigationSnapshot(navigation, decision);
        return true;
      }
    }
  }

  private async executeActionPolicyRedirect(decision: ApplicationActionRedirectDecision): Promise<void> {
    switch (decision.type) {
      case 'redirect': {
        if (decision.saveCurrentLocation) {
          this.savedNavigationState = this.navigationSnapshot.navigation;
        }

        const target = resolveCoreNavigation(
          this.config.routerValue,
          decision.to,
          {
            params: decision.params,
            replace: decision.replace,
          },
          this.navigationSnapshot.navigation,
        );

        await this.executeNavigation(target, { trigger: 'redirect' });
        return;
      }
      case 'redirect-to-saved-location': {
        const saved = this.savedNavigationState;

        this.savedNavigationState = undefined;

        const target = saved
          ? Object.freeze({ ...saved, replace: decision.replace })
          : resolveCoreRootNavigation(
              this.config.routerValue,
              { replace: decision.replace },
              this.navigationSnapshot.navigation,
            );

        await this.executeNavigation(target, { trigger: 'redirect' });
      }
    }
  }

  private captureSessionBoundary(change: SessionRuntimeStateChange): void {
    const navigation =
      this.navigationSnapshot.navigation ??
      (change.cause === 'expiration' || this.navigationRequest?.sessionBoundary
        ? (this.navigationSnapshot.pending ?? this.navigationRequest?.navigation)
        : undefined) ??
      this.pendingSessionBoundary?.navigation;

    if (navigation === undefined) {
      return;
    }

    const explicitSignOut =
      change.cause === 'state-change' && change.previousPhase === 'authenticated' && change.phase === 'anonymous';

    this.pendingSessionBoundary = Object.freeze({
      allowSaveCurrentLocation: (this.pendingSessionBoundary?.allowSaveCurrentLocation ?? true) && !explicitSignOut,
      navigation,
      revision: change.revision,
    });

    // Capture the target before abort cleanup clears the first navigation.
    // Release it before session refresh waits for the navigation to settle.
    this.navigationAbortController?.abort(new Error('Навигация прервана изменением session.'));

    if (explicitSignOut) {
      this.savedNavigationState = undefined;
    }
  }

  private async refreshRuntime(): Promise<void> {
    while (this.navigationPromise) {
      await this.navigationPromise.catch(() => undefined);
    }

    if (this.state === 'disposed' || this.state === 'disposing') {
      return;
    }

    const sessionBoundary = this.pendingSessionBoundary;
    const navigation = this.navigationSnapshot.navigation ?? sessionBoundary?.navigation;

    if (!navigation) {
      return;
    }

    if (sessionBoundary !== null) {
      this.pendingSessionBoundary = null;

      await this.executeNavigation(
        Object.freeze({
          ...navigation,
          initiator: null,
          replace: true,
          revalidation: null,
        }),
        {
          source: 'internal',
          blockersConfirmed: false,
          historyTargetId: null,
          replaceCurrent: false,
          sessionBoundary,
          trigger: 'session',
        },
      );
      return;
    }

    if (this.navigationSnapshot.decision !== null) {
      await this.executeNavigation(
        Object.freeze({
          ...navigation,
          replace: true,
          revalidation: Object.freeze({ kind: 'branch' }),
        }),
        { trigger: 'recovery' },
      );
      return;
    }

    const linkedSignal = createLinkedAbortController(this.applicationAbortController.signal);

    try {
      const result = await this.getRouterRuntime().refresh(this.scope.createContext(linkedSignal.controller.signal));

      if (linkedSignal.controller.signal.aborted) {
        return;
      }

      if (this.navigationSnapshot.navigation !== navigation) {
        return;
      }

      switch (result.type) {
        case 'refreshed':
          if (this.navigationSnapshot.decision !== null) {
            this.setNavigationSnapshot(navigation, null);
          }
          return;
        case 'retry-navigation':
          await this.executeNavigation(
            Object.freeze({
              ...navigation,
              replace: true,
              revalidation: Object.freeze({ kind: 'branch' }),
            }),
            { trigger: 'recovery' },
          );
          return;
        case 'decision':
          if (result.decision.type === 'error') {
            throw result.decision.error;
          }

          await this.executeActionPolicyRedirect(result.decision);
      }
    } finally {
      linkedSignal.dispose();
    }
  }

  private async retryNavigationException(): Promise<void> {
    if (this.state !== 'ready') {
      throw new Error('Повтор navigation exception доступен только для готового приложения.');
    }

    await this.navigationPromise?.catch(() => undefined);

    const navigation = this.navigationSnapshot.navigation;

    if (!navigation) {
      return;
    }

    await this.executeNavigation(
      Object.freeze({
        ...navigation,
        replace: true,
        revalidation: null,
      }),
      {
        source: 'internal',
        blockersConfirmed: false,
        historyTargetId: null,
        replaceCurrent: true,
        sessionBoundary: null,
        allowActivationReuse: true,
        trigger: 'recovery',
      },
    );
  }

  private setNavigationSnapshot(navigation: NavigationState, decision: ApplicationNavigationDecision | null): void {
    this.scope.syncLocation(navigation);
    this.navigationSnapshot = Object.freeze({
      decision,
      navigation,
      pending: this.navigationSnapshot.pending,
    });

    this.notifyNavigationListeners();
  }

  private setPendingNavigation(pending: NavigationState | null): void {
    if (this.navigationSnapshot.pending === pending) {
      return;
    }

    this.navigationSnapshot = Object.freeze({
      ...this.navigationSnapshot,
      pending,
    });

    this.notifyNavigationListeners();
  }

  private notifyNavigationListeners(): void {
    for (const listener of this.navigationListeners) {
      listener();
    }
  }

  private assertInitializerToken(initializerToken: ApplicationInitializerToken): void {
    if (!isApplicationInitializerToken(initializerToken)) {
      throw new Error('Initializer class must be decorated with @Initializer().');
    }
  }

  private requireNavigateService(): NavigateServiceInterface {
    if (!this.navigateService) {
      throw new Error('Навигация приложения недоступна.');
    }

    return this.navigateService;
  }

  private fail(exception: RuntimeException): void {
    this.setLifecycle('failed', exception);
  }

  private reportFailure(
    failure: ReturnType<typeof captureRuntimeFailure>,
    disposition: 'application.activation-failed' | 'cleanup.contained',
    ownerState: string,
  ): void {
    try {
      void reportRuntimeFailure(
        this.scope.get(ApplicationReportDispatcherInterface),
        failure,
        { kind: 'application' },
        disposition,
        ownerState,
      );
    } catch (cause) {
      globalThis.console.error({
        cause,
        runtimeFailure: failure,
      });
    }
  }

  private setState(state: ApplicationLifecyclePhase): void {
    this.setLifecycle(state, null);
  }

  private setLifecycle(state: ApplicationLifecyclePhase, exception: RuntimeException | null): void {
    this.state = state;
    this.lifecycleSnapshot = {
      exception,
      phase: state,
    };

    for (const listener of this.listeners) {
      listener();
    }
  }
}

const isAutoBindableApplicationScope = (
  scope: ApplicationScope,
): scope is ApplicationScope & AutoBindableApplicationScope => {
  return (
    'bindSelf' in scope && 'has' in scope && typeof scope.bindSelf === 'function' && typeof scope.has === 'function'
  );
};

const createApplicationRuntimeSource = (operation: string): RuntimeFailureSource => {
  return {
    operation,
    owner: { kind: 'application' },
    participant: { kind: 'runtime' },
  };
};

class ApplicationInitializerRejected extends Exception {
  constructor(readonly failure: ReturnType<typeof captureRuntimeFailure>) {
    super('Application initializer was rejected by an expected operation result.', { cause: failure.cause });
  }
}

const createApplicationException = (
  failure: ReturnType<typeof captureRuntimeFailure>,
  disposition: 'application.activation-failed' | 'application.failed',
): RuntimeException => {
  return createRuntimeException(failure, {
    disposition,
    owner: { kind: 'application' },
    phase: 'failed',
  });
};

const createLinkedAbortController = (signal: AbortSignal) => {
  const controller = new AbortController();
  const abort = (): void => controller.abort(signal.reason);

  if (signal.aborted) {
    abort();
  } else {
    signal.addEventListener('abort', abort, { once: true });
  }

  return {
    controller,
    dispose: () => signal.removeEventListener('abort', abort),
  };
};

const isSameNavigationRequest = (left: ApplicationNavigationRequest, right: ApplicationNavigationRequest): boolean =>
  left.source === right.source &&
  left.blockersConfirmed === right.blockersConfirmed &&
  left.historyTargetId === right.historyTargetId &&
  left.replaceCurrent === right.replaceCurrent &&
  left.resetHistory === right.resetHistory &&
  left.sessionBoundary === right.sessionBoundary &&
  areNavigationStatesEqual(left.navigation, right.navigation) &&
  hasSameNavigationMetadata(left.navigation, right.navigation);

const areNavigationAddressesEqual = (left: NavigationRouterState, right: NavigationRouterState): boolean => {
  const leftAddress = collectNavigationAddress(left);
  const rightAddress = collectNavigationAddress(right);

  if (
    leftAddress.length !== rightAddress.length ||
    !leftAddress.every((segment, index) => Object.is(segment, rightAddress[index])) ||
    !areNavigationQueriesEqual(left.query, right.query)
  ) {
    return false;
  }

  if (left.child === null || right.child === null) {
    return left.child === right.child;
  }

  return areNavigationAddressesEqual(left.child, right.child);
};

const collectNavigationAddress = (state: NavigationRouterState): readonly unknown[] =>
  state.path.flatMap((entry) =>
    (getRouteDefinition(entry.route).address?.segments ?? []).map((segment) =>
      typeof segment === 'string' ? segment : entry.params[segment.name],
    ),
  );

const hasSameNavigationMetadata = (left: NavigationState, right: NavigationState): boolean =>
  left.replace === right.replace &&
  Object.is(left.state, right.state) &&
  isSameNavigationBoundary(left.boundary, right.boundary) &&
  isSameNavigationInitiator(left.initiator, right.initiator) &&
  isSameNestedAddress(left.pendingNestedAddress, right.pendingNestedAddress) &&
  isSameNavigationRevalidation(left.revalidation, right.revalidation);

const isSameNavigationBoundary = (left: NavigationState['boundary'], right: NavigationState['boundary']): boolean =>
  left === right ||
  (left !== null &&
    right !== null &&
    left.type === right.type &&
    left.router === right.router &&
    left.route === right.route);

const isSameNavigationInitiator = (left: NavigationState['initiator'], right: NavigationState['initiator']): boolean =>
  left === right || (left !== null && right !== null && left.kind === right.kind && left.runtimeId === right.runtimeId);

const isSameNestedAddress = (
  left: NavigationState['pendingNestedAddress'],
  right: NavigationState['pendingNestedAddress'],
): boolean =>
  left === right ||
  (right !== null &&
    left?.address.length === right.address.length &&
    left.address.every((segment, index) => segment === right.address[index]) &&
    areNavigationQueriesEqual(left.query, right.query));

const isSameNavigationRevalidation = (
  left: NavigationState['revalidation'],
  right: NavigationState['revalidation'],
): boolean => {
  if (left === right) return true;
  if (left === null || right === null || left.kind !== right.kind) return false;

  return left.kind !== 'router' || (right.kind === 'router' && left.router === right.router);
};

const MAX_POLICY_REDIRECT_DEPTH = 32;
const NOT_FOUND_DECISION = Object.freeze({ type: 'not-found' as const });
