import type { PolicyDeclaration } from '../../../../core/policy/declaration/policy-declaration';
import type { ControllerArgs, WithParams, WithProps } from '../../../../core/controller/contract/controller';

export type NextPolicyContext = ControllerArgs<WithParams<Record<string, unknown>, WithProps<object>>>;

export interface NextPolicyBoundary {
  readonly canMatch?: readonly PolicyDeclaration<NextPolicyContext>[];
  readonly canActivate?: readonly PolicyDeclaration<NextPolicyContext>[];
  readonly canAction?: readonly PolicyDeclaration<NextPolicyContext>[];
  /** Next owns URL navigation; core RouteToken redirects belong to the core router. */
  readonly onForbidden?: { readonly redirectTo: string };
}

const POLICY_BOUNDARY = Symbol('@sellgar/app:next:policy-boundary');

export function definePolicyBoundary(target: Function, boundary: NextPolicyBoundary): void {
  const { canMatch, canActivate, canAction, onForbidden } = boundary;
  Reflect.defineMetadata(POLICY_BOUNDARY, { canMatch, canActivate, canAction, onForbidden }, target);
}

export function getPolicyBoundary(target: Function): NextPolicyBoundary {
  return (Reflect.getMetadata(POLICY_BOUNDARY, target) as NextPolicyBoundary | undefined) ?? {};
}
