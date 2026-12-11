import { RuntimeContextFactory } from '..';
import { ApplicationStore, ApplicationStoreInterface } from '../../../../application/store/application-store';
import {
  DisposableRegistry,
  DisposableRegistryInterface,
} from '../../../../application/disposable/disposable-registry';
import {
  SessionRuntimeState,
  SessionRuntimeStateInterface,
} from '../../../../application/session/session-runtime-state';
import type { ApplicationControllerInterface } from '../../../../application/lifecycle/application-lifecycle';
import type { ApplicationScope } from '../../../scope/kind/application-scope';
import type { RuntimeContextInterface } from '../runtime-context.interface.ts';

export const createTestRuntimeContext = (overrides: Partial<RuntimeContextInterface> = {}): RuntimeContextInterface => {
  const app: ApplicationControllerInterface = {
    lifecycle: { exception: null, phase: 'ready' },
    location: null,
    subscribe: () => () => undefined,
    subscribeLocation: () => () => undefined,
  };
  return {
    app,
    session: new SessionRuntimeState(),
    store: new ApplicationStore(),
    disposables: new DisposableRegistry(),
    signal: new AbortController().signal,
    ...overrides,
  };
};

export const installTestRuntimeContext = (
  scope: ApplicationScope,
  overrides: Partial<RuntimeContextInterface> = {},
): RuntimeContextInterface => {
  if (scope.has(RuntimeContextFactory)) {
    if (Object.keys(overrides).length > 0) {
      throw new Error('Runtime context is already installed.');
    }
    return scope.get(RuntimeContextFactory).create();
  }
  const context = createTestRuntimeContext({
    ...(scope.has(SessionRuntimeStateInterface) ? { session: scope.get(SessionRuntimeStateInterface) } : {}),
    ...(scope.has(ApplicationStoreInterface) ? { store: scope.get(ApplicationStoreInterface) } : {}),
    ...(scope.has(DisposableRegistryInterface) ? { disposables: scope.get(DisposableRegistryInterface) } : {}),
    ...overrides,
  });
  scope.bindRuntimeContext(context);
  return context;
};
