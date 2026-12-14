import { isLoaderFailure, RuntimeRetryOperations, type RuntimeRetryOperation } from '../../operation/runtime-retry';
import { ControllerLoaderTransfer } from '../../../controller/runtime/controller-loader-transfer';
import { SessionRuntimeStateInterface } from '../../../application/session/session-runtime-state';
import { ApplicationReportDispatcherInterface } from '../../../application/reporting/application-report';
import type { ControllerArgs, RuntimeController, WithParams, WithProps } from '../../../controller/contract/controller';
import {
  createControllerLoaderData,
  getControllerLoaderData,
  mergeControllerLoaderData,
  type ControllerLoaderData,
} from '../../../controller/data/controller-loader-data';
import { invokeControllerMethod } from '../../../controller/runtime/controller-method-invoker';
import type { DependencyToken } from '../../../di/token/dependency-token';
import { executeGuardedMethod } from '../../../guard/runtime/guard-method-executor';
import { RevalidateServiceInterface } from '../../../revalidate/contract/revalidate-service';
import { RuntimeRevalidateService } from '../../../revalidate/runtime/revalidate-service';
import {
  LoaderTransactionService,
  commitLoaderData,
  discardLoaderData,
  settleLoaderTasks,
} from '../../../controller/runtime/loader-transaction';
import { resolveRuntimeRevalidateState } from '../../../revalidate/runtime/revalidate-state';
import { isRuntimeExceptionSignal } from '../../exception/runtime-exception';
import {
  reportRuntimeFailure,
  type RuntimeFailure,
  type RuntimeFailureDisposition,
  type RuntimeFailureSource,
  type RuntimeOwner,
} from '../../failure/runtime-failure';
import { captureRuntimeFailure } from '../../failure/runtime-failure-signal';
import { createRuntimeException, type RuntimeException } from '../../exception/runtime-exception';
import {
  createRuntimeCompletionRevisionGuard,
  createRuntimeRevisionGuard,
  executeRuntimeOperation,
  executeRuntimeParticipant,
  type RuntimeOperationGuard,
  type RuntimeOperationResult,
} from '../../operation/runtime-operation';
import { RuntimeOperationCoordinator } from '../../operation/runtime-operation-coordinator';
import { createRuntimeExecution } from '../../operation/runtime-execution';
import { ProviderPipeline, type ProviderPipelineContext } from '../../provider/provider-pipeline';
import type { RuntimeScope } from '../../scope/base/runtime-scope';
import type { BindingRegistryInterface } from '../../../di/binding/binding-registry';
import type { ProviderToken } from '../../provider/provider-token';

import { ControllerOwnerStateMachine, type ControllerOwnerPhase } from '../controller-owner-state-machine';
import { createControllerResourceRuntime, type ControllerResourceRuntime } from '../controller-resources';

export interface ControllerOwnerDefinition<TProps extends object> {
  readonly providers: readonly ProviderToken<TProps>[];
}

export interface ActiveControllerOwnerRuntime<TProps extends object = object> {
  readonly controllers: Map<DependencyToken<unknown>, RuntimeController>;
  readonly definition: ControllerOwnerDefinition<TProps>;
  loaderData: ControllerLoaderData;
  loaderTransfer?: ControllerLoaderTransfer;
  readonly owner: RuntimeOwner;
  readonly providerPipeline: ProviderPipeline<TProps>;
  readonly scope: RuntimeScope;
  readonly resources: ControllerResourceRuntime;
}

export interface ControllerOwnerRuntimeLoadOptions {
  readonly signal?: AbortSignal;
}

export interface ControllerOwnerRuntimeActionOptions {
  readonly signal?: AbortSignal;
}

export interface ControllerOwnerRuntimeActionState<TResult = unknown> {
  readonly data: TResult | undefined;
  readonly error: unknown;
  readonly inProcess: boolean;
}

export interface ControllerOwnerRuntimeRevalidateOptions {
  readonly restartCollections?: boolean;
  readonly controllerToken?: DependencyToken<unknown>;
  readonly signal?: AbortSignal;
}

export interface ControllerOwnerRuntimeRevalidateState {
  readonly error: unknown;
  readonly inProcess: boolean;
}

export interface ControllerOwnerRuntimeSnapshot {
  readonly exception: RuntimeException | null;
  readonly phase: ControllerOwnerPhase;
}

type ControllerOwnerRuntimeListener = () => void;

interface WidgetRevalidateTask<TProps extends object> {
  readonly result: Promise<boolean>;
  readonly controllerToken: DependencyToken<unknown> | undefined;
  readonly runtime: ActiveControllerOwnerRuntime<TProps>;
  readonly promise: Promise<void>;
}

export abstract class ControllerOwnerRuntime<TProps extends object = Record<string, never>> {
  private readonly actionAbortControllers = new Map<DependencyToken<unknown>, AbortController>();
  private readonly actionStates = new Map<DependencyToken<unknown>, ControllerOwnerRuntimeActionState>();
  private readonly actionTasks = new Set<Promise<unknown>>();
  private readonly disposedRuntimes = new WeakSet<ActiveControllerOwnerRuntime<TProps>>();
  private readonly listeners = new Set<ControllerOwnerRuntimeListener>();
  private readonly reporter: ApplicationReportDispatcherInterface;
  private readonly revalidateStates = new Map<DependencyToken<unknown>, ControllerOwnerRuntimeRevalidateState>();
  private readonly revalidateTasks = new Set<WidgetRevalidateTask<TProps>>();
  private readonly stateMachine = new ControllerOwnerStateMachine();

