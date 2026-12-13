/// <reference path="./application/config/application-entry/application-entry.d.ts" />

export {
  Application,
  type ApplicationFactory,
  type ApplicationFactoryContext,
} from './application/lifecycle/application';
export type { ApplicationConfiguratorInterface, ApplicationComponents } from './application/config/application-config';
export { useApplication } from './application/hook/use-application';
export { Link } from './router/link';
export { NextNavigateServiceInterface, type NextNavigateOptions } from './router/service/navigate-service';
export { getApplication } from './application/runtime/server-application';
export { useDependency } from './application/hook/use-dependency';
export { withApp, type NextAppOptions } from './plugin/config/next-plugin/index.mjs';
export { Module } from './module/declaration/module';
export type { ModuleConstructor, ModuleMetadata } from './module/declaration/module';
export { withModule } from './module/rendering/module-page';
export { useController, useLoaderData, useSubmit, useRevalidate } from './controller/hook/controller-hooks';
export { useModuleReady } from './module/hook/use-module-ready';
export { Layout } from './layout/declaration/layout';
export type { LayoutConstructor, LayoutMetadata, LayoutViewProps } from './layout/declaration/layout';
export { withLayout, type LayoutSegmentProps } from './layout/rendering/segment-layout';
export { useModuleReady as useLayoutReady } from './module/hook/use-module-ready';

export { Metadata, type MetadataValues } from '../core/metadata/declaration/metadata';
export {
  MetadataServiceInterface,
  type MetadataGetters,
  type MetadataSetters,
  type MetadataResets,
} from '../core/metadata/service/metadata-service';
export {
  composeMetadata,
  formatMetadataTitle,
  type MetadataComposition,
  type MetadataCompositionOptions,
} from '../core/metadata/composition/metadata-composition';

export { Widget, WidgetDefinition } from '../react/widget/declaration/widget';
export type { WidgetConstructor, WidgetMetadata, WidgetProps } from '../react/widget/declaration/widget';

export { ApplicationStateInterface } from './application/state/application-state';
export type { ApplicationSnapshot, ApplicationStateToken } from './application/state/application-state';
export { useApplicationState, useReadyApplication } from './application/state/application-state-context';

export {
  NotificationFeature,
  type NotificationFeatureOptions,
} from '../react/features/notification/notification-feature';
export { NotificationPresentation } from '../react/features/notification/declaration/notification-presentation';
export type { NotificationViewProps } from '../react/features/notification/presentation/notification-view-props';

export {
  UserRequestFeature,
  type UserRequestFeatureOptions,
} from '../react/features/user-request/user-request-feature';
export { UserRequestPresentation } from '../react/features/user-request/declaration/user-request-presentation';
export type {
  UserRequestAlertViewProps,
  UserRequestConfirmViewProps,
  UserRequestPromptViewProps,
} from '../react/features/user-request/presentation/user-request-view-props';

export type { NextPolicyBoundary, NextPolicyContext } from './policy/declaration/policy-boundary';

export { Guarded, type GuardedProps } from './guard/rendering/guarded';

export { Feature, type ApplicationFeatureOptions } from '../shared/application/feature/application-feature';
