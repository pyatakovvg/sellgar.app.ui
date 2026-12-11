import { installTestRuntimeContext } from '../../../../core/runtime/context/runtime-context/__test__/runtime-context.fixture.ts';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { ApplicationFeaturesRuntime } from '../../../../core/application/feature/application-features-runtime';
import { describe, expect, it, vi } from 'vitest';

import type { RouterRuntime } from '../../../../core/router/runtime/router-runtime';
import type { RouteActivationRuntime } from '../../../../core/router/runtime/route-runtime';
import type { ApplicationFeatureInterface } from '../../../../core/application/feature/application-feature';
import { ApplicationScope } from '../../../../core/runtime/scope/kind/application-scope';
import { Feature } from '../../../../shared/application/feature/application-feature';
import { createRuntimeFailure } from '../../../../core/runtime/failure/runtime-failure';
import { createRuntimeException } from '../../../../core/runtime/exception/runtime-exception';
import { Layout, type LayoutViewProps } from '../../../layout/declaration/layout';
import type { ModuleMetadata } from '../../../module/declaration/module';
import { PresentationLayer } from '../../../../shared/application/rendering/presentation-layer';
import { Route } from '../../../router/declaration/route';
import { Router } from '../../../router/declaration/router';
import { ApplicationHost, type ApplicationViewSource } from './application-host.tsx';

