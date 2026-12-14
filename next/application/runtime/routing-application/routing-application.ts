import { attachApplicationRequest } from '../application-request';

import type { RouterBridgeInterface } from '../../../../core/router/bridge/router-bridge';
import { attachTransferSession } from '../../../../core/runtime/transfer/transfer-context';
import { TransferSession } from '../../../../core/runtime/transfer/transfer-session';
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
  const transfer = new TransferSession(initial?.transfer);
  const detach = attachTransferSession(bridge, transfer);
  const detachRequest = attachApplicationRequest(bridge, {
    headers: Object.freeze({ ...context.request?.headers }),
    server: typeof window === 'undefined',
  });
  let app: Application;
  try {
    app = await factory({ ...context, routerBridge: bridge });
  } catch (error) {
    transfer.dispose();
    throw error;
  } finally {
    detach();
    detachRequest();
  }
  let release = () => {};
  let disposal: Promise<void> | undefined;
  const dispose = () =>
    (disposal ??= Promise.resolve().then(async () => {
      release();
      try {
        await app.dispose();
      } finally {
        transfer.dispose();
      }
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
    transfer.completeRestore();
    return { app, bridge, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
