const identityKey = Symbol.for('@sellgar/app:transfer:identity');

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
