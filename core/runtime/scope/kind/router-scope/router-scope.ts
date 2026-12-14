import type { BindingRegistryInterface } from '../../../../di/binding/binding-registry';
import { RuntimeScope } from '../../base/runtime-scope';
import type { TransferScope } from '../../../transfer/transfer-session';

export class RouterScope extends RuntimeScope {
  constructor(
    parent: RuntimeScope,
    registerBindings?: (registry: BindingRegistryInterface) => void,
    transfer?: TransferScope,
  ) {
    super(parent, transfer);

    if (registerBindings) {
      this.register(registerBindings);
    }
  }
}
