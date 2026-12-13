import { ModuleRuntime } from '../../../../core/module/runtime/module-runtime';
import type { ModuleRuntimeRevalidateOptions } from '../../../../core/module/runtime/module-runtime';
import type { DependencyToken } from '../../../../core/di/token/dependency-token';
import type { RuntimeScope } from '../../../../core/runtime/scope/base/runtime-scope';
import { PolicyRunner } from '../../../../core/policy/runtime/policy-runner';
import type { ModuleLoader } from '../../contract/module-snapshot';
import type { RuntimeEntryKind, RuntimeEntryPresentation } from '../../../runtime/contract/runtime-entry';
import { EntryExportResolver } from '../../../runtime/resolution/entry-export-resolver';
import {
  getPolicyBoundary,
  type NextPolicyBoundary,
  type NextPolicyContext,
} from '../../../policy/declaration/policy-boundary';
import { NextPolicyRejection } from '../../../policy/runtime/policy-rejection';

/** Adds Next boundaries around the existing core lifecycle; no parallel module state. */
export class PolicyModuleRuntime extends ModuleRuntime<RuntimeEntryPresentation> {
  constructor(
    scope: RuntimeScope,
    load: ModuleLoader,
    id: string,
    kind: RuntimeEntryKind = 'module',
    private readonly parent?: PolicyModuleRuntime,
    private readonly onRejection?: (error: NextPolicyRejection) => void,
  ) {
    super(scope, load, new EntryExportResolver(kind), { kind: 'route', id });
  }

  override async load(...args: Parameters<ModuleRuntime<RuntimeEntryPresentation>['load']>) {
    await this.checkAccess('canActivate', args[0]);
    return super.load(...args);
  }

  override async action<TPayload>(token: DependencyToken<unknown>, payload: TPayload, context: NextPolicyContext) {
    await this.checkAccess('canAction', context);
    return super.action(token, payload, context);
  }

  override async revalidate(options: ModuleRuntimeRevalidateOptions = {}): Promise<void> {
    const module = this.getActiveModule();
    const signal = options.signal ?? module.scope.getRequestSignal();
    if (signal.aborted) return;
    await this.checkAccess(
      'canActivate',
      module.scope.createContext(signal, {
        params: options.params ?? module.loaderParams,
        props: options.props ?? module.loaderProps,
      }),
    );
    return super.revalidate(options);
  }

  private async checkAccess(phase: 'canActivate' | 'canAction', context: NextPolicyContext): Promise<void> {
    try {
      await this.checkPhase('canMatch', context);
      await this.checkPhase(phase, context);
    } catch (error) {
      if (
        !context.signal.aborted &&
        error instanceof NextPolicyRejection &&
        (phase === 'canActivate' || error.redirectTo !== undefined)
      )
        this.onRejection?.(error);
      throw error;
    }
  }

  private async checkPhase(
    phase: keyof Pick<NextPolicyBoundary, 'canMatch' | 'canActivate' | 'canAction'>,
    context: NextPolicyContext,
  ): Promise<void> {
    context.signal.throwIfAborted();
    if (this.parent) {
      const parent = this.parent.getActiveModule();
      await this.parent.checkPhase(
        phase,
        parent.scope.createContext(context.signal, {
          params: parent.loaderParams,
          props: parent.loaderProps,
        }),
      );
    }
    context.signal.throwIfAborted();
    const module = await this.activate(context.signal);
    const boundary = getPolicyBoundary(module.definition.token);
    const policies = boundary[phase];
    if (!policies?.length) return;
    const decision = await new PolicyRunner(module.scope, module.owner).execute(
      policies,
      module.scope.createContext(context.signal, { params: context.params, props: context.props }),
    );
    context.signal.throwIfAborted();
    switch (decision.type) {
      case 'continue':
        return;
      case 'forbidden':
        throw new NextPolicyRejection(decision, boundary.onForbidden?.redirectTo);
      case 'not-found':
        throw new NextPolicyRejection(decision);
      case 'error':
        throw decision.error;
      default:
        throw new Error('Policy Next не поддерживает token-based redirects core. Используйте onForbidden.redirectTo.');
    }
  }
}
