import { ContainerModule } from 'inversify';

import { ApplicationRequestInterface, getApplicationRequest } from '../../runtime/application-request';

import type React from 'react';

import type { ApplicationLifecycleListener } from '../../../../core/application/lifecycle/application-lifecycle';
import { Application as CoreApplication } from '../../../../core/application/lifecycle/application';
import type { ApplicationNavigationListener } from '../../../../core/application/lifecycle/application';
import type { NavigationState } from '../../../../core/router/runtime/navigation-state';
import { hasRouterBridgeHrefCapability } from '../../../../core/router/bridge/router-bridge';
import type { RouterBridgeInterface } from '../../../../core/router/bridge/router-bridge';
import { ReactModuleExportResolver } from '../../../module/resolution/module-export-resolver';
import type { ModuleMetadata } from '../../../module/declaration/module';
import { ApplicationConfig } from '../../config/application-config';
import type { ApplicationConfiguratorInterface } from '../../config/application-configurator';
import { createApplicationView, type ApplicationViewSource } from '../../rendering/application-host';
import type { DependencyToken } from '../../../../core/di/token/dependency-token';
import type { ApplicationSnapshot } from '../../state/application-state';

export interface ApplicationOptions {
  readonly routerBridge: RouterBridgeInterface;
}

export abstract class Application extends CoreApplication<ModuleMetadata, ApplicationConfiguratorInterface> {
  private readonly reactConfig: ApplicationConfig;
  private readonly reactRouterBridge: RouterBridgeInterface;

  constructor(options: ApplicationOptions) {
    const config = new ApplicationConfig();

    super(options.routerBridge, config, new ReactModuleExportResolver());
    const request = getApplicationRequest(options.routerBridge);

    this.getApplicationScope().installDependencyModule(new ContainerModule(({ bind }) => {
      bind(ApplicationRequestInterface).toConstantValue(request);
    }));
    this.reactConfig = config;
    this.reactRouterBridge = options.routerBridge;
  }

  getDependency<T>(token: DependencyToken<T>): T {
    return this.getApplicationScope().get(token);
  }

  get routingRuntime() {
    return this.getRouterRuntime();
  }

  get routingSnapshot() {
    return this.getNavigationSnapshot();
  }

  subscribeRouting = (listener: () => void) => this.subscribeNavigation(listener);

  captureSnapshot(): ApplicationSnapshot {
    return Object.fromEntries(
      this.reactConfig.statesValue.map((token) => [token.key, this.getDependency(token).serialize()]),
    );
  }

  hydrateSnapshot(snapshot: ApplicationSnapshot): void {
    for (const token of this.reactConfig.statesValue) {
      if (!Object.hasOwn(snapshot, token.key)) throw new Error(`Missing application state: ${token.key}`);
      this.getDependency(token).hydrate(token.deserialize(snapshot[token.key]));
    }
  }

  createView(): React.FC {
    if (this.lifecycle.phase === 'created' || this.lifecycle.phase === 'composing') {
      throw new Error('Приложение нужно скомпоновать перед createView.');
    }

    const source: ApplicationViewSource = Object.freeze({
      components: this.reactConfig.componentsValue,
      createHref: (navigation: NavigationState) => this.createHref(navigation),
      createRenderException: (error: unknown) => this.createRenderException(error),
      failRender: (error: unknown) => this.failRender(error),
      featuresRuntime: this.getFeaturesRuntime(),
      features: this.reactConfig.featuresValue,
      getLifecycle: () => this.lifecycle,
      getNavigation: () => this.getNavigationSnapshot(),
      metadataOptions: this.reactConfig.metadataValue,
      layouts: this.reactConfig.layoutsValue,
      routing: this.reactConfig.routingValue,
      routerRuntime: this.getRouterRuntime(),
      scope: this.getApplicationScope(),
      subscribeLifecycle: (listener: ApplicationLifecycleListener) => this.subscribe(listener),
      subscribeNavigation: (listener: ApplicationNavigationListener) => this.subscribeNavigation(listener),
    });

    return createApplicationView(source);
  }

  private createHref(navigation: NavigationState): string {
    if (!hasRouterBridgeHrefCapability(this.reactRouterBridge)) {
      throw new Error('Текущий RouterBridge не поддерживает shareable href.');
    }

    return this.reactRouterBridge.createHref(navigation);
  }
}
