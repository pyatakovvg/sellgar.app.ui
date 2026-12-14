import type { Application } from '../../../application/lifecycle/application';
import type { ModuleRuntime } from '../../../../core/module/runtime/module-runtime';
import type { ModuleMetadata } from '../../../module/declaration/module';
import { MetadataServiceInterface } from '../../../../core/metadata/service/metadata-service';
import { collectRouteEntries } from '../route-registry';
import type { RoutingSnapshot } from './routing-snapshot';

/** Restore initial loader results within core preparation; later loaders execute normally. */
export function prepareRouting(app: Application, snapshot?: RoutingSnapshot): () => void {
  if (!snapshot || snapshot.transfer) return () => {};
  const entries = collectRouteEntries(app.routingRuntime.router);
  const watched = new WeakSet<ModuleRuntime<ModuleMetadata>>();
  const replay = new Map(snapshot.modules.map((entry) => [entries.get(entry.id), entry.snapshot]));
  const releases = new Set<() => void>();
  const watch = () => {
    for (const route of app.routingRuntime.getPendingRouteRuntimes()) {
      const runtime = route.getModuleRuntimeOrNull();
      if (!runtime || watched.has(runtime)) continue;
      watched.add(runtime);
      let unsubscribe = () => {};
      const seed = () => {
        const module = runtime.getPendingModuleOrNull();
        if (!module) return;
        unsubscribe();
        releases.delete(unsubscribe);
        const prepared = replay.get(route.route);
        replay.delete(route.route);
        if (!prepared) return;
        const controllers = [...module.controllers];
        releases.add(() => {
          for (const [token, controller] of controllers) module.controllers.set(token, controller);
        });
        if (controllers.length !== prepared.controllers.length) throw new Error('Hydration controller mismatch.');
        if (prepared.metadata) {
          const metadata = module.scope.get(MetadataServiceInterface);
          metadata.set.title(prepared.metadata.title);
          metadata.set.description(prepared.metadata.description);
        }
        for (const [index, [token, controller]] of controllers.entries()) {
          let seeded = true;
          const methods = new Map<PropertyKey, unknown>();
          module.controllers.set(
            token,
            new Proxy(controller, {
              get(target, property) {
                const value: unknown = Reflect.get(target, property, target);
                if (typeof value !== 'function' || property === 'constructor') return value;
                if (!methods.has(property)) {
                  methods.set(property, (...args: unknown[]) => {
                    if (property === 'loader' && seeded) {
                      seeded = false;
                      return Promise.resolve(prepared.controllers[index]!.data);
                    }
                    return Reflect.apply(value, target, args);
                  });
                }
                return methods.get(property);
              },
              set: (target, property, value) => Reflect.set(target, property, value, target),
            }),
          );
        }
      };
      unsubscribe = runtime.subscribe(seed);
      releases.add(unsubscribe);
      seed();
    }
  };
  const unsubscribe = app.routingRuntime.subscribe(watch);
  watch();
  return () => {
    unsubscribe();
    for (const release of releases) release();
    releases.clear();
  };
}
