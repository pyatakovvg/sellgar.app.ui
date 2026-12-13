import { Module as ReactModule } from '../../../../react/module/declaration/module';
import type { ModuleMetadata as ReactModuleMetadata } from '../../../../react/module/declaration/module';
import { definePolicyBoundary, type NextPolicyBoundary } from '../../../policy/declaration/policy-boundary';

export interface ModuleMetadata extends ReactModuleMetadata, NextPolicyBoundary {}

export const Module =
  (metadata: ModuleMetadata): ClassDecorator =>
  (target) => {
    ReactModule(metadata)(target);
    definePolicyBoundary(target, metadata);
  };
