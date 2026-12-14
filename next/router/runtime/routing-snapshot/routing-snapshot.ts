import type { Application } from '../../../application/lifecycle/application';
import { getTransferSession } from '../../../../core/runtime/transfer/transfer-context';
import type { TransferSnapshot } from '../../../../core/runtime/transfer/transfer-session';
import type { ApplicationSnapshot } from '../../../application/state/application-state';
import type { MetadataValues } from '../../../../core/metadata/declaration/metadata';
import { MetadataServiceInterface } from '../../../../core/metadata/service/metadata-service';
import { collectRouteEntries } from '../route-registry';

export interface ModuleSnapshot {
  readonly params: Readonly<Record<string, unknown>>;
  readonly metadata: MetadataValues;
  readonly controllers: readonly { readonly data: unknown }[];
}

export interface RoutingSnapshot {
  readonly renderingScope?: string;
  readonly bootUrl: string;
  readonly states: ApplicationSnapshot;
  readonly transfer?: TransferSnapshot;
  readonly modules: readonly { readonly id: string; readonly snapshot: ModuleSnapshot }[];
}

export function captureRoutingSnapshot(app: Application, bootUrl: string): RoutingSnapshot {
  const root = app.routingRuntime;
  const state = root.getSnapshot();
  if (state.phase === 'failed') throw state.exception?.cause ?? new Error('Router failed.');
  if (app.routingSnapshot.decision !== null) return { bootUrl, modules: [], states: app.captureSnapshot() };
  const registry = collectRouteEntries(root.router);
  const modules: RoutingSnapshot['modules'][number][] = [];
  for (const route of root.getActiveRouteRuntimes()) {
    const state = route.getSnapshot();
    if (state.phase === 'failed') throw state.exception?.cause ?? new Error('Route failed.');
    const runtime = route.getModuleRuntimeOrNull();
    if (!runtime?.getActiveModuleOrNull()) continue;
    const id = [...registry].find(([, declaration]) => declaration === route.route)?.[0];
    if (id === undefined) throw new Error('Active route is missing from the declaration registry.');
    const module = runtime.getActiveModule();
    modules.push({
      id,
      snapshot: {
        params: { ...route.getParams() },
        metadata: module.scope.get(MetadataServiceInterface).getSnapshot(),
        controllers: [...module.controllers.keys()].map((token) => ({ data: runtime.getLoaderData(token) })),
      },
    });
  }
  return { bootUrl, modules, states: app.captureSnapshot(), transfer: getTransferSession(app)?.capture() };
}