  private failedLoad: { readonly runtime: ActiveControllerOwnerRuntime<TProps>; readonly props: TProps } | null = null;
  private invocationRevision = 0;
  private readonly retryOperations = new RuntimeRetryOperations();
  private retryPresentation: ControllerOwnerRuntimeSnapshot | null = null;
  private retryAbortController: AbortController | null = null;
  private activeRuntime: ActiveControllerOwnerRuntime<TProps> | null = null;
  private disposePromise: Promise<void> | null = null;
  private loadAbortController: AbortController | null = null;
  private loadPromise: Promise<void> | null = null;
  private propsRevision = 0;
  private revalidateAbortController: AbortController | null = null;
  private revalidateOperationCounter = 0;
  private revalidateQueue: Promise<void> = Promise.resolve();
  private revalidateRevision = 0;
  private revalidateState: ControllerOwnerRuntimeRevalidateState = DEFAULT_REVALIDATE_STATE;
  private snapshot: ControllerOwnerRuntimeSnapshot = this.stateMachine.getSnapshot();

  constructor(
    private readonly ownerScope: RuntimeScope,
    private readonly definition: ControllerOwnerDefinition<TProps>,
    private props: TProps,
    private readonly owner: RuntimeOwner,
    private readonly failureDisposition: RuntimeFailureDisposition,
  ) {
    this.reporter = ownerScope.get(ApplicationReportDispatcherInterface);
  }

  protected abstract createScope(registerBindings: (registry: BindingRegistryInterface) => void): RuntimeScope;

  protected abstract activateScope(scope: RuntimeScope): void;

  protected disposeScope(scope: RuntimeScope): void {
    scope.dispose();
  }

  action<TPayload = unknown>(
    controllerToken: DependencyToken<unknown>,
    payload: TPayload,
    options: ControllerOwnerRuntimeActionOptions = {},
  ): Promise<unknown> {
    return this.runAction(controllerToken, payload, options, this.props);
  }

  private runAction<TPayload>(
    controllerToken: DependencyToken<unknown>,
    payload: TPayload,
    options: ControllerOwnerRuntimeActionOptions,
    props: TProps,
  ): Promise<unknown> {
    const task = this.ownerScope
      .get(RuntimeOperationCoordinator)
      .run(() => this.executeAction(controllerToken, payload, options, props));

    this.actionTasks.add(task);
    void task.then(
      () => this.actionTasks.delete(task),
      () => this.actionTasks.delete(task),
    );

    return task;
  }

  async dispose(): Promise<void> {
    this.invocationRevision++;
    if (this.disposePromise) {
      return this.disposePromise;
    }

    if (this.stateMachine.getSnapshot().phase === 'disposed') {
      return;
    }

    this.stateMachine.toDisposing();
    this.loadAbortController?.abort(new Error('Runtime владельца controllers освобождён.'));
    this.interruptRevalidation();
    this.abortActions();
    this.activeRuntime?.scope.suspendRequests();

    const runtime = this.activeRuntime ?? this.failedLoad?.runtime ?? null;
    runtime?.resources.beginRelease();
    this.retryAbortController?.abort();
    this.retryPresentation = null;
    this.failedLoad = null;
    this.activeRuntime = null;
    this.emit();

    this.disposePromise = this.finishDispose(runtime).finally(() => {
      this.stateMachine.toDisposed();
      this.emit();
    });

    return this.disposePromise;
  }

  getActionState<TResult = unknown>(
    controllerToken: DependencyToken<unknown>,
  ): ControllerOwnerRuntimeActionState<TResult> {
    return (this.actionStates.get(controllerToken) ??
      DEFAULT_ACTION_STATE) as ControllerOwnerRuntimeActionState<TResult>;
  }

  getController<TController>(controllerToken: DependencyToken<TController>): TController {
    const controller = this.activeRuntime?.controllers.get(controllerToken);

    if (!controller) {
      throw new Error('Контроллер владельца controllers недоступен.');
    }

    return controller as TController;
  }

  getLoaderData<TValue>(controllerToken: DependencyToken<unknown>): TValue {
    const runtime = this.activeRuntime;

    if (!runtime) {
      throw new Error('Данные загрузчика владельца controllers недоступны.');
    }

    return getControllerLoaderData<TValue>(runtime.loaderData, controllerToken);
  }

  getParams(): Readonly<Record<string, unknown>> {
    return EMPTY_PARAMS;
  }

  getProps(): TProps {
    return this.props;
  }

  getPropsRevision(): number {
    return this.propsRevision;
  }

  getRevalidateRevision(): number {
    return this.revalidateRevision;
  }

  getRevalidateState(controllerToken?: DependencyToken<unknown>): ControllerOwnerRuntimeRevalidateState {
    return resolveRuntimeRevalidateState(controllerToken, this.revalidateState, this.revalidateStates);
  }

  getScope(): RuntimeScope {
    const runtime = this.activeRuntime;

    if (!runtime) {
      throw new Error('Scope владельца controllers недоступен.');
    }

    return runtime.scope;
  }

  getSnapshot(): ControllerOwnerRuntimeSnapshot {
    return this.snapshot.phase !== 'failed' && this.retryPresentation ? this.retryPresentation : this.snapshot;
  }

