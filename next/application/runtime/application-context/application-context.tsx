'use client';

import React from 'react';
import type { Application } from '../../lifecycle/application';
import type { ApplicationStateToken } from '../../state/application-state';

export const ApplicationContext = React.createContext<Application | null>(null);
export const ApplicationSnapshotContext = React.createContext<Readonly<Record<string, unknown>>>({});
export const ApplicationPreparationContext = React.createContext<(() => Promise<Application>) | null>(null);

export function useApplication() {
  return React.useContext(ApplicationContext);
}
export function useReadyApplication() {
  const prepare = React.useContext(ApplicationPreparationContext);
  if (!prepare) throw new Error('Application host is missing.');
  return prepare;
}
export function useApplicationState<T>(token: ApplicationStateToken<T>): T {
  const snapshot = React.useContext(ApplicationSnapshotContext);
  const initial = React.useMemo(() => token.deserialize(snapshot[token.key]), [snapshot, token]);
  const application = useApplication();
  if (!application) throw new Error('Application host is missing.');
  const state = application.getDependency(token);
  return React.useSyncExternalStore(state.subscribe, state.getSnapshot, () => initial);
}
export function useModuleReady(): boolean {
  const app = useApplication();
  return React.useSyncExternalStore(
    React.useCallback((listener) => app?.subscribe(listener) ?? (() => {}), [app]),
    () => app?.lifecycle.phase === 'ready',
    () => app?.lifecycle.phase === 'ready',
  );
}
