import type { RuntimeScope } from '../../scope/base/runtime-scope';

import type { RuntimeContextInterface } from '../../context/runtime-context';

const providerScopes = new WeakMap<RuntimeContextInterface, RuntimeScope>();

export const bindProviderScope = <TContext extends RuntimeContextInterface>(
  context: TContext,
  scope: RuntimeScope,
): TContext => {
  providerScopes.set(context, scope);

  return context;
};

export const getProviderScope = (context: RuntimeContextInterface): RuntimeScope => {
  const scope = providerScopes.get(context);

  if (!scope) {
    throw new Error('Runtime scope provider-контекста недоступен.');
  }

  return scope;
};
