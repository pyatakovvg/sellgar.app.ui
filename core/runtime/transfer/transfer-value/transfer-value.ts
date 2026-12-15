import { instanceToPlain, plainToInstance } from 'class-transformer';

import { getTransferConstructor, getTransferIdentity, isTransferConstructor } from '../transfer-identity';

export type TransferValue =
  | null
  | boolean
  | number
  | string
  | { readonly kind: 'undefined' }
  | { readonly kind: 'array'; readonly items: readonly TransferValue[] }
  | { readonly kind: 'instance'; readonly identity: string; readonly value: TransferValue }
  | { readonly kind: 'object'; readonly entries: readonly (readonly [string, TransferValue])[] };

export function encodeTransferValue(value: unknown, ancestors = new Set<object>()): TransferValue {
  if (value === undefined) return { kind: 'undefined' };
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || value === null) throw new Error('Transfer requires JSON-compatible data.');
  if (ancestors.has(value)) throw new Error('Transfer data must not contain cycles.');
  const prototype: unknown = Object.getPrototypeOf(value);
  if (isTransferConstructor(value.constructor)) {
    assertNoCycles(value, ancestors);
    return {
      kind: 'instance',
      identity: getTransferIdentity(value.constructor),
      value: encodeTransferValue(instanceToPlain(value), ancestors),
    };
  }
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

export function decodeTransferValue(value: unknown, restoreInstances = true): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Invalid transfer value.');
  const record = value as Record<string, unknown>;
  if (record.kind === 'undefined') return undefined;
  if (record.kind === 'array' && Array.isArray(record.items))
    return record.items.map((item) => decodeTransferValue(item, restoreInstances));
  if (record.kind === 'instance' && typeof record.identity === 'string' && record.identity.length > 0) {
    const data = decodeTransferValue(record.value, restoreInstances);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid transfer instance.');
    if (!restoreInstances) return data;
    const target = getTransferConstructor(record.identity);
    return plainToInstance(target, data);
  }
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
        value: decodeTransferValue(entry[1], restoreInstances),
      });
    }
    return result;
  }
  throw new Error('Invalid transfer value.');
}

function assertNoCycles(value: object, ancestors: Set<object>): void {
  if (ancestors.has(value)) throw new Error('Transfer data must not contain cycles.');
  ancestors.add(value);
  try {
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(value))) {
      if (!descriptor.enumerable) continue;
      if (!('value' in descriptor) && !isTransferConstructor(value.constructor))
        throw new Error('Transfer data must not contain accessors.');
      const item: unknown = Reflect.get(value, key);
      if (typeof item === 'function') throw new Error('Transfer requires JSON-compatible data.');
      if (item && typeof item === 'object') assertNoCycles(item, ancestors);
    }
  } finally {
    ancestors.delete(value);
  }
}
