import type { MetadataValues } from '../../../../metadata/declaration/metadata';
import { MetadataService } from '../../../../metadata/runtime/metadata-service';
import { MetadataServiceInterface } from '../../../../metadata/service/metadata-service';
import type { BindingRegistryInterface } from '../../../../di/binding/binding-registry';
import { RuntimeScope } from '../../base/runtime-scope';
import { LoaderTransactionService } from '../../../../controller/runtime/loader-transaction';
import { getTransferScope } from '../../../transfer/transfer-context';

export class ModuleScope extends RuntimeScope {
  constructor(parent: RuntimeScope, registerBindings?: (registry: BindingRegistryInterface) => void) {
    super(parent, getTransferScope(parent)?.child('module'));

    const transactions = new LoaderTransactionService();
    this.register((registry) => registry.bind(LoaderTransactionService).toConstantValue(transactions));
    this.onDispose(() => transactions.dispose());

    if (registerBindings) {
      this.register(registerBindings);
    }
  }
  bindMetadata(defaults: MetadataValues): void {
    const metadata = new MetadataService(defaults, getTransferScope(this));
    this.register((registry) => registry.bind(MetadataServiceInterface).toConstantValue(metadata));
    this.onDispose(() => metadata.dispose());
  }
}
