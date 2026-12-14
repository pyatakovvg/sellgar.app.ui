import type { BindingRegistryInterface } from '../../../../di/binding/binding-registry';
import { RuntimeScope } from '../../base/runtime-scope';
import { LoaderTransactionService } from '../../../../controller/runtime/loader-transaction';
import type { TransferScope } from '../../../transfer/transfer-session';

export class WidgetScope extends RuntimeScope {
  constructor(
    parent: RuntimeScope,
    registerBindings?: (registry: BindingRegistryInterface) => void,
    transfer?: TransferScope,
  ) {
    super(parent, transfer);

    const transactions = new LoaderTransactionService();
    this.register((registry) => registry.bind(LoaderTransactionService).toConstantValue(transactions));
    this.onDispose(() => transactions.dispose());

    if (registerBindings) {
      this.register(registerBindings);
    }
  }
}
