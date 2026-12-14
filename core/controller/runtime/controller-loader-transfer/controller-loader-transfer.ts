import type { DependencyToken } from '../../../di/token/dependency-token';
import type { ControllerLoaderData } from '../../data/controller-loader-data';
import type { RuntimeScope } from '../../../runtime/scope/base/runtime-scope';
import { getTransferScope } from '../../../runtime/transfer/transfer-context';
import { getTransferIdentity } from '../../../runtime/transfer/transfer-identity';
import { LoaderTransactionService } from '../loader-transaction';

export class ControllerLoaderTransfer {
  private readonly restored = new Map<string, unknown>();
  private readonly execution?: LoaderTransactionService;

  constructor(scope: RuntimeScope, read: () => ControllerLoaderData) {
    const transfer = getTransferScope(scope);
    if (!transfer) return;
    this.execution = scope.get(LoaderTransactionService);
    const identities = new Set(scope.getControllerTokens().map((token) => getTransferIdentity(token as object)));
    transfer.connect('loader-results', {
      capture: () => [...read().values].map(([token, value]) => [getTransferIdentity(token as object), value]),
      restore: (value) => {
        if (!Array.isArray(value) || value.length !== identities.size)
          throw new Error('Transferred controllers do not match the runtime.');
        for (const entry of value) {
          if (
            !Array.isArray(entry) ||
            entry.length !== 2 ||
            typeof entry[0] !== 'string' ||
            !identities.has(entry[0]) ||
            this.restored.has(entry[0])
          ) {
            throw new Error('Invalid transferred controller result.');
          }
          this.restored.set(entry[0], entry[1]);
        }
      },
    });
  }

  take(token: DependencyToken<unknown>): { readonly value: unknown } | undefined {
    if (this.restored.size === 0) return undefined;
    const id = getTransferIdentity(token as object);
    if (!this.restored.has(id)) return undefined;
    const value = this.restored.get(id);
    this.execution!.requireCurrent().enlist({
      current: () => true,
      commit: () => {
        this.restored.delete(id);
      },
      discard: () => {},
    });
    return { value };
  }
}
