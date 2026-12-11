import { installTestRuntimeContext } from '../../../../core/runtime/context/runtime-context/__test__/runtime-context.fixture.ts';
import { render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createRuntimeException } from '../../../../core/runtime/exception/runtime-exception';
import { createRuntimeFailure } from '../../../../core/runtime/failure/runtime-failure';

import type { RouteActivationRuntime } from '../../../../core/router/runtime/route-runtime';
import { ApplicationScope } from '../../../../core/runtime/scope/kind/application-scope';
import type { ModuleMetadata } from '../../../module/declaration/module';
import { RouteHost } from './route-host.tsx';

describe('RouteHost', () => {
  it('renders only the child screen Module for a Route.routes stack', () => {
    const scope = new ApplicationScope();
    installTestRuntimeContext(scope);
    const getModuleRuntimeOrNull = vi.fn(() => null);
    const snapshot = { exception: null, phase: 'active' as const };
    const runtime = {
      failRender: vi.fn(async () => undefined),
      getModuleRuntimeOrNull,
      getRouteScope: () => scope,
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
    } as unknown as RouteActivationRuntime<ModuleMetadata>;

    render(
      <RouteHost kind="module" components={{}} layouts={[]} runtime={runtime}>
        <div>child screen</div>
      </RouteHost>,
    );

    expect(screen.getByText('child screen')).toBeInTheDocument();
    expect(getModuleRuntimeOrNull).not.toHaveBeenCalled();
  });

  it('attributes a Route presentation error to RouteActivationRuntime', async () => {
    const error = new Error('route view failed');
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failRender = vi.fn(async () => undefined);
    const scope = new ApplicationScope();
    installTestRuntimeContext(scope);
    const snapshot = { exception: null, phase: 'active' as const };
    const runtime = {
      failRender,
      createRenderException: (cause: unknown) =>
        createRuntimeException(
          createRuntimeFailure(cause, {
            operation: 'render',
            owner: { kind: 'route', id: 'test-route' },
            participant: { kind: 'runtime' },
          }),
          { disposition: 'route.activation-failed', owner: { kind: 'route', id: 'test-route' }, phase: 'failed' },
        ),
      getModuleRuntimeOrNull: () => null,
      getRouteScope: () => scope,
      getSnapshot: () => snapshot,
      subscribe: () => () => undefined,
    } as unknown as RouteActivationRuntime<ModuleMetadata>;
    const BrokenChild: React.FC = () => {
      throw error;
    };

    render(
      <RouteHost kind="module" components={{ exception: <div>route exception</div> }} layouts={[]} runtime={runtime}>
        <BrokenChild />
      </RouteHost>,
    );

    expect(screen.getByText('route exception')).toBeInTheDocument();
    await waitFor(() => expect(failRender).toHaveBeenCalledWith(error));
    consoleError.mockRestore();
  });
});
