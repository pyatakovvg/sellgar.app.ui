import type { ApplicationRequestInterface } from './application-request.interface';

const requests = new WeakMap<object, ApplicationRequestInterface>();

export function attachApplicationRequest(bridge: object, request: ApplicationRequestInterface): () => void {
  if (requests.has(bridge)) throw new Error('An application request is already attached to this bridge.');

  requests.set(bridge, request);

  return () => { requests.delete(bridge); };
}

export function getApplicationRequest(bridge: object): ApplicationRequestInterface {
  return requests.get(bridge) ?? { headers: {}, server: typeof window === 'undefined' };
}
