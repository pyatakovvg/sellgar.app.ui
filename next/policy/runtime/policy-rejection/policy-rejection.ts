import type { PolicyBoundaryDecision } from '../../../../core/policy/contract/policy-boundary-decision';

export class NextPolicyRejection extends Error {
  constructor(
    readonly decision: Extract<PolicyBoundaryDecision, { type: 'forbidden' | 'not-found' }>,
    readonly redirectTo?: string,
  ) {
    super('Доступ к элементу Next отклонён policy.');
    this.name = 'NextPolicyRejection';
    if (redirectTo !== undefined) {
      const url = new URL(redirectTo, 'https://next.local');
      if (!redirectTo.startsWith('/') || url.origin !== 'https://next.local') {
        throw new Error('Policy Next принимает redirectTo только внутри текущего приложения.');
      }
    }
  }
}
