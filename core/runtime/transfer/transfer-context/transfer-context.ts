import type { TransferScope, TransferSession } from '../transfer-session';

const scopes = new WeakMap<object, TransferScope>();
const sessions = new WeakMap<object, TransferSession>();

export function getTransferScope(owner: object | undefined): TransferScope | undefined {
  return owner === undefined ? undefined : scopes.get(owner);
}

export function setTransferScope(owner: object, scope: TransferScope | undefined): void {
  if (scope) scopes.set(owner, scope);
}

export function attachTransferSession(bridge: object, session: TransferSession): () => void {
  if (sessions.has(bridge)) throw new Error('A transfer session is already attached to this bridge.');
  sessions.set(bridge, session);
  return () => {
    if (sessions.get(bridge) === session) sessions.delete(bridge);
  };
}

export function getTransferSession(owner: object): TransferSession | undefined {
  return sessions.get(owner);
}

export function inheritTransferSession(owner: object, source: object): TransferSession | undefined {
  const session = sessions.get(source);
  if (session) sessions.set(owner, session);
  return session;
}