  invoke<TValue>(controllerToken: DependencyToken<unknown>, method: string | symbol, args: readonly unknown[]): TValue {
    const runtime = this.getOperationalRuntime();
    const controller = runtime.controllers.get(controllerToken);

    if (!controller) {
      throw new Error('Контроллер владельца controllers недоступен.');
    }

    const revision = this.invocationRevision;
    const source: RuntimeFailureSource = {
      operation: `controller.${String(method)}`,
      owner: this.owner,
      participant: { kind: 'controller', token: controllerToken },
    };

    try {
      const value = this.ownerScope.get(RuntimeOperationCoordinator).run(() =>
        invokeControllerMethod<TValue>({
          args,
          controller,
          method,
          owner: this.owner,
          token: controllerToken,
        }),
      );

      if (isPromiseLike(value)) {
        return value.catch((error) =>
          this.handleInvocationError(error, runtime, revision, source, {
            kind: 'controller',
            run: () => this.invoke(controllerToken, method, args),
          }),
        ) as TValue;
      }

      return value;
    } catch (error) {
      return this.handleInvocationError(error, runtime, revision, source, {
        kind: 'controller',
        run: () => this.invoke(controllerToken, method, args),
      });
    }
  }

  load(options: ControllerOwnerRuntimeLoadOptions = {}): Promise<void> {
    const phase = this.stateMachine.getSnapshot().phase;

    if (phase === 'ready') {
      return Promise.resolve();
    }

    if (phase === 'disposing' || phase === 'disposed') {
      return Promise.reject(new Error('Runtime владельца controllers уже освобождён.'));
    }

    if (this.loadPromise) {
      return this.loadPromise;
    }

    const props = this.props;
    const revision = this.stateMachine.startLoading();
    const linkedAbortController = createLinkedAbortController(
      AbortSignal.any([this.ownerScope.getRequestSignal(), ...(options.signal ? [options.signal] : [])]),
    );
    const { abortController } = linkedAbortController;

    this.loadAbortController = abortController;
    this.emit();

    const promise = this.executeLoad(props, revision, abortController).finally(() => {
      linkedAbortController.dispose();

      if (this.loadAbortController === abortController) {
        this.loadAbortController = null;
      }

      if (this.loadPromise === promise) {
        this.loadPromise = null;
      }
    });

    this.loadPromise = promise;

    return promise;
  }

  revalidate(options: ControllerOwnerRuntimeRevalidateOptions = {}): Promise<void> {
    return this.scheduleRevalidation(options);
  }

  private scheduleRevalidation(
    options: ControllerOwnerRuntimeRevalidateOptions,
    capturedProps?: TProps,
  ): Promise<void> {
    const runtime = this.getOperationalRuntime();
    if (options.signal?.aborted) return Promise.resolve();
    if (this.loadPromise) return this.loadPromise.then(() => undefined);

    const requestSignal = runtime.scope.getRequestSignal();
    const operationId = this.revalidateOperationCounter;
    const operationGuard = this.createCompletionGuard();

    const pending = [...this.revalidateTasks].filter(
      (task) =>
        task.runtime === runtime &&
        (options.controllerToken === undefined ||
          options.restartCollections ||
          task.controllerToken === undefined ||
          task.controllerToken === options.controllerToken),
    );
    if (options.restartCollections) {
      runtime.scope.get(LoaderTransactionService).restartCollections();
    }

    if (pending.length > 0) {
      return settleLoaderTasks(pending.map((task) => task.result)).then((results) => {
        if (
          (!options.restartCollections && results.every(Boolean)) ||
          options.signal?.aborted ||
          requestSignal.aborted ||
          operationId !== this.revalidateOperationCounter ||
          operationGuard?.isInterrupted() ||
          !this.isActive(runtime)
        )
          return;

        const remaining =
          !options.restartCollections && options.controllerToken === undefined && results.some(Boolean)
            ? pending.filter((_, index) => !results[index]).map((task) => task.controllerToken)
            : [options.controllerToken];
        return settleLoaderTasks(
          remaining.map((controllerToken) =>
            this.scheduleRevalidation({ ...options, controllerToken, restartCollections: false }, capturedProps),
          ),
        ).then(() => undefined);
      });
    }

    const result = this.revalidateQueue.then(() => {
      if (operationId !== this.revalidateOperationCounter || requestSignal.aborted) return false;
      return this.executeRevalidate(runtime, options, operationId, operationGuard, capturedProps, () =>
        this.revalidateTasks.delete(task),
      );
    });
    const promise = result.then(() => undefined);
    const task = { controllerToken: options.controllerToken, promise, result, runtime };

    this.revalidateTasks.add(task);
    this.revalidateQueue = promise.catch(() => undefined);
    void promise.then(
      () => this.revalidateTasks.delete(task),
      () => this.revalidateTasks.delete(task),
    );

    return promise;
  }

  subscribe(listener: ControllerOwnerRuntimeListener): () => void {
    this.listeners.add(listener);

    return () => this.listeners.delete(listener);
  }

  updateProps(props: TProps): void {
    if (this.stateMachine.getSnapshot().phase === 'disposing' || this.stateMachine.getSnapshot().phase === 'disposed') {
      return;
    }

    this.props = props;
    this.propsRevision++;
    this.emit();
  }

