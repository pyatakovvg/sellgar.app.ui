import { Layout as ReactLayout } from '../../../../react/layout/declaration/layout';
import type { LayoutMetadata as ReactLayoutMetadata } from '../../../../react/layout/declaration/layout';
import { definePolicyBoundary, type NextPolicyBoundary } from '../../../policy/declaration/policy-boundary';

export interface LayoutMetadata extends ReactLayoutMetadata, NextPolicyBoundary {}

export const Layout =
  (metadata: LayoutMetadata): ClassDecorator =>
  (target) => {
    ReactLayout(metadata)(target);
    definePolicyBoundary(target, metadata);
  };
