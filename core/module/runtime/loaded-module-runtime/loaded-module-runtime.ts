import { getMetadataDefaults } from '../../../metadata/declaration/metadata';
import { ControllerLoaderTransfer } from '../../../controller/runtime/controller-loader-transfer';
import type { ControllerArgs, RuntimeController, WithParams, WithProps } from '../../../controller/contract/controller';
import { ApplicationReportDispatcherInterface } from '../../../application/reporting/application-report';
import { createControllerLoaderData, type ControllerLoaderData } from '../../../controller/data/controller-loader-data';
import type { DependencyToken } from '../../../di/token/dependency-token';
import { executeGuardedMethod } from '../../../guard/runtime/guard-method-executor';
import type { ModuleRuntimeDefinition } from '../../contract/module-runtime-definition';
import { captureRuntimeFailure } from '../../../runtime/failure/runtime-failure-signal';
import { reportRuntimeFailure, type RuntimeOwner } from '../../../runtime/failure/runtime-failure';
import { executeRuntimeParticipant } from '../../../runtime/operation/runtime-operation';
import { ProviderPipeline } from '../../../runtime/provider/provider-pipeline';
import { ModuleScope } from '../../../runtime/scope/kind/module-scope';
import { LoaderTransactionService, settleLoaderTasks } from '../../../controller/runtime/loader-transaction';
import type { NavigationOperation } from '../../../router/runtime/navigation-operation';
import { createRuntimeExecution } from '../../../runtime/operation/runtime-execution';
import {
  createControllerResourceRuntime,
  type ControllerResourceRuntime,
} from '../../../runtime/controller/controller-resources';

export type LoadedModuleControllerContext = ControllerArgs<WithParams<Record<string, unknown>, WithProps<object>>>;

export interface LoadedModuleRuntime<TPresentation = unknown> {
  readonly controllers: Map<DependencyToken<unknown>, RuntimeController>;
  readonly definition: ModuleRuntimeDefinition<TPresentation>;
  readonly reporter: ApplicationReportDispatcherInterface;
  loaderData: ControllerLoaderData;
  loaderTransfer?: ControllerLoaderTransfer;
  readonly owner: RuntimeOwner;
  readonly providerPipeline: ProviderPipeline;
  readonly scope: ModuleScope;
  readonly resources: ControllerResourceRuntime;
}

export const createLoadedModuleRuntime = async <TPresentation>(
  scope: ModuleScope,
  definition: ModuleRuntimeDefinition<TPresentation>,
  owner: RuntimeOwner,
): Promise<LoadedModuleRuntime<TPresentation>> => {
  const controllers = new Map<DependencyToken<unknown>, RuntimeController>();
  const reporter = scope.get(ApplicationReportDispatcherInterface);
  let resources: ControllerResourceRuntime | undefined;

  scope.bindMetadata(getMetadataDefaults(definition.token));

  try {
    scope.activate(definition.token, { collectControllerBindings: true });

    for (const bindingOwner of definition.bindingOwners) {
      scope.activate(bindingOwner);
    }

    resources = createControllerResourceRuntime(scope);
    for (const controllerToken of scope.getControllerTokens()) {
      controllers.set(controllerToken, resources.resolve(controllerToken));
    }

    const runtime: LoadedModuleRuntime<TPresentation> = {
      controllers,
      definition,
      reporter,
      loaderData: createControllerLoaderData([]),
      owner,
      providerPipeline: new ProviderPipeline(scope, definition.providers, owner),
      scope,
      resources,
    };
    runtime.loaderTransfer = new ControllerLoaderTransfer(scope, () => runtime.loaderData);
    return runtime;
  } catch (error) {
    resources?.beginRelease();
    await disposeControllers(controllers, reporter, owner);
    await disposeControllerResources(resources, reporter, owner);
    await disposeModuleScope(scope, reporter, owner);
    throw error;
  }
};

export interface LoadLoadedModuleRuntimeOptions {
  readonly revalidate?: (signal: AbortSignal) => void | Promise<void>;
  readonly navigationOperation?: NavigationOperation;
  readonly abortMessage?: string;
  readonly controllerToken?: DependencyToken<unknown>;
  readonly setup?: boolean;
}

export const loadLoadedModuleRuntime = async (
  runtime: LoadedModuleRuntime,
  args: LoadedModuleControllerContext,
  options: LoadLoadedModuleRuntimeOptions = {},
): Promise<ControllerLoaderData> => {
  const execution = createRuntimeExecution(
    options.setup === false ? 'revalidation' : 'load',
    runtime.scope,
    options.navigationOperation,
  );

  return runtime.scope
    .get(LoaderTransactionService)
    .run(args.signal, () => loadModuleData(runtime, args, options), execution);
};

