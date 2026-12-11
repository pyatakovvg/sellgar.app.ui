import type { DependencyToken } from '../../../di/token/dependency-token';
import type { RuntimeContextInterface } from '../../../runtime/context/runtime-context';

export abstract class ApplicationInitializerInterface {
  abstract execute(context: RuntimeContextInterface): void | Promise<void>;
}

export type ApplicationInitializerToken = DependencyToken<ApplicationInitializerInterface>;
