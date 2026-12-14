type Disposal = () => Promise<void>;
type Registry = Map<string, Set<Disposal>>;
const key = Symbol.for('@sellgar/app/next:ssr-disposal-scopes');
const host = globalThis as typeof globalThis & { [key]?: Registry };
const scopes = (host[key] ??= new Map());

/** RSC and Client SSR use different compiled module graphs within one Node request. */
export function openRenderingScope(id: string): void {
  if (scopes.has(id)) throw new Error('Duplicate SSR rendering scope.');
  scopes.set(id, new Set());
}

export function registerServerDisposal(id: string, dispose: Disposal): void {
  const scope = scopes.get(id);
  if (!scope) throw new Error('SSR rendering scope is closed.');
  scope.add(dispose);
}

export async function closeRenderingScope(id: string): Promise<void> {
  const scope = scopes.get(id);
  scopes.delete(id);
  const results = await Promise.allSettled([...(scope ?? [])].map((dispose) => dispose()));
  const errors = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []));
  if (errors.length) throw new AggregateError(errors, 'SSR rendering cleanup failed.');
}
