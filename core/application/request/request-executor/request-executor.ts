import { Inject, Injectable, Optional } from '../../../di/injection/decorators';
import { RuntimeContextFactory, type RuntimeContextInterface } from '../../../runtime/context/runtime-context';
import { ApplicationReportDispatcherInterface } from '../../reporting/application-report';
import { isHttpException, type HttpException } from '../../../http/exception/http-exception';
import { reportRuntimeFailure } from '../../../runtime/failure/runtime-failure';
import { captureRuntimeFailure } from '../../../runtime/failure/runtime-failure-signal';
import { createRuntimeInterruption } from '../../../runtime/operation/runtime-interruption';
import { SessionExpirationNotifierInterface } from '../../session/session-expiration-notifier';
import { SessionRuntimeStateInterface } from '../../session/session-runtime-state';
import {
  RequestExecutionChain,
  RequestInterceptorPipeline,
  type RequestInterceptorContext,
  type RequestInterceptorRegistration,
  type ResponseInterceptorRegistration,
} from '../request-execution-chain';

export type RequestMode = 'parallel' | 'sequential';

export interface RequestExecutionOptions {
  /** False for an authentication probe whose 401 is an expected result, not session expiration. */
  readonly sessionBound?: boolean;
  readonly cancelPrevious?: boolean;
  readonly mode?: RequestMode;
  readonly priority?: number;
  readonly queueKey?: string;
  readonly scope?: string;
  readonly signal?: AbortSignal;
}

export type RequestOperation<T, TContext extends RuntimeContextInterface = RuntimeContextInterface> = (
  context: TContext,
) => Promise<T>;

export abstract class RequestExecutorInterface {
  abstract readonly request: RequestInterceptorRegistration;
  abstract readonly response: ResponseInterceptorRegistration;

  abstract run<T>(operation: RequestOperation<T>): Promise<T>;
  abstract run<T>(options: RequestExecutionOptions, operation: RequestOperation<T>): Promise<T>;
}

interface NormalizedRequestExecutionOptions {
  readonly sessionBound: boolean;
  readonly cancelPrevious: boolean;
  readonly mode: RequestMode;
  readonly priority: number;
  readonly queueKey: string | null;
  readonly scope: string | null;
  readonly signal?: AbortSignal;
}

interface ExecutionTask<T = unknown> {
  readonly controller: AbortController;
  readonly id: number;
  readonly operation: RequestOperation<T, RequestInterceptorContext>;
  readonly options: NormalizedRequestExecutionOptions;
  readonly sessionBound: boolean;
  readonly signal: AbortSignal;
  sessionTerminated: boolean;
  dispose(): void;
  reject(error: unknown): void;
  resolve(value: T): void;
}

type RequestErrorResolution =
  { readonly error: unknown; readonly type: 'reject' } | { readonly type: 'session-contained' };

const DEFAULT_MODE: RequestMode = 'parallel';

@Injectable()
export class RequestExecutor implements RequestExecutorInterface {
  private readonly chain: RequestExecutionChain<RequestInterceptorContext>;
  private readonly activeSequentialKeys = new Set<string>();
  private readonly activeTasks = new Set<ExecutionTask>();
  private readonly pendingTasks: ExecutionTask[] = [];
  private nextTaskId = 0;
  private recoveryAbortController: AbortController | null = null;
  private sessionRecoveryActive = false;
  private recoveryPromise: Promise<void> | null = null;

  constructor(
    @Inject(SessionRuntimeStateInterface)
    private readonly session: SessionRuntimeStateInterface,
    @Inject(RuntimeContextFactory)
    private readonly contextFactory: RuntimeContextFactory,
    @Inject(SessionExpirationNotifierInterface)
    @Optional()
    private readonly expirationNotifier?: SessionExpirationNotifierInterface,
    @Inject(ApplicationReportDispatcherInterface)
    @Optional()
    private readonly reporter?: ApplicationReportDispatcherInterface,
  ) {
    this.chain = new RequestExecutionChain(this.submit.bind(this), RequestInterceptorPipeline.initial(contextFactory));
  }

  get request(): RequestInterceptorRegistration {
    return this.chain.request;
  }

  get response(): ResponseInterceptorRegistration {
    return this.chain.response;
  }