  async failRender(error: unknown): Promise<void> {
    const runtime = this.activeRuntime;
    const failure = captureRuntimeFailure(error, this.createRuntimeSource('render'));

    if (!runtime || !this.transitionToFailed(runtime, failure)) {
      return;
    }

    runtime.resources.beginRelease();
    await this.reportFailure(failure, this.failureDisposition, 'failed');
    await this.disposeActiveRuntime(runtime);
  }

  private abortActions(): void {
    for (const abortController of this.actionAbortControllers.values()) {
      abortController.abort(new Error('Runtime владельца controllers освобождён.'));
    }
    this.actionAbortControllers.clear();
  }

  private async createActiveRuntime(): Promise<ActiveControllerOwnerRuntime<TProps>> {
    const scope = this.createScope((registry) => {
      registry
        .bind(RevalidateServiceInterface)
        .toConstantValue(
          new RuntimeRevalidateService((controllerToken, options) =>
            this.revalidate({ controllerToken, signal: options?.signal }),
          ),
        );
    });
    const controllers = new Map<DependencyToken<unknown>, RuntimeController>();
    let resources: ControllerResourceRuntime | undefined;

    try {
      this.activateScope(scope);

      resources = createControllerResourceRuntime(scope);
      for (const controllerToken of scope.getControllerTokens()) {
        controllers.set(controllerToken, resources.resolve(controllerToken));
      }

      const runtime: ActiveControllerOwnerRuntime<TProps> = {
        controllers,
        definition: this.definition,
        loaderData: createControllerLoaderData([]),
        owner: this.owner,
        providerPipeline: new ProviderPipeline(scope, this.definition.providers, this.owner),
        scope,
        resources,
      };
      runtime.loaderTransfer = new ControllerLoaderTransfer(scope, () => runtime.loaderData);
      return runtime;
    } catch (error) {
      resources?.beginRelease();
      await this.disposeControllers(controllers);
      await this.disposeControllerResources(resources);
      this.disposeScope(scope);
      throw error;
    }
  }

  private createControllerArgs(
    props: TProps,
    signal: AbortSignal,
  ): ControllerArgs<WithProps<TProps, WithParams<Record<string, never>>>> {
    return this.ownerScope.createContext(signal, { params: EMPTY_PARAMS, props });
  }

  private createProviderContext(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    props: TProps,
    signal: AbortSignal,
  ): ProviderPipelineContext<TProps> {
    return { params: EMPTY_PARAMS, props, scope: runtime.scope, signal };
  }

  private createRuntimeSource(operation: string): RuntimeFailureSource {
    return {
      operation,
      owner: this.owner,
      participant: { kind: 'runtime' },
    };
  }

  private createCompletionGuard(): RuntimeOperationGuard | null {
    return this.ownerScope.has(SessionRuntimeStateInterface)
      ? createRuntimeCompletionRevisionGuard(this.ownerScope.get(SessionRuntimeStateInterface))
      : null;
  }

  private createOperationGuard(): RuntimeOperationGuard | null {
    return this.ownerScope.has(SessionRuntimeStateInterface)
      ? createRuntimeRevisionGuard(this.ownerScope.get(SessionRuntimeStateInterface))
      : null;
  }

  private async disposeActiveRuntime(
    runtime: ActiveControllerOwnerRuntime<TProps> | null,
    waitForRevalidations = true,
  ): Promise<void> {
    if (!runtime || this.disposedRuntimes.has(runtime)) {
      return;
    }

    this.disposedRuntimes.add(runtime);
    runtime.resources.beginRelease();
    runtime.scope.suspendRequests();
    if (waitForRevalidations) {
      await this.waitForRevalidations(runtime);
    }
    await this.disposeControllers(runtime.controllers);
    await this.disposeControllerResources(runtime.resources);
    await runtime.providerPipeline.dispose();

    try {
      this.disposeScope(runtime.scope);
    } catch (error) {
      await this.reportCleanupFailure(error, 'scope.dispose');
    }
  }

  private async disposeControllers(
    controllers: ReadonlyMap<DependencyToken<unknown>, RuntimeController>,
  ): Promise<void> {
    const results = await Promise.allSettled(
      [...controllers.values()].reverse().map((controller) => Promise.resolve().then(() => controller.dispose?.())),
    );

    await Promise.allSettled(
      results.map((result) =>
        result.status === 'rejected'
          ? this.reportCleanupFailure(result.reason, 'controller.dispose')
          : Promise.resolve(),
      ),
    );
  }

  private async disposeControllerResources(resources: ControllerResourceRuntime | undefined): Promise<void> {
    try {
      await resources?.dispose();
    } catch (error) {
      await this.reportCleanupFailure(error, 'controller.resources.dispose');
    }
  }

  private emit(): void {
    this.snapshot = this.stateMachine.getSnapshot();
    this.listeners.forEach((listener) => listener());
  }