const loadModuleData = async (
  runtime: LoadedModuleRuntime,
  args: LoadedModuleControllerContext,
  options: LoadLoadedModuleRuntimeOptions,
): Promise<ControllerLoaderData> => {
  const abortMessage = options.abortMessage ?? 'Выполнение модуля было прервано.';
  const context = createProviderContext(runtime, args);

  if (options.setup === false) {
    const [loaderData] = await settleLoaderTasks([
      loadControllers(runtime, args, options.controllerToken),
      runtime.providerPipeline.revalidate(context),
      Promise.resolve().then(() => options.revalidate?.(args.signal)),
    ]);

    throwIfAborted(args.signal, abortMessage);

    return loaderData;
  }

  await runtime.providerPipeline.initialize(context);
  throwIfAborted(args.signal, abortMessage);

  const [loaderData] = await settleLoaderTasks([
    loadControllers(runtime, args, options.controllerToken),
    runtime.providerPipeline.hasPendingPreparation ? undefined : runtime.providerPipeline.prepare(context),
  ]);

  throwIfAborted(args.signal, abortMessage);
  await runtime.providerPipeline.activate(context);
  throwIfAborted(args.signal, abortMessage);

  return loaderData;
};

export const executeLoadedModuleAction = async <TPayload>(
  runtime: LoadedModuleRuntime,
  controllerToken: DependencyToken<unknown>,
  payload: TPayload,
  args: LoadedModuleControllerContext,
): Promise<unknown> => {
  const controller = runtime.controllers.get(controllerToken);

  if (!controller?.action) {
    throw new Error('Действие контроллера модуля недоступно.');
  }

  const actionArgs = runtime.scope.createContext(args.signal, {
    params: args.params,
    payload,
    props: args.props,
  });

  return await executeRuntimeParticipant(
    {
      operation: 'action',
      owner: runtime.owner,
      participant: { kind: 'controller', token: controllerToken },
    },
    () =>
      executeGuardedMethod({
        context: actionArgs,
        execute: () => controller.action?.(actionArgs),
        method: 'action',
        scope: runtime.scope,
        target: controller,
        token: controllerToken,
      }),
  );
};

export const disposeLoadedModuleRuntime = async (runtime: LoadedModuleRuntime): Promise<void> => {
  runtime.resources.beginRelease();
  await disposeControllers(runtime.controllers, runtime.reporter, runtime.owner);
  await disposeControllerResources(runtime.resources, runtime.reporter, runtime.owner);
  await runtime.providerPipeline.dispose();
  await disposeModuleScope(runtime.scope, runtime.reporter, runtime.owner);
};

const disposeControllerResources = async (
  resources: ControllerResourceRuntime | undefined,
  reporter: ApplicationReportDispatcherInterface,
  owner: RuntimeOwner,
): Promise<void> => {
  try {
    await resources?.dispose();
  } catch (error) {
    await reportCleanupFailure(reporter, owner, error, 'controller.resources.dispose');
  }
};

const loadControllers = async (
  runtime: LoadedModuleRuntime,
  args: LoadedModuleControllerContext,
  controllerToken?: DependencyToken<unknown>,
): Promise<ControllerLoaderData> => {
  const controllers = selectControllers(runtime.controllers, controllerToken);
  const entries = await settleLoaderTasks(
    controllers.map(async ([token, controller]) => {
      const restored = runtime.loaderTransfer?.take(token);
      const value = controller.loader
        ? await executeRuntimeParticipant(
            {
              operation: 'loader',
              owner: runtime.owner,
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
};

const selectControllers = (
  controllers: ReadonlyMap<DependencyToken<unknown>, RuntimeController>,
  controllerToken?: DependencyToken<unknown>,
): Array<[DependencyToken<unknown>, RuntimeController]> => {
  if (controllerToken === undefined) {
    return [...controllers];
  }

  const controller = controllers.get(controllerToken);

  if (controller === undefined) {
    throw new Error('Контроллер модуля недоступен.');
  }

  return [[controllerToken, controller]];
};

const createProviderContext = (runtime: LoadedModuleRuntime, args: LoadedModuleControllerContext) => {
  return {
    params: args.params,
    props: args.props,
    scope: runtime.scope,
    signal: args.signal,
  };
};

const throwIfAborted = (signal: AbortSignal, message: string): void => {
  if (signal.aborted) {
    throw new Error(message);
  }
};

const disposeControllers = async (
  controllers: ReadonlyMap<DependencyToken<unknown>, RuntimeController>,
  reporter: ApplicationReportDispatcherInterface,
  owner: RuntimeOwner,
): Promise<void> => {
  const results = await Promise.allSettled(
    [...controllers.values()].reverse().map((controller) => Promise.resolve().then(() => controller.dispose?.())),
  );

  await Promise.allSettled(
    results.map((result) => {
      return result.status === 'rejected'
        ? reportCleanupFailure(reporter, owner, result.reason, 'controller.dispose')
        : Promise.resolve();
    }),
  );
};

const disposeModuleScope = async (
  scope: ModuleScope,
  reporter: ApplicationReportDispatcherInterface,
  owner: RuntimeOwner,
): Promise<void> => {
  try {
    scope.dispose();
  } catch (error) {
    await reportCleanupFailure(reporter, owner, error, 'scope.dispose');
  }
};

const reportCleanupFailure = async (
  reporter: ApplicationReportDispatcherInterface,
  owner: RuntimeOwner,
  error: unknown,
  operation: string,
): Promise<void> => {
  await reportRuntimeFailure(
    reporter,
    captureRuntimeFailure(error, {
      operation,
      owner,
      participant: { kind: 'runtime' },
    }),
    owner,
    'cleanup.contained',
    'disposing',
  );
};
