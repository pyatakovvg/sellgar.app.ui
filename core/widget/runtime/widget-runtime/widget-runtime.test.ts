import { installTestRuntimeContext } from '../../../runtime/context/runtime-context/__test__/runtime-context.fixture.ts';
import { beforeEach, describe, expect, it } from 'vitest';

import { RequestExecutorInterface } from '../../../application/request/request-executor';
import { SessionRuntimeState, SessionRuntimeStateInterface } from '../../../application/session/session-runtime-state';
import type { ControllerArgs, WithPayload, WithProps } from '../../../controller/contract/controller';
import { Controller } from '../../../controller/contract/controller';
import type { BindingRegistryInterface } from '../../../di/binding/binding-registry';
import { BindingModuleInterface } from '../../../di/binding/binding-module';
import { UseBindings } from '../../../di/composition/use-bindings';
import { Inject } from '../../../di/injection/decorators';
import { createRuntimeExceptionSignal } from '../../../runtime/exception/runtime-exception';
import { RevalidateServiceInterface } from '../../../revalidate/contract/revalidate-service';
import { UnauthorizedException } from '../../../http/exception/http-exception';
import { Provider, ProviderInterface, type ProviderRuntimeContextInterface } from '../../../runtime/provider/provider';
import { ApplicationScope } from '../../../runtime/scope/kind/application-scope';
import {
  WidgetDefinition,
  configureWidgetRuntimeDefinition,
  getWidgetRuntimeDefinition,
} from '../../declaration/widget';
import { WidgetRuntime } from './widget-runtime.ts';