  private async executeAction<TPayload>(
    controllerToken: DependencyToken<unknown>,
    payload: TPayload,
    options: ControllerOwnerRuntimeActionOptions,
    props: TProps,
  ): Promise<unknown> {
    const runtime = this.getOperationalRuntime();
    const controller = runtime.controllers.get(controllerToken);

    if (!controller?.action) {
      throw new Error('Действие контроллера владельца controllers недоступно.');
    }

    if (this.actionAbortControllers.has(controllerToken)) {
      throw new Error('Действие владельца controllers уже выполняется.');
    }

    const linkedAbortController = createLinkedAbortController(
      AbortSignal.any([runtime.scope.getRequestSignal(), ...(options.signal ? [options.signal] : [])]),
    );
    const { abortController } = linkedAbortController;

    this.actionAbortControllers.set(controllerToken, abortController);
    this.setActionState(controllerToken, { data: undefined, error: undefined, inProcess: true });

    try {
      const result = await executeRuntimeOperation({
        guard: this.createCompletionGuard(),
        operation: async () => {
          throwIfAborted(abortController.signal, 'Действие владельца controllers было прервано.');
          const args = runtime.scope.createContext(abortController.signal, {
            params: EMPTY_PARAMS,
            payload,
            props,
          });

          const value = await executeRuntimeParticipant(
            {
              operation: 'action',
              owner: this.owner,
              participant: { kind: 'controller', token: controllerToken },
            },
            () =>
              executeGuardedMethod({
                context: args,
                execute: () => controller.action?.(args),
                method: 'action',
                scope: runtime.scope,
                target: controller,
                token: controllerToken,
              }),
          );

          throwIfAborted(abortController.signal, 'Действие владельца controllers было прервано.');

          return value;
        },
        signal: abortController.signal,
        source: this.createRuntimeSource('action'),
      });

      if (this.actionAbortControllers.get(controllerToken) !== abortController) return undefined;
      return await this.applyActionResult(runtime, controllerToken, result, {
        kind: 'action',
        run: async (signal) => {
          await this.runAction(controllerToken, payload, { ...options, signal }, props);
          const error = this.getActionState(controllerToken).error;
          if (error !== undefined) throw error;
        },
      });
    } finally {
      linkedAbortController.dispose();

      if (this.actionAbortControllers.get(controllerToken) === abortController) {
        this.actionAbortControllers.delete(controllerToken);
      }
    }
  }

  private async executeLoad(props: TProps, revision: number, abortController: AbortController): Promise<void> {
    let runtime: ActiveControllerOwnerRuntime<TProps> | null = null;
    const failedLoad = this.failedLoad;
    this.failedLoad = null;
    const result = await executeRuntimeOperation({
      guard: this.createOperationGuard(),
      operation: async () => {
        throwIfAborted(abortController.signal, 'Загрузка владельца controllers была прервана.');
        if (failedLoad && failedLoad.props !== props) await this.disposeActiveRuntime(failedLoad.runtime);
        runtime = failedLoad?.props === props ? failedLoad.runtime : await this.createActiveRuntime();
        throwIfAborted(abortController.signal, 'Загрузка владельца controllers была прервана.');
        this.activeRuntime = runtime;
        runtime.loaderData = await this.loadRuntime(runtime, props, abortController.signal, true);
        throwIfAborted(abortController.signal, 'Загрузка владельца controllers была прервана.');
      },
      signal: abortController.signal,
      source: this.createRuntimeSource('load'),
    });

    if (result.type !== 'completed') this.discardLoaderTransaction(runtime);
    const failure =
      result.type === 'rejected'
        ? captureRuntimeFailure(result.error, result.source)
        : result.type === 'failed' || result.type === 'escalated'
          ? result.failure
          : null;
    const retryRuntime = this.activeRuntime;
    const preserveLoad =
      this.owner.kind !== 'application' &&
      failure !== null &&
      isLoaderFailure(failure) &&
      retryRuntime?.providerPipeline.hasPendingPreparation === true &&
      !abortController.signal.aborted;
    if (preserveLoad && retryRuntime) this.failedLoad = { runtime: retryRuntime, props };

    switch (result.type) {
      case 'completed': {
        const completedRuntime = this.activeRuntime;

        if (!completedRuntime) {
          throw new Error('Runtime владельца controllers не был создан.');
        }

        if (!commitLoaderData(completedRuntime.loaderData)) {
          this.stateMachine.interruptLoading(revision);
          await this.disposeActiveRuntime(runtime);
          return;
        }

        completedRuntime.providerPipeline.commit();
        if (!this.stateMachine.completeLoading(revision)) {
          await this.disposeActiveRuntime(runtime, false);
          return;
        }
        this.emit();
        return;
      }
      case 'interrupted':
        if (this.stateMachine.interruptLoading(revision)) {
          this.activeRuntime = null;
          this.emit();
        }
        await this.disposeActiveRuntime(runtime);
        return;
      case 'rejected':
        if (
          this.stateMachine.failLoading(
            revision,
            this.createException(captureRuntimeFailure(result.error, result.source)),
          )
        ) {
          this.activeRuntime = null;
          this.emit();
        }
        if (!preserveLoad) await this.disposeActiveRuntime(runtime);
        throw result.error;
      case 'failed':
      case 'escalated':
        if (this.stateMachine.failLoading(revision, this.createException(result.failure))) {
          this.activeRuntime = null;
          this.emit();
          await this.reportFailure(result.failure, this.failureDisposition, 'failed');
        }
        if (!preserveLoad) await this.disposeActiveRuntime(runtime);
        throw result.failure.cause;
    }
  }

