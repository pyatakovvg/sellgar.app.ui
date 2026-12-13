'use client';

import React from 'react';

import { ModuleMetadataHost } from '../module-metadata-host';

import { useApplication } from '../../../application/hook/use-application';
import { ControllerRuntimeProvider } from '../../../../react/controller/runtime/controller-runtime-context';
import { RuntimeScopeProvider } from '../../../../react/runtime/scope/runtime-scope-context';
import type { LayoutViewProps } from '../../../../react/layout/declaration/layout';
import { renderLayouts } from '../../../../react/layout/rendering/layout-renderer';
import { renderView } from '../../../../react/view/renderable-view';
import type { ModuleExports } from '../../../../core/module/resolution/module-export-resolver';
import type { ModuleSnapshot } from '../../contract/module-snapshot';
import { ClientModule } from '../../runtime/client-module';
import { ModuleContext } from '../../runtime/module-context';
import { NavigationContext } from '../../../router/runtime/navigation-context';
import { ModuleNavigationContent } from '../module-navigation-content';

import { renderPolicyRejection } from '../../../policy/rendering/policy-rejection';

interface IProps {
  readonly children?: React.ReactNode;
  readonly moduleExports: ModuleExports;
  readonly snapshot: ModuleSnapshot;
}

export function ModuleHost(props: IProps) {
  const [module] = React.useState(() => new ClientModule(props.moduleExports, props.snapshot));
  const app = useApplication();
  const navigation = React.useContext(NavigationContext);
  const parent = React.useContext(ModuleContext);
  const parentReady = React.useSyncExternalStore(
    parent?.subscribe ?? EMPTY_SUBSCRIBE,
    () => parent?.isReady ?? true,
    () => parent === null,
  );
  const ready = React.useSyncExternalStore(
    module.subscribe,
    () => module.isReady,
    () => false,
  );
  const error = React.useSyncExternalStore(
    module.subscribe,
    () => module.failure,
    () => null,
  );
  const page = React.useRef<ReturnType<NonNullable<typeof navigation>['enterPage']> | null>(null);

  React.useEffect(() => {
    if (!navigation || module.definition.presentation.kind !== 'module') return;
    const retained = navigation.enterPage(props.snapshot.id);
    page.current = retained;
    return () => {
      if (page.current === retained) page.current = null;
      retained.release();
    };
  }, [module, navigation, props.snapshot.id]);

  React.useEffect(() => {
    if (!app || !parentReady) return;
    const lease = module.acquire(app, parent?.session ?? undefined);
    void lease.ready.catch((error_) => page.current?.fail(error_)); // Next still renders the error boundary.
    return lease.release;
  }, [app, module, parent, parentReady]);

  React.useEffect(() => {
    if (ready) page.current?.ready();
  }, [ready, module, navigation]);

  if (error !== null) renderPolicyRejection(error);
  const presentation = module.definition.presentation;
  let content: React.ReactNode;
  if (presentation.kind === 'layout') {
    content = React.isValidElement<LayoutViewProps>(presentation.metadata.view)
      ? React.cloneElement(presentation.metadata.view, { children: props.children, kind: 'layout' })
      : renderView(presentation.metadata.view, { children: props.children, kind: 'layout' });
  } else {
    content = (
      <ModuleNavigationContent>
        {renderLayouts(presentation.metadata.layouts ?? [], renderView(presentation.metadata.view, {}), 'module')}
      </ModuleNavigationContent>
    );
  }

  return (
    <ModuleContext.Provider value={module}>
      {presentation.kind === 'module' && props.snapshot.managedMetadata !== false ? (
        <ModuleMetadataHost
          module={module}
          applicationMetadata={props.snapshot.applicationMetadata}
          resolvedMetadata={props.snapshot.resolvedMetadata}
        />
      ) : null}
      <ControllerRuntimeProvider value={module}>
        <RuntimeScopeProvider scope={ready ? module.scope : null}>{content}</RuntimeScopeProvider>
      </ControllerRuntimeProvider>
    </ModuleContext.Provider>
  );
}

const EMPTY_SUBSCRIBE = () => () => {};
