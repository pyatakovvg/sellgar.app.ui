const identityKey = Symbol.for('@sellgar/app:transfer:identity');
const constructors = new Map<string, unknown>();

export function registerTransferConstructor<T extends object>(identity: string, constructor: T): T {
  constructors.set(identity, constructor);
  return constructor;
}

export function isTransferConstructor(value: unknown): value is new () => object {
  if (typeof value !== 'function' || !Object.hasOwn(value, identityKey)) return false;
  const identity: unknown = Reflect.get(value, identityKey);
  return typeof identity === 'string' && constructors.has(identity);
}

export function getTransferConstructor(identity: string): new () => object {
  const constructor = constructors.get(identity);
  if (typeof constructor !== 'function') throw new Error(`Transfer constructor is not loaded: ${identity}`);
  return constructor as new () => object;
}

export function getTransferIdentity(token: object): string {
  const identity: unknown = Reflect.get(token, identityKey);
  if (typeof identity !== 'string' || identity.length === 0) {
    throw new Error('Transfer declaration identity is missing. Use the SSR adapter build transform.');
  }
  return identity;
}

export function createTransferParamsKey(params: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(
    Object.keys(params)
      .sort()
      .map((key) => [key, params[key]]),
  );
}