  private async executeRevalidate(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    options: ControllerOwnerRuntimeRevalidateOptions,
    operationId: number,
    guard: RuntimeOperationGuard | null,
    capturedProps: TProps | undefined,
    finish: () => void,
  ): Promise<boolean> {
    if (!this.isActive(runtime) || options.signal?.aborted || guard?.isInterrupted()) {
      return false;
    }

    const props = capturedProps ?? this.props;
    const controllerToken = options.controllerToken;
    const linkedAbortController = createLinkedAbortController(
      AbortSignal.any([runtime.scope.getRequestSignal(), ...(options.signal ? [options.signal] : [])]),
    );
    const { abortController } = linkedAbortController;

    this.revalidateAbortController = abortController;
    this.resetRevalidateState(false);
    this.setRevalidateState(controllerToken, { error: undefined, inProcess: true });

    try {
      const result = await executeRuntimeOperation({
        guard,
        operation: () => this.loadRuntime(runtime, props, abortController.signal, false, controllerToken),
        signal: abortController.signal,
        source: this.createRuntimeSource('revalidate'),
      });

      if (result.type !== 'completed') finish();
      if (result.type === 'interrupted') abortController.abort();

      if (result.type !== 'completed') runtime.scope.get(LoaderTransactionService).discardCurrent();

      if (!this.isCurrentRevalidate(operationId, runtime, abortController)) {
        if (result.type === 'completed') discardLoaderData(result.value);
        if (this.ownsRevalidate(operationId, runtime, abortController)) {
          this.setRevalidateState(controllerToken, DEFAULT_REVALIDATE_STATE);
        }
        return false;
      }

      const committed = await this.applyRevalidateResult(runtime, result, controllerToken, {
        kind: 'loaders',
        run: (signal) => this.scheduleRevalidation({ ...options, signal }, props),
      });

      if (this.ownsRevalidate(operationId, runtime, abortController)) {
        this.setRevalidateState(controllerToken, DEFAULT_REVALIDATE_STATE);
      }
      return committed;
    } catch (error) {
      if (this.isCurrentRevalidate(operationId, runtime, abortController)) {
        this.setRevalidateState(controllerToken, { error, inProcess: false });
      }
      throw error;
    } finally {
      linkedAbortController.dispose();

      if (this.revalidateAbortController === abortController) {
        this.revalidateAbortController = null;
      }
    }
  }

  private getOperationalRuntime(): ActiveControllerOwnerRuntime<TProps> {
    if (this.stateMachine.getSnapshot().phase !== 'ready' || !this.activeRuntime) {
      throw new Error('Runtime владельца controllers не готов.');
    }

    return this.activeRuntime;
  }

  private handleInvocationError(
    error: unknown,
    runtime: ActiveControllerOwnerRuntime<TProps>,
    revision: number,
    source: RuntimeFailureSource,
    operation: RuntimeRetryOperation,
  ): never {
    if (!isRuntimeExceptionSignal(error)) {
      throw error;
    }

    const failure = captureRuntimeFailure(error, source);

    if (
      revision === this.invocationRevision &&
      this.transitionToFailed(runtime, failure, this.retryOperations.resolve(failure.cause, operation))
    ) {
      void this.reportFailure(failure, this.failureDisposition, 'failed');
      if (this.owner.kind === 'application') void this.disposeActiveRuntime(runtime, false);
    }

    throw failure.cause;
  }

  private interruptRevalidation(): void {
    this.revalidateAbortController?.abort(new Error('Runtime владельца controllers освобождён.'));
    this.revalidateOperationCounter++;
    this.resetRevalidateState(false);
  }

  private isActive(runtime: ActiveControllerOwnerRuntime<TProps>): boolean {
    return this.stateMachine.getSnapshot().phase === 'ready' && this.activeRuntime === runtime;
  }

  private isCurrentRevalidate(
    operationId: number,
    runtime: ActiveControllerOwnerRuntime<TProps>,
    abortController: AbortController,
  ): boolean {
    return this.ownsRevalidate(operationId, runtime, abortController) && !abortController.signal.aborted;
  }

  private ownsRevalidate(
    operationId: number,
    runtime: ActiveControllerOwnerRuntime<TProps>,
    abortController: AbortController,
  ): boolean {
    return (
      operationId === this.revalidateOperationCounter &&
      this.revalidateAbortController === abortController &&
      this.activeRuntime === runtime
    );
  }

  private async loadControllers(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    props: TProps,
    signal: AbortSignal,
    controllerToken?: DependencyToken<unknown>,
  ): Promise<ControllerLoaderData> {
    const controllers = selectControllers(runtime.controllers, controllerToken);
    const args = this.createControllerArgs(props, signal);
    const entries = await settleLoaderTasks(
      controllers.map(async ([token, controller]) => {
        const restored = runtime.loaderTransfer?.take(token);
        const value = controller.loader
          ? await executeRuntimeParticipant(
              {
                operation: 'loader',
                owner: this.owner,
                participant: { kind: 'controller', token },
              },
              () =>
                executeGuardedMethod({
                  context: args,
                  execute: () => (restored ? restored.value : controller.loader?.(args)),
                  method: 'loader',
                  scope: runtime.scope,
                  target: controller,
                  token,
                }),
            )
          : undefined;

        return { controller: token, value };
      }),
    );

    return createControllerLoaderData(entries);
  }

  private discardLoaderTransaction(runtime: ActiveControllerOwnerRuntime<TProps> | null): void {
    runtime?.scope.get(LoaderTransactionService).discardCurrent();
  }

