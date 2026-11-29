import type { BindingRegistryInterface } from '../../../../core/di/binding/binding-registry';

import { NavigationActivity } from '../../runtime/navigation-activity';
import { NextNavigateServiceInterface } from '../../service/navigate-service';

export class NavigationBindings {
  register(registry: BindingRegistryInterface): void {
    registry.bind(NavigationActivity).toSelf().inSingletonScope();
    registry.bind(NextNavigateServiceInterface).toService(NavigationActivity);
  }
}
