export { Application } from '../../application/lifecycle/application';
export type {
  ApplicationConfiguratorInterface,
  ApplicationComponents,
} from '../../application/config/application-configurator';
export { Module } from '../../module/declaration/module';
export type { ModuleMetadata, ModuleConstructor } from '../../module/declaration/module';
export { Layout } from '../../layout/declaration/layout';
export type { LayoutMetadata, LayoutConstructor, LayoutViewProps } from '../../layout/declaration/layout';
export { Router } from '../../router/declaration/router';
export { Route } from '../../router/declaration/route';
export { Widget, WidgetDefinition } from '../../widget/declaration/widget';
export { NotificationFeature } from '../../features/notification/notification-feature';
export { NotificationPresentation } from '../../features/notification/declaration/notification-presentation';
export { UserRequestFeature } from '../../features/user-request/user-request-feature';
export { UserRequestPresentation } from '../../features/user-request/declaration/user-request-presentation';
export { Feature } from '../../../shared/application/feature/application-feature';
export { ApplicationStateInterface } from '../../application/state/application-state';
export type { ApplicationSnapshot, ApplicationStateToken } from '../../application/state/application-state';
export type { ApplicationFactory, ApplicationFactoryContext } from '../../application/runtime/routing-application';
export { createApplicationPage } from '../../application/rendering/application-page';
export { NEXT_REQUEST_URL_HEADER } from '../../router/contract/request-url';
export * from '../client';

export { ApplicationRequestInterface } from '../../application/runtime/application-request';