  private async loadRuntime(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    props: TProps,
    signal: AbortSignal,
    initial: boolean,
    controllerToken?: DependencyToken<unknown>,
  ): Promise<ControllerLoaderData> {
    const execution = createRuntimeExecution(initial ? 'load' : 'revalidation', runtime.scope);

    return runtime.scope
      .get(LoaderTransactionService)
      .run(signal, () => this.loadRuntimeData(runtime, props, signal, initial, controllerToken), execution);
  }

  private async loadRuntimeData(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    props: TProps,
    signal: AbortSignal,
    initial: boolean,
    controllerToken?: DependencyToken<unknown>,
  ): Promise<ControllerLoaderData> {
    const context = this.createProviderContext(runtime, props, signal);

    throwIfAborted(signal, 'Загрузка владельца controllers была прервана.');

    if (!initial) {
      const [loaderData] = await settleLoaderTasks([
        this.loadControllers(runtime, props, signal, controllerToken),
        runtime.providerPipeline.revalidate(context),
      ]);

      throwIfAborted(signal, 'Загрузка владельца controllers была прервана.');

      return loaderData;
    }

    await runtime.providerPipeline.initialize(context);
    throwIfAborted(signal, 'Загрузка владельца controllers была прервана.');

    const [loaderData] = await settleLoaderTasks([
      this.loadControllers(runtime, props, signal, controllerToken),
      runtime.providerPipeline.hasPendingPreparation ? undefined : runtime.providerPipeline.prepare(context),
    ]);

    throwIfAborted(signal, 'Загрузка владельца controllers была прервана.');
    await runtime.providerPipeline.activate(context);
    throwIfAborted(signal, 'Загрузка владельца controllers была прервана.');

    return loaderData;
  }

  private async applyActionResult(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    controllerToken: DependencyToken<unknown>,
    result: RuntimeOperationResult<unknown>,
    operation: RuntimeRetryOperation,
  ): Promise<unknown> {
    if (!this.isActive(runtime)) {
      return undefined;
    }

    switch (result.type) {
      case 'completed':
        this.setActionState(controllerToken, { data: result.value, error: undefined, inProcess: false });
        return result.value;
      case 'interrupted':
        this.setActionState(controllerToken, DEFAULT_ACTION_STATE);
        return undefined;
      case 'rejected':
        this.setActionState(controllerToken, { data: undefined, error: result.error, inProcess: false });
        return undefined;
      case 'failed':
        this.setActionState(controllerToken, {
          data: undefined,
          error: result.failure.cause,
          inProcess: false,
        });
        await this.reportFailure(result.failure, 'action.failed', 'active');
        return undefined;
      case 'escalated':
        this.setActionState(controllerToken, DEFAULT_ACTION_STATE);
        if (this.transitionToFailed(runtime, result.failure, operation)) {
          await this.reportFailure(result.failure, this.failureDisposition, 'failed');
          if (this.owner.kind === 'application') await this.disposeActiveRuntime(runtime, false);
        }
        return undefined;
    }
  }

  private async applyRevalidateResult(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    result: RuntimeOperationResult<ControllerLoaderData>,
    controllerToken: DependencyToken<unknown> | undefined,
    operation: RuntimeRetryOperation,
  ): Promise<boolean> {
    if (result.type === 'rejected') this.retryOperations.remember(result.error, operation);
    if (result.type === 'failed') this.retryOperations.remember(result.failure.cause, operation);
    switch (result.type) {
      case 'completed':
        if (!commitLoaderData(result.value)) return false;
        runtime.loaderData =
          controllerToken === undefined ? result.value : mergeControllerLoaderData(runtime.loaderData, result.value);
        this.emit();
        return true;
      case 'interrupted':
        return false;
      case 'rejected':
        throw result.error;
      case 'failed':
        await this.reportFailure(result.failure, 'revalidate.failed', 'active');
        throw result.failure.cause;
      case 'escalated':
        if (this.transitionToFailed(runtime, result.failure, operation)) {
          await this.reportFailure(result.failure, this.failureDisposition, 'failed');
          if (this.owner.kind === 'application') await this.disposeActiveRuntime(runtime, false);
        }
        return false;
    }
  }

  private resetRevalidateState(emit = true): void {
    this.revalidateState = DEFAULT_REVALIDATE_STATE;
    this.revalidateStates.clear();
    this.revalidateRevision++;
    if (emit) this.emit();
  }

  private setActionState(controllerToken: DependencyToken<unknown>, state: ControllerOwnerRuntimeActionState): void {
    this.actionStates.set(controllerToken, state);
    this.emit();
  }

  private setRevalidateState(
    controllerToken: DependencyToken<unknown> | undefined,
    state: ControllerOwnerRuntimeRevalidateState,
  ): void {
    if (controllerToken === undefined) {
      this.revalidateState = state;
    } else {
      this.revalidateStates.set(controllerToken, state);
    }

    this.revalidateRevision++;
    this.emit();
  }

  createRenderException(error: unknown): RuntimeException {
    return this.createException(captureRuntimeFailure(error, this.createRuntimeSource('render')));
  }

  private createException(failure: RuntimeFailure, operation?: RuntimeRetryOperation): RuntimeException {
    const exception: RuntimeException = createRuntimeException(failure, {
      disposition: this.failureDisposition,
      owner: this.owner,
      phase: 'failed',
      recovery:
        this.owner.kind === 'application'
          ? {}
          : {
              retry: () => this.retry(exception, failure, operation),
            },
    });
    return exception;
  }

