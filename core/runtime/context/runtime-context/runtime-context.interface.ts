import type { ApplicationStoreInterface } from '../../../application/store/application-store';
import type { DisposableRegistryInterface } from '../../../application/disposable/disposable-registry';
import type { ApplicationControllerInterface } from '../../../application/lifecycle/application-lifecycle';
import type { SessionRuntimeStateInterface } from '../../../application/session/session-runtime-state';

export interface RuntimeContextInterface {
  readonly app: ApplicationControllerInterface;
  readonly store: ApplicationStoreInterface;
  readonly disposables: DisposableRegistryInterface;
  readonly session: SessionRuntimeStateInterface;
  readonly signal: AbortSignal;
}
