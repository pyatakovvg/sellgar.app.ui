import type { DependencyConstructor } from '../../../di/binding/binding-builder';
import type { RuntimeContextInterface } from '../../../runtime/context/runtime-context';

export type ApplicationFeatureCleanup = () => void | Promise<void>;
export type ApplicationFeatureResult = void | ApplicationFeatureCleanup;

export interface ApplicationFeatureInterface {
  initialize?(context: RuntimeContextInterface): ApplicationFeatureResult | Promise<ApplicationFeatureResult>;

  dispose?(): void | Promise<void>;
}

export type ApplicationFeatureToken = DependencyConstructor<ApplicationFeatureInterface>;
