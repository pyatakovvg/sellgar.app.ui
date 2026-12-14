'use client';

import React from 'react';
import { createApplication } from 'sellgar-next-routed-application';
import { registerServerDisposal } from '@sellgar/app/next/internal/ssr-lifecycle';
import { BrowserBridge, ServerBridge } from '../../../router/bridge/route-bridge';
import { startRoutingApplication } from '../../runtime/routing-application';
import type { RoutingSnapshot } from '../../../router/runtime/routing-snapshot';
import {
  ApplicationContext,
  ApplicationSnapshotContext,
  ApplicationPreparationContext,
} from '../../runtime/application-context';

interface RenderSession {
  readonly snapshot: RoutingSnapshot;
  readonly runtime: Awaited<ReturnType<typeof startRoutingApplication>>;
  readonly View: React.FC;
  leases: number;
}
const preparations = new Map<string, Promise<RenderSession>>();

/** Prepare the same renderer before SSR and hydration, instead of swapping a placeholder renderer after mount. */
function prepare(serialized: string): Promise<RenderSession> {
  const existing = preparations.get(serialized);
  if (existing) return existing;
  const snapshot = JSON.parse(serialized) as RoutingSnapshot;
  if (!snapshot.renderingScope) throw new Error('Server rendering scope is missing.');
  const bridge =
    typeof window === 'undefined' ? new ServerBridge(snapshot.bootUrl) : new BrowserBridge(snapshot.bootUrl);
  const ready = startRoutingApplication(createApplication, { snapshot: snapshot.states }, bridge, snapshot).then(
    (runtime) => ({ runtime, snapshot, View: runtime.app.createView(), leases: 0 }),
  );
  const dispose = () => {
    if (preparations.get(serialized) === ready) preparations.delete(serialized);
    return ready.then(
      (session) => session.runtime.dispose(),
      () => {},
    );
  };
  try {
    registerServerDisposal(snapshot.renderingScope, dispose);
  } catch (error) {
    void dispose().catch(console.error);
    throw error;
  }
  preparations.set(serialized, ready);
  return ready;
}

export function RoutingHost({ snapshot: serialized }: { readonly snapshot: string }) {
  const session = React.use(prepare(serialized));
  const snapshot = session.snapshot;
  const ready = React.useCallback(() => prepare(serialized).then((value) => value.runtime.app), [serialized]);
  React.useEffect(() => {
    session.leases++;
    // Next installs its history integration during the same hydration effect flush.
    queueMicrotask(() => {
      if (session.leases && session.runtime.bridge instanceof BrowserBridge) session.runtime.bridge.mount();
    });
    return () => {
      session.leases--;
      queueMicrotask(() => {
        if (session.leases) return;
        preparations.delete(serialized);
        void session.runtime.dispose().catch(console.error);
      });
    };
  }, [session, serialized]);
  const View = session.View;
  return (
    <ApplicationContext.Provider value={session.runtime.app}>
      <ApplicationSnapshotContext.Provider value={snapshot.states}>
        <ApplicationPreparationContext.Provider value={ready}>
          <View />
        </ApplicationPreparationContext.Provider>
      </ApplicationSnapshotContext.Provider>
    </ApplicationContext.Provider>
  );
}