describe('WidgetRuntime', () => {
  beforeEach(() => {
    TestController.actionDeferred = null;
    TestController.authenticateSessionOnAction = false;
    TestController.completedAfterSessionTransition = false;
    TestController.expireSessionOnAction = false;
    TestController.disposeCount = 0;
    TestController.loadCount = 0;
    TestController.loaderDeferred = null;
    TestProvider.events = [];
  });

  it('keeps the load props snapshot and uses the latest accepted props in the next operation', async () => {
    const deferred = createDeferred<void>();
    const runtime = createRuntime({ value: 'initial' });

    TestController.loaderDeferred = deferred;
    const load = runtime.load();

    await waitFor(() => TestController.loadCount === 1);
    runtime.updateProps({ value: 'updated' });
    deferred.resolve();
    await load;

    expect(runtime.getLoaderData(TestController)).toBe('initial');

    TestController.loaderDeferred = null;
    await runtime.revalidate();

    expect(runtime.getLoaderData(TestController)).toBe('updated');
    expect(TestProvider.events).toEqual(['initialize', 'prepare:initial', 'activate', 'revalidate:updated']);
  });

  it('captures props independently for each action', async () => {
    const deferred = createDeferred<void>();
    const runtime = createRuntime({ value: 'first' });

    await runtime.load();
    TestController.actionDeferred = deferred;

    const action = runtime.action(TestController, { suffix: 'submitted' });

    runtime.updateProps({ value: 'second' });
    deferred.resolve();

    await expect(action).resolves.toEqual({ value: 'first:submitted' });

    TestController.actionDeferred = null;
    await expect(runtime.action(TestController, { suffix: 'next' })).resolves.toEqual({
      value: 'second:next',
    });
  });

  it('completes an active action when its protected request expires the session', async () => {
    const session = new SessionRuntimeState();
    const runtime = createRuntime({ value: 'ready' }, session);

    session.setAuthenticated();
    await runtime.load();
    TestController.expireSessionOnAction = true;

    await expect(runtime.action(TestController, { suffix: 'submitted' })).resolves.toBeUndefined();

    expect(session.phase).toBe('anonymous');
    expect(runtime.getActionState(TestController)).toEqual({
      data: undefined,
      error: undefined,
      inProcess: false,
    });
  });

  it('lets an authentication action finish before discarding its stale result', async () => {
    const session = new SessionRuntimeState();
    const runtime = createRuntime({ value: 'ready' }, session);

    session.setAnonymous();
    await runtime.load();
    TestController.authenticateSessionOnAction = true;

    await expect(runtime.action(TestController, { suffix: 'submitted' })).resolves.toBeUndefined();

    expect(TestController.completedAfterSessionTransition).toBe(true);
    expect(session.phase).toBe('authenticated');
    expect(runtime.getActionState(TestController)).toEqual({
      data: undefined,
      error: undefined,
      inProcess: false,
    });
  });

  it('keeps the current props snapshot until the busy loader finishes', async () => {
    const deferred = createDeferred<void>();
    const runtime = createRuntime({ value: 'initial' });
    await runtime.load();
    runtime.updateProps({ value: 'loading' });
    TestController.loaderDeferred = deferred;
    const first = runtime.revalidate();
    await waitFor(() => TestController.loadCount === 2);
    runtime.updateProps({ value: 'latest' });
    TestController.loaderDeferred = null;
    const repeated = runtime.revalidate();
    deferred.resolve();
    await Promise.all([first, repeated]);
    expect(TestController.loadCount).toBe(2);
    expect(runtime.getLoaderData(TestController)).toBe('loading');
    await runtime.revalidate();
    expect(TestController.loadCount).toBe(3);
    expect(runtime.getLoaderData(TestController)).toBe('latest');
  });

  it('attributes general and targeted revalidation processes independently', async () => {
    const deferred = createDeferred<void>();
    const runtime = createRuntime({ value: 'ready' });

    await runtime.load();
    TestController.loaderDeferred = deferred;

    const general = runtime.revalidate();

    await waitFor(() => TestController.loadCount === 2);

    expect(runtime.getRevalidateState()).toEqual({ error: undefined, inProcess: true });
    expect(runtime.getRevalidateState(TestController)).toEqual({ error: undefined, inProcess: false });
    expect(runtime.getRevalidateState(OtherController)).toEqual({ error: undefined, inProcess: false });

    deferred.resolve();
    await general;

    const targetedDeferred = createDeferred<void>();

    TestController.loaderDeferred = targetedDeferred;

    const targeted = runtime.revalidate({ controllerToken: TestController });

    await waitFor(() => TestController.loadCount === 3);

    expect(runtime.getRevalidateState()).toEqual({ error: undefined, inProcess: true });
    expect(runtime.getRevalidateState(TestController)).toEqual({ error: undefined, inProcess: true });
    expect(runtime.getRevalidateState(OtherController)).toEqual({ error: undefined, inProcess: false });

    targetedDeferred.resolve();
    await targeted;
  });

  it('settles externally cancelled revalidation without discarding the ready widget', async () => {
    const runtime = createRuntime({ value: 'ready' });
    await runtime.load();
    const deferred = createDeferred<void>();
    TestController.loaderDeferred = deferred;
    const cancellation = new AbortController();
    const revalidation = runtime.revalidate({ controllerToken: TestController, signal: cancellation.signal });
    await waitFor(() => TestController.loadCount === 2);
    expect(runtime.getRevalidateState(TestController).inProcess).toBe(true);

    cancellation.abort();
    deferred.resolve();
    await revalidation;

    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(runtime.getRevalidateState(TestController).inProcess).toBe(false);
    expect(runtime.getRevalidateState().inProcess).toBe(false);
    await runtime.dispose();
  });

  it('retries failed initial loaders with the same controllers and prepared providers', async () => {
    const { runtime, state, Controller } = createRecoveryWidget();
    state.loaderError = new Error('initial failed');
    await expect(runtime.load()).rejects.toThrow('initial failed');
    const exception = runtime.getSnapshot().exception!;
    state.loaderError = null;
    await exception.recovery.retry!();
    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(runtime.getController(Controller)).toBe(state.instances[0]);
    expect(state.loads).toBe(2);
    expect(state.events).toEqual(['initialize', 'prepare', 'activate']);
    await runtime.dispose();
    expect(state.disposed).toBe(1);
    expect(state.events.filter((event) => event === 'dispose')).toHaveLength(1);
  });

  it('retries only the escalated action with its captured payload and props', async () => {
    const { runtime, state, Controller } = createRecoveryWidget();
    await runtime.load();
    state.actionError = new Error('action failed');
    const payload = { suffix: 'submitted' };
    await runtime.action(Controller, payload);
    const first = runtime.getSnapshot().exception!;
    runtime.updateProps({ value: 'changed' });
    await first.recovery.retry!();
    const second = runtime.getSnapshot().exception!;
    expect(second).not.toBe(first);
    state.actionError = null;
    await second.recovery.retry!();
    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(state.actions).toEqual([
      { payload, props: { value: 'initial' } },
      { payload, props: { value: 'initial' } },
      { payload, props: { value: 'initial' } },
    ]);
    expect(state.loads).toBe(1);
    expect(state.instances).toHaveLength(1);
    expect(state.disposed).toBe(0);
    await first.recovery.retry!();
    expect(state.actions).toHaveLength(3);
    await runtime.dispose();
  });

  it('retries an escalated revalidation without disposing or recreating the widget', async () => {
    const { runtime, state } = createRecoveryWidget();
    await runtime.load();
    state.loaderError = new Error('revalidation failed');
    state.escalateLoader = true;
    await runtime.revalidate();
    const exception = runtime.getSnapshot().exception!;
    state.loaderError = null;
    await exception.recovery.retry!();
    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(state.loads).toBe(3);
    expect(state.instances).toHaveLength(1);
    expect(state.disposed).toBe(0);
    await runtime.dispose();
  });

  it('does not repeat a successful operation when its later revalidation is escalated', async () => {
    const { runtime, state, Controller } = createRecoveryWidget();
    await runtime.load();
    state.loaderError = new Error('refresh failed');
    await expect(runtime.invoke(Controller, 'submitAndRefresh', [{ suffix: 'saved' }])).rejects.toThrow(
      'refresh failed',
    );
    const exception = runtime.getSnapshot().exception!;
    state.loaderError = null;
    await exception.recovery.retry!();
    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(state.loads).toBe(3);
    expect(state.actions).toHaveLength(1);
    expect(state.instances).toHaveLength(1);
    await runtime.dispose();
  });

  it('recreates the widget runtime only for a render failure', async () => {
    const { runtime, state, Controller } = createRecoveryWidget();
    await runtime.load();
    const controller = runtime.getController(Controller);
    await runtime.failRender(new Error('render failed'));
    await runtime.getSnapshot().exception!.recovery.retry!();
    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(runtime.getController(Controller)).not.toBe(controller);
    expect(state.instances).toHaveLength(2);
    expect(state.disposed).toBe(1);
    await runtime.dispose();
    expect(state.disposed).toBe(2);
  });

  it('deduplicates retry and discards completion after disposal', async () => {
    const { runtime, state } = createRecoveryWidget();
    state.loaderError = new Error('load failed');
    await expect(runtime.load()).rejects.toThrow();
    const exception = runtime.getSnapshot().exception!;
    state.loaderError = null;
    state.deferred = createDeferred<void>();
    const first = exception.recovery.retry!();
    expect(exception.recovery.retry!()).toBe(first);
    await waitFor(() => state.loads === 2);
    expect(runtime.getSnapshot().exception).toBe(exception);
    expect(exception.recovery.retry!.inProcess).toBe(true);
    await runtime.dispose();
    state.deferred.resolve();
    await first;
    expect(runtime.getSnapshot().phase).toBe('disposed');
    expect(state.disposed).toBe(1);
    await exception.recovery.retry!();
    expect(state.loads).toBe(2);
  });

  it('ignores failure from an older controller invocation after successful recovery', async () => {
    const { runtime, state, Controller } = createRecoveryWidget();
    await runtime.load();
    state.deferred = createDeferred<void>();
    const invocation = runtime.invoke<Promise<void>>(Controller, 'delayedFailure', []);
    const rejected = expect(invocation).rejects.toThrow('old invocation failed');
    state.actionError = new Error('action failed');
    await runtime.action(Controller, { suffix: 'submitted' });
    const exception = runtime.getSnapshot().exception!;
    state.actionError = null;
    await exception.recovery.retry!();
    state.deferred.resolve();
    await rejected;
    expect(runtime.getSnapshot().phase).toBe('ready');
    expect(state.instances).toHaveLength(1);
    await runtime.dispose();
  });

  it('cleans controllers and providers exactly once', async () => {
    const runtime = createRuntime({ value: 'ready' });

    await runtime.load();
    await runtime.dispose();
    await runtime.dispose();

    expect(runtime.getSnapshot()).toEqual({ exception: null, phase: 'disposed' });
    expect(TestController.disposeCount).toBe(1);
    expect(TestProvider.events).toEqual([
      'initialize',
      'prepare:ready',
      'activate',
      'activate.cleanup',
      'prepare.cleanup:ready',
      'initialize.cleanup',
      'dispose',
    ]);
  });
});

