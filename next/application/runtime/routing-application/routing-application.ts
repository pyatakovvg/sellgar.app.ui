import type { RouterBridgeInterface } from '../../../../core/router/bridge/router-bridge';
import type { ApplicationSnapshot } from '../../state/application-state';
import type { Application } from '../../lifecycle/application';
import { BrowserBridge, ServerBridge } from '../../../router/bridge/route-bridge';
import { prepareRouting, type RoutingSnapshot } from '../../../router/runtime/routing-snapshot';

export interface ApplicationFactoryContext {
  readonly routerBridge?: RouterBridgeInterface;
  readonly snapshot?: ApplicationSnapshot;
  readonly request?: { readonly headers: Readonly<Record<string, string>>; readonly url?: string };
}
export type ApplicationFactory = (context?: ApplicationFactoryContext) => Application | Promise<Application>;

export async function startRoutingApplication(
  factory: ApplicationFactory,
  context: ApplicationFactoryContext,
  bridge: BrowserBridge | ServerBridge,
  initial?: RoutingSnapshot,
): Promise<{ app: Application; bridge: BrowserBridge | ServerBridge; dispose(): Promise<void> }> {
  const app = await factory({ ...context, routerBridge: bridge });
  let release = () => {};
  let disposal: Promise<void> | undefined;
  const dispose = () =>
    (disposal ??= Promise.resolve().then(async () => {
      release();
      await app.dispose();
    }));
  try {
    app.compose();
    if (context.snapshot) app.hydrateSnapshot(context.snapshot);
    release = prepareRouting(app, initial);
    try {
      await app.initialize();
    } finally {
      release();
      release = () => {};
    }
    if (app.lifecycle.phase !== 'ready')
      throw app.lifecycle.exception?.cause ?? new Error('Routing application failed.');
    return { app, bridge, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
