export type TransferValue =
  | null
  | boolean
  | number
  | string
  | { readonly kind: 'undefined' }
  | { readonly kind: 'array'; readonly items: readonly TransferValue[] }
  | { readonly kind: 'object'; readonly entries: readonly (readonly [string, TransferValue])[] };

export function encodeTransferValue(value: unknown, ancestors = new Set<object>()): TransferValue {
  if (value === undefined) return { kind: 'undefined' };
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || value === null) throw new Error('Transfer requires JSON-compatible data.');
  if (ancestors.has(value)) throw new Error('Transfer data must not contain cycles.');
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) {
    throw new Error('Transfer data must contain plain objects, arrays and primitives.');
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value))
      return { kind: 'array', items: Array.from(value, (item) => encodeTransferValue(item, ancestors)) };
    const entries = Object.entries(Object.getOwnPropertyDescriptors(value)).flatMap(([key, descriptor]) => {
      if (!descriptor.enumerable) return [];
      if (!('value' in descriptor)) throw new Error('Transfer data must not contain accessors.');
      return [[key, encodeTransferValue(descriptor.value, ancestors)] as const];
    });
    return { kind: 'object', entries };
  } finally {
    ancestors.delete(value);
  }
}

export function decodeTransferValue(value: unknown): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid transfer value.');
  const record = value as Record<string, unknown>;
  if (record.kind === 'undefined') return undefined;
  if (record.kind === 'array' && Array.isArray(record.items)) return record.items.map(decodeTransferValue);
  if (record.kind === 'object' && Array.isArray(record.entries)) {
    const result: Record<string, unknown> = {};
    for (const entry of record.entries) {
      if (
        !Array.isArray(entry) ||
        entry.length !== 2 ||
        typeof entry[0] !== 'string' ||
        Object.hasOwn(result, entry[0])
      ) {
        throw new Error('Invalid transfer object entry.');
      }
      Object.defineProperty(result, entry[0], {
        configurable: true,
        enumerable: true,
        writable: true,
        value: decodeTransferValue(entry[1]),
      });
    }
    return result;
  }
  throw new Error('Invalid transfer value.');
}