describe('ApplicationHost', () => {
  it('propagates layout and module owners through application, router and route composition during loading', () => {
    @Layout({
      view: ({ children, kind }: LayoutViewProps) => (
        <section data-testid="application-shell" data-kind={kind}>
          {children}
        </section>
      ),
    })
    class ApplicationLayout {}
    @Layout({
      view: ({ children, kind }: LayoutViewProps) => (
        <section data-testid="router-shell" data-kind={kind}>
          {children}
        </section>
      ),
    })
    class RouterLayout {}
    @Layout({
      view: ({ children, kind }: LayoutViewProps) => (
        <section data-testid="route-shell" data-kind={kind}>
          {children}
        </section>
      ),
    })
    class RouteLayout {}
    const route = new Route({ layouts: [RouteLayout], load: async () => ({}) });
    const scope = new ApplicationScope();
    installTestRuntimeContext(scope);
    const routeSnapshot = Object.freeze({ exception: null, phase: 'preparing' });
    const routeRuntime = {
      route,
      getRouteScope: () => scope,
      getSnapshot: () => routeSnapshot,
      subscribe: () => () => undefined,
    } as unknown as RouteActivationRuntime<ModuleMetadata>;
    const routerSnapshot = Object.freeze({ exception: null, phase: 'active' });
    const routerRuntime = {
      getActiveLocalRouteRuntimes: () => [],
      getActiveChildRouterRuntimeOrNull: () => null,
      router: new Router({ layouts: [RouterLayout], routes: [route] }),
      getBranchSnapshot: () => ({ routes: [routeRuntime], pendingLocalChange: null }),
      getSnapshot: () => routerSnapshot,
      subscribe: () => () => undefined,
    } as unknown as RouterRuntime<ModuleMetadata>;
    const lifecycle = { exception: null, phase: 'ready' as const };
    const navigation = { decision: null, navigation: undefined, pending: null };
    const source: ApplicationViewSource = {
      featuresRuntime: new ApplicationFeaturesRuntime(scope, [], []),
      components: { fallback: <div>loading screen</div> },
      createHref: () => '/',
      createRenderException: createApplicationRenderException,
      failRender: vi.fn(),
      features: [],
      getLifecycle: () => lifecycle,
      getNavigation: () => navigation,
      layouts: [ApplicationLayout],
      routerRuntime,
      routing: null,
      scope,
      subscribeLifecycle: () => () => undefined,
      subscribeNavigation: () => () => undefined,
    };

    render(<ApplicationHost source={source} />);
    expect(screen.getByTestId('application-shell')).toHaveAttribute('data-kind', 'layout');
    expect(screen.getByTestId('router-shell')).toHaveAttribute('data-kind', 'layout');
    expect(screen.getByTestId('route-shell')).toHaveAttribute('data-kind', 'module');
    expect(screen.getByText('loading screen')).toBeInTheDocument();
  });

  it('attributes an application layout error to Application', async () => {
    const error = new Error('application layout failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failRender = vi.fn(async () => undefined);
    const BrokenLayoutView: React.FC<LayoutViewProps> = () => {
      throw error;
    };

    @Layout({ view: BrokenLayoutView })
    class BrokenLayout {}

    const routerRuntime = {
      getActiveLocalRouteRuntimes: () => [],
      getActiveChildRouterRuntimeOrNull: () => null,
      getBranchSnapshot: () => ({
        child: null,
        childPending: false,
        pending: false,
        pendingLocalChange: null,
        routes: [],
      }),
      getSnapshot: () => ({ exception: null, phase: 'active' as const }),
      router: { routes: [] },
      subscribe: () => () => undefined,
    } as unknown as RouterRuntime<ModuleMetadata>;
    const lifecycle = { exception: null, phase: 'ready' as const };
    const navigation = { decision: null, navigation: undefined, pending: null };
    const scope = new ApplicationScope();
    installTestRuntimeContext(scope);
    const source: ApplicationViewSource = {
      featuresRuntime: new ApplicationFeaturesRuntime(scope, [], []),
      components: { failed: <div>application failed</div> },
      createHref: () => '/',
      createRenderException: (cause) => createApplicationRenderException(cause),
      failRender,
      features: [],
      getLifecycle: () => lifecycle,
      getNavigation: () => navigation,
      layouts: [BrokenLayout],
      routerRuntime,
      routing: null,
      scope,
      subscribeLifecycle: () => () => undefined,
      subscribeNavigation: () => () => undefined,
    };

    render(<ApplicationHost source={source} />);

    expect(screen.getByText('application failed')).toBeInTheDocument();
    await waitFor(() => expect(failRender).toHaveBeenCalledWith(error));
    consoleError.mockRestore();
  });

  it('attributes an application feature render error to Application', async () => {
    const error = new Error('application feature failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failRender = vi.fn(async () => undefined);
    const BrokenPresentation: React.FC = () => {
      throw error;
    };
    @Feature({ presentation: { layer: PresentationLayer.Application, view: <BrokenPresentation /> } })
    class FixtureFeature implements ApplicationFeatureInterface {}

    const routerRuntime = {
      getActiveLocalRouteRuntimes: () => [],
      getActiveChildRouterRuntimeOrNull: () => null,
      getBranchSnapshot: () => ({
        child: null,
        childPending: false,
        pending: false,
        pendingLocalChange: null,
        routes: [],
      }),
      getSnapshot: () => ({ exception: null, phase: 'active' as const }),
      router: { routes: [] },
      subscribe: () => () => undefined,
    } as unknown as RouterRuntime<ModuleMetadata>;
    const lifecycle = { exception: null, phase: 'ready' as const };
    const navigation = { decision: null, navigation: undefined, pending: null };
    const scope = new ApplicationScope();
    installTestRuntimeContext(scope);
    const source: ApplicationViewSource = {
      featuresRuntime: new ApplicationFeaturesRuntime(scope, [], []),
      components: { failed: <div>application failed</div> },
      createHref: () => '/',
      createRenderException: (cause) => createApplicationRenderException(cause),
      failRender,
      features: [FixtureFeature],
      getLifecycle: () => lifecycle,
      getNavigation: () => navigation,
      layouts: [],
      routerRuntime,
      routing: null,
      scope,
      subscribeLifecycle: () => () => undefined,
      subscribeNavigation: () => () => undefined,
    };

    render(<ApplicationHost source={source} />);

    expect(screen.getByText('application failed')).toBeInTheDocument();
    await waitFor(() => expect(failRender).toHaveBeenCalledWith(error));
    consoleError.mockRestore();
  });
});

const createApplicationRenderException = (cause: unknown) => {
  return createRuntimeException(
    createRuntimeFailure(cause, {
      operation: 'render',
      owner: { kind: 'application' },
      participant: { kind: 'runtime' },
    }),
    {
      disposition: 'application.failed',
      owner: { kind: 'application' },
      phase: 'failed',
    },
  );
};