  run<T>(operation: RequestOperation<T>): Promise<T>;
  run<T>(options: RequestExecutionOptions, operation: RequestOperation<T>): Promise<T>;
  run<T>(
    optionsOrOperation: RequestExecutionOptions | RequestOperation<T>,
    maybeOperation?: RequestOperation<T>,
  ): Promise<T> {
    const options = typeof optionsOrOperation === 'function' ? {} : optionsOrOperation;
    const operation = typeof optionsOrOperation === 'function' ? optionsOrOperation : maybeOperation;

    if (!operation) {
      throw new Error('Операция запроса обязательна.');
    }

    return this.submit(options, operation);
  }

  cancelScope(scope: string): void {
    this.cancelPendingTasks((task) => task.options.scope === scope);

    for (const task of this.activeTasks) {
      if (task.options.scope === scope) {
        task.controller.abort();
      }
    }
  }

  cancelAll(): void {
    this.cancelPendingTasks(() => true);

    for (const task of this.activeTasks) {
      task.controller.abort();
    }

    this.recoveryAbortController?.abort();
  }

  private submit<T>(
    options: RequestExecutionOptions,
    operation: RequestOperation<T, RequestInterceptorContext>,
  ): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(createRuntimeInterruption(options.signal.reason, 'request-cancelled'));
    }

    const normalizedOptions = this.normalizeOptions(options);

    if (normalizedOptions.cancelPrevious && normalizedOptions.scope) {
      this.cancelScope(normalizedOptions.scope);
    }

    return this.enqueue(normalizedOptions, operation);
  }

  private normalizeOptions(options: RequestExecutionOptions = {}): NormalizedRequestExecutionOptions {
    const mode = options.mode ?? DEFAULT_MODE;
    const scope = options.scope ?? null;
    const queueKey = options.queueKey ?? scope;

    if (mode === 'sequential' && !queueKey) {
      throw new Error('Для последовательного запроса нужен queueKey или scope.');
    }

    return {
      sessionBound: options.sessionBound ?? this.session.phase !== 'anonymous',
      cancelPrevious: options.cancelPrevious ?? false,
      mode,
      priority: options.priority ?? 0,
      queueKey,
      scope,
      signal: options.signal,
    };
  }

  private enqueue<T>(
    options: NormalizedRequestExecutionOptions,
    operation: RequestOperation<T, RequestInterceptorContext>,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      const task: ExecutionTask<T> = {
        controller,
        dispose: () => {
          options.signal?.removeEventListener('abort', abort);
          controller.signal.removeEventListener('abort', cancel);
        },
        id: ++this.nextTaskId,
        operation,
        options,
        reject,
        resolve,
        sessionBound: options.sessionBound,
        signal: controller.signal,
        sessionTerminated: false,
      };

      const abort = (): void => controller.abort(options.signal?.reason);
      const cancel = (): void => {
        if (!task.sessionTerminated) {
          task.reject(createRuntimeInterruption(task.signal.reason, 'request-cancelled'));
        }
        const index = this.pendingTasks.indexOf(task as ExecutionTask);
        if (index >= 0) this.pendingTasks.splice(index, 1);
        this.finish(task as ExecutionTask);
      };
      controller.signal.addEventListener('abort', cancel, { once: true });
      options.signal?.addEventListener('abort', abort, { once: true });
      if (options.signal?.aborted) abort();
      if (controller.signal.aborted) return;

      if (task.sessionBound && this.sessionRecoveryActive) {
        task.sessionTerminated = true;
        task.controller.abort();
        return;
      }

      this.pendingTasks.push(task as ExecutionTask);
      this.pendingTasks.sort((left, right) => right.options.priority - left.options.priority || left.id - right.id);
      this.drain();
    });
  }

  private drain(): void {
    while (this.pendingTasks.length > 0) {
      const taskIndex = this.pendingTasks.findIndex(
        (task) =>
          task.options.mode !== 'sequential' ||
          !task.options.queueKey ||
          !this.activeSequentialKeys.has(task.options.queueKey),
      );

      if (taskIndex < 0) {
        return;
      }

      const [task] = this.pendingTasks.splice(taskIndex, 1);

      if (!task) {
        return;
      }

      this.start(task);
    }
  }

  private start(task: ExecutionTask): void {
    if (task.signal.aborted) {
      task.reject(createRuntimeInterruption(undefined, 'request-cancelled'));
      return;
    }

    this.activeTasks.add(task);

    if (task.options.mode === 'sequential' && task.options.queueKey) {
      this.activeSequentialKeys.add(task.options.queueKey);
    }

    void this.execute(task);
  }

  private async execute<T>(task: ExecutionTask<T>): Promise<void> {
    try {
      const value = await this.executeOperation(task);

      if (task.sessionTerminated) {
        return;
      }

      if (task.signal.aborted) {
        task.reject(createRuntimeInterruption(undefined, 'request-cancelled'));
        return;
      }

      task.resolve(value);
    } catch (error) {
      if (task.sessionTerminated) {
        return;
      }

      const resolvedError = await this.resolveError(error, task);

      if (resolvedError.type === 'reject' && !task.sessionTerminated) {
        task.reject(resolvedError.error);
      }
    } finally {
      this.finish(task);
    }
  }

  private finish(task: ExecutionTask): void {
    task.dispose();
    if (!this.activeTasks.delete(task)) return;
    if (task.options.mode === 'sequential' && task.options.queueKey) {
      this.activeSequentialKeys.delete(task.options.queueKey);
    }
    this.drain();
  }

  private executeOperation<T>(task: ExecutionTask<T>): Promise<T> {
    const context = this.contextFactory.create(task.signal, {
      options: Object.freeze({
        ...task.options,
        queueKey: task.options.queueKey ?? undefined,
        scope: task.options.scope ?? undefined,
      }),
    });

    return task.operation(context);
  }

  private async resolveError(error: unknown, task: ExecutionTask): Promise<RequestErrorResolution> {
    if (task.signal.aborted) {
      return { error: createRuntimeInterruption(error, 'request-cancelled'), type: 'reject' };
    }

    if (!isHttpException(error) || error.status !== 401) {
      return { error, type: 'reject' };
    }

    if (!task.sessionBound) {
      return { error, type: 'reject' };
    }

    if (this.session.phase !== 'anonymous') {
      await this.recoverSession(error);
    } else {
      this.terminateSessionTasks();
      this.session.expire();
    }

    return { type: 'session-contained' };
  }

  private recoverSession(error: HttpException): Promise<void> {
    if (!this.recoveryPromise) {
      const controller = new AbortController();

      this.recoveryAbortController = controller;
      this.sessionRecoveryActive = true;
      this.recoveryPromise = this.executeSessionRecovery(error, controller.signal).finally(() => {
        if (this.recoveryAbortController === controller) {
          this.recoveryAbortController = null;
        }

        this.sessionRecoveryActive = false;
        this.recoveryPromise = null;
      });
    }

    return this.recoveryPromise;
  }

  private async executeSessionRecovery(error: HttpException, signal: AbortSignal): Promise<void> {
    this.terminateSessionTasks();

    try {
      if (this.session.phase === 'authenticated') {
        await this.expirationNotifier?.notify(this.contextFactory.create(signal, { error }));
      }
    } catch (cause) {
      if (this.reporter) {
        const owner = { kind: 'application' } as const;
        const failure = captureRuntimeFailure(cause, {
          operation: 'notify-session-expiration',
          owner,
          participant: { kind: 'session-expiration-notifier' },
        });

        await reportRuntimeFailure(this.reporter, failure, owner, 'session-recovery.contained', this.session.phase);
      }
    } finally {
      this.terminateSessionTasks();
      this.session.expire();
    }
  }

  private terminateSessionTasks(): void {
    // A protected-session 401 belongs to application state. These promises stay
    // unsettled so the controller call stack cannot observe it; the session
    // revision guard completes the owning runtime operation instead.
    for (let index = this.pendingTasks.length - 1; index >= 0; index--) {
      const task = this.pendingTasks[index];

      if (!task?.sessionBound) {
        continue;
      }

      this.pendingTasks.splice(index, 1);
      task.sessionTerminated = true;
      task.controller.abort();
    }

    for (const task of this.activeTasks) {
      if (!task.sessionBound) {
        continue;
      }

      task.sessionTerminated = true;
      task.controller.abort();
    }

    this.drain();
  }

  private cancelPendingTasks(predicate: (task: ExecutionTask) => boolean): void {
    for (let index = this.pendingTasks.length - 1; index >= 0; index--) {
      const task = this.pendingTasks[index];

      if (!task || !predicate(task)) {
        continue;
      }

      this.pendingTasks.splice(index, 1);
      task.controller.abort();
    }
  }
}