const createRuntime = (
  props: TestWidgetProps,
  session: SessionRuntimeState = new SessionRuntimeState(),
): WidgetRuntime<TestWidgetProps> => {
  const scope = new ApplicationScope();
  scope.bindSession(session);
  installTestRuntimeContext(scope);

  return new WidgetRuntime(scope, getWidgetRuntimeDefinition(TestWidget), props);
};

interface TestWidgetProps {
  readonly value: string;
}

interface TestActionPayload {
  readonly suffix: string;
}

@Controller()
class TestController {
  static actionDeferred: Deferred<void> | null = null;
  static authenticateSessionOnAction = false;
  static completedAfterSessionTransition = false;
  static disposeCount = 0;
  static expireSessionOnAction = false;
  static loadCount = 0;
  static loaderDeferred: Deferred<void> | null = null;

  constructor(
    @Inject(RequestExecutorInterface)
    private readonly requests: RequestExecutorInterface,
    @Inject(SessionRuntimeStateInterface)
    private readonly session: SessionRuntimeStateInterface,
  ) {}

  async loader(args: ControllerArgs<WithProps<TestWidgetProps>>): Promise<string> {
    TestController.loadCount++;
    const deferred = TestController.loaderDeferred;

    await deferred?.promise;

    return args.props.value;
  }

