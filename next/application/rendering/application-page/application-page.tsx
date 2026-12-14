import 'server-only';

import React, { cache } from 'react';
import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { createApplication } from 'sellgar-next-routed-application';
import { after } from 'next/server';
import { randomUUID } from 'node:crypto';
import { openRenderingScope, closeRenderingScope } from '../../runtime/ssr-lifecycle';
import { redirect, notFound } from 'next/navigation';
import { composeMetadata } from '../../../../core/metadata/composition/metadata-composition';
import { MetadataServiceInterface } from '../../../../core/metadata/service/metadata-service';
import { RouterMetadata } from '../../../../core/metadata/runtime/router-metadata';
import { NEXT_REQUEST_URL_HEADER } from '../../../router/contract/request-url';
import { ServerBridge } from '../../../router/bridge/route-bridge';
import { startRoutingApplication } from '../../runtime/routing-application';
import { captureRoutingSnapshot } from '../../../router/runtime/routing-snapshot';
import { RoutingHost } from '../routing-host';

const prepare = cache(async () => {
  const requestHeaders = Object.fromEntries((await headers()).entries());
  const requestUrl = requestHeaders[NEXT_REQUEST_URL_HEADER];
  if (!requestUrl)
    throw new Error('createApplicationPage requires the trusted request URL header from the host proxy.');
  const request = new URL(requestUrl, 'http://next.local');
  const resume = request.searchParams.get('__return');
  request.searchParams.delete('__return');
  let bootUrl = request.pathname + request.search;
  if (resume?.startsWith('/')) {
    const parsed = new URL(resume, request);
    if (parsed.origin === request.origin && parsed.pathname !== request.pathname)
      bootUrl = parsed.pathname + parsed.search;
  }
  const bridge = new ServerBridge(bootUrl);
  const session = await startRoutingApplication(
    createApplication,
    { request: { headers: requestHeaders, url: bootUrl } },
    bridge,
  );
  after(session.dispose);
  const { app } = session;
  const snapshot = captureRoutingSnapshot(app, bootUrl);
  if (bridge.url !== request.pathname + request.search) {
    const target = new URL(bridge.url, request);
    // Transport only. A new core instance repeats the policy check using the trusted session.
    if (app.routingSnapshot.navigation?.root && bridge.url !== bootUrl) target.searchParams.set('__return', bootUrl);
    redirect(target.pathname + target.search);
  }
  if (app.routingSnapshot.decision !== null || snapshot.modules.length === 0) notFound();
  const metadata = composeMetadata(
    new RouterMetadata(app.routingRuntime, app.getDependency(MetadataServiceInterface)).getSnapshot(),
    app.metadataOptions,
  );
  const renderingScope = randomUUID();
  openRenderingScope(renderingScope);
  after(() => closeRenderingScope(renderingScope));
  return { snapshot: { ...snapshot, renderingScope }, metadata };
});

/** Create the SSR application page and its HTML metadata integration. */
export function createApplicationPage() {
  async function Page() {
    const { snapshot } = await prepare();
    return <RoutingHost snapshot={snapshot} />;
  }

  async function generateMetadata(): Promise<Metadata> {
    return (await prepare()).metadata;
  }

  return { Page, generateMetadata };
}