  private async retry(
    exception: RuntimeException,
    failure: RuntimeFailure,
    operation?: RuntimeRetryOperation,
  ): Promise<void> {
    if (this.snapshot.phase !== 'failed' || this.snapshot.exception !== exception || this.retryAbortController) return;
    if (!operation) {
      const abortController = new AbortController();
      this.retryAbortController = abortController;
      this.retryPresentation = this.snapshot;
      try {
        await this.load({ signal: AbortSignal.any([this.ownerScope.getRequestSignal(), abortController.signal]) });
      } finally {
        if (this.retryAbortController === abortController) {
          this.retryAbortController = null;
          this.retryPresentation = null;
          this.emit();
        }
      }
      return;
    }
    const runtime = this.activeRuntime;
    if (!runtime || !this.stateMachine.resumeFailed()) return;
    const abortController = new AbortController();
    this.retryAbortController = abortController;
    const signal = AbortSignal.any([runtime.scope.getRequestSignal(), abortController.signal]);
    this.retryPresentation = this.snapshot;
    this.emit();
    try {
      await operation.run(signal);
    } catch (error) {
      if (!signal.aborted && this.isActive(runtime)) {
        const nextFailure = captureRuntimeFailure(error, failure.source);
        if (this.transitionToFailed(runtime, nextFailure, operation))
          await this.reportFailure(nextFailure, this.failureDisposition, 'failed');
      }
    } finally {
      if (this.retryAbortController === abortController) {
        this.retryAbortController = null;
        this.retryPresentation = null;
        this.emit();
      }
    }
  }

  private transitionToFailed(
    runtime: ActiveControllerOwnerRuntime<TProps>,
    failure: RuntimeFailure,
    operation?: RuntimeRetryOperation,
  ): boolean {
    if (this.activeRuntime !== runtime || !this.stateMachine.toFailed(this.createException(failure, operation))) {
      return false;
    }

    this.invocationRevision++;
    this.interruptRevalidation();
    this.abortActions();
    if (!operation || this.owner.kind === 'application') this.activeRuntime = null;
    this.resetRevalidateState(false);
    this.actionStates.clear();
    this.emit();

    return true;
  }

  private async finishDispose(runtime: ActiveControllerOwnerRuntime<TProps> | null): Promise<void> {
    const pending = [
      ...(this.loadPromise ? [this.loadPromise] : []),
      ...this.actionTasks,
      ...[...this.revalidateTasks].map((task) => task.promise),
    ];

    await Promise.allSettled(pending);
    await this.disposeActiveRuntime(runtime);
  }

  private async waitForRevalidations(runtime: ActiveControllerOwnerRuntime<TProps>): Promise<void> {
    while (true) {
      const tasks = [...this.revalidateTasks].filter((task) => task.runtime === runtime).map((task) => task.promise);

      if (tasks.length === 0) {
        return;
      }

      await Promise.allSettled(tasks);
    }
  }

  private async reportCleanupFailure(error: unknown, operation: string): Promise<void> {
    await this.reportFailure(
      captureRuntimeFailure(error, this.createRuntimeSource(operation)),
      'cleanup.contained',
      'disposing',
    );
  }

  private async reportFailure(
    failure: RuntimeFailure,
    disposition: RuntimeFailureDisposition,
    ownerState: string,
  ): Promise<void> {
    await reportRuntimeFailure(this.reporter, failure, this.owner, disposition, ownerState);
  }
}

const DEFAULT_ACTION_STATE: ControllerOwnerRuntimeActionState = Object.freeze({
  data: undefined,
  error: undefined,
  inProcess: false,
});

const DEFAULT_REVALIDATE_STATE: ControllerOwnerRuntimeRevalidateState = Object.freeze({
  error: undefined,
  inProcess: false,
});

const EMPTY_PARAMS: Readonly<Record<string, never>> = Object.freeze({});

const selectControllers = (
  controllers: ReadonlyMap<DependencyToken<unknown>, RuntimeController>,
  controllerToken?: DependencyToken<unknown>,
): Array<[DependencyToken<unknown>, RuntimeController]> => {
  if (controllerToken === undefined) {
    return [...controllers];
  }

  const controller = controllers.get(controllerToken);

  if (!controller) {
    throw new Error('Контроллер владельца controllers недоступен.');
  }

  return [[controllerToken, controller]];
};

interface LinkedAbortController {
  readonly abortController: AbortController;
  dispose(): void;
}

const createLinkedAbortController = (signal?: AbortSignal): LinkedAbortController => {
  const abortController = new AbortController();
  const abort = (): void => abortController.abort(signal?.reason);

  if (signal?.aborted) {
    abort();
  } else {
    signal?.addEventListener('abort', abort, { once: true });
  }

  return {
    abortController,
    dispose: () => signal?.removeEventListener('abort', abort),
  };
};

const throwIfAborted = (signal: AbortSignal, message: string): void => {
  if (signal.aborted) {
    throw new Error(message);
  }
};

const isPromiseLike = <TValue>(value: TValue): value is TValue & Promise<Awaited<TValue>> => {
  return (
    ((typeof value === 'object' && value !== null) || typeof value === 'function') &&
    'then' in value &&
    typeof value.then === 'function'
  );
};