  async action(
    args: ControllerArgs<WithPayload<TestActionPayload, WithProps<TestWidgetProps>>>,
  ): Promise<{ readonly value: string }> {
    if (TestController.authenticateSessionOnAction) {
      this.session.setAuthenticated();
      TestController.completedAfterSessionTransition = true;

      return { value: `${args.props.value}:${args.payload.suffix}` };
    }

    if (TestController.expireSessionOnAction) {
      return await this.requests.run(() => Promise.reject(new UnauthorizedException({ title: 'Session expired' })));
    }

    const deferred = TestController.actionDeferred;

    await deferred?.promise;

    return { value: `${args.props.value}:${args.payload.suffix}` };
  }

  dispose(): void {
    TestController.disposeCount++;
  }
}

class OtherController {}

@Provider()
class TestProvider implements ProviderInterface<TestWidgetProps> {
  static events: string[] = [];

  initialize(): () => void {
    TestProvider.events.push('initialize');

    return () => TestProvider.events.push('initialize.cleanup');
  }

  prepare(context: ProviderRuntimeContextInterface<TestWidgetProps>): () => void {
    const value = context.props.value;

    TestProvider.events.push(`prepare:${value}`);

    return () => TestProvider.events.push(`prepare.cleanup:${value}`);
  }

  activate(): () => void {
    TestProvider.events.push('activate');

    return () => TestProvider.events.push('activate.cleanup');
  }

  revalidate(context: ProviderRuntimeContextInterface<TestWidgetProps>): void {
    TestProvider.events.push(`revalidate:${context.props.value}`);
  }

  dispose(): void {
    TestProvider.events.push('dispose');
  }
}

class TestBindings implements BindingModuleInterface {
  register(registry: BindingRegistryInterface): void {
    registry.bind(TestController).toSelf().inSingletonScope();
  }
}

@UseBindings(TestBindings)
class TestWidget extends WidgetDefinition<TestWidgetProps> {}

configureWidgetRuntimeDefinition(TestWidget, {
  providers: [TestProvider],
});

interface Deferred<TValue> {
  readonly promise: Promise<TValue>;
  readonly resolve: (value: TValue) => void;
}

const createDeferred = <TValue>(): Deferred<TValue> => {
  let resolveValue: (value: TValue) => void = () => undefined;
  const promise = new Promise<TValue>((resolve) => {
    resolveValue = resolve;
  });

  return { promise, resolve: resolveValue };
};

const waitFor = async (predicate: () => boolean): Promise<void> => {
  for (let attempt = 0; attempt < 20; attempt++) {
    if (predicate()) {
      return;
    }

    await Promise.resolve();
  }

  throw new Error('Ожидаемое состояние теста не достигнуто.');
};

const createRecoveryWidget = () => {
  const state = {
    loaderError: null as Error | null,
    actionError: null as Error | null,
    escalateLoader: false,
    deferred: null as Deferred<void> | null,
    loads: 0,
    disposed: 0,
    instances: [] as unknown[],
    actions: [] as unknown[],
    events: [] as string[],
  };
  @Controller()
  class RecoveryController {
    constructor(@Inject(RevalidateServiceInterface) private readonly revalidation: RevalidateServiceInterface) {
      state.instances.push(this);
    }
    async loader(): Promise<string> {
      state.loads++;
      await state.deferred?.promise;
      if (state.loaderError)
        throw state.escalateLoader ? createRuntimeExceptionSignal(state.loaderError) : state.loaderError;
      return 'loaded';
    }
    action(args: ControllerArgs<WithPayload<TestActionPayload, WithProps<TestWidgetProps>>>): string {
      state.actions.push({ payload: args.payload, props: args.props });
      if (state.actionError) throw createRuntimeExceptionSignal(state.actionError);
      return 'saved';
    }
    async delayedFailure(): Promise<void> {
      await state.deferred?.promise;
      throw createRuntimeExceptionSignal(new Error('old invocation failed'));
    }
    async submitAndRefresh(payload: TestActionPayload): Promise<void> {
      this.action({ payload, props: { value: 'initial' }, signal: new AbortController().signal });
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
  class RecoveryProvider implements ProviderInterface<TestWidgetProps> {
    initialize(): void {
      state.events.push('initialize');
    }
    prepare(): void {
      state.events.push('prepare');
    }
    activate(): void {
      state.events.push('activate');
    }
    revalidate(): void {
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
  class RecoveryWidget extends WidgetDefinition<TestWidgetProps> {}
  configureWidgetRuntimeDefinition(RecoveryWidget, { providers: [RecoveryProvider] });
  const scope = new ApplicationScope();
  scope.bindSession(new SessionRuntimeState());
  installTestRuntimeContext(scope);
  return {
    runtime: new WidgetRuntime(scope, getWidgetRuntimeDefinition(RecoveryWidget), { value: 'initial' }),
    state,
    Controller: RecoveryController,
  };
};
