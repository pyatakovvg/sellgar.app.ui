import { notFound, redirect } from 'next/navigation';
import { NextPolicyRejection } from '../../runtime/policy-rejection';

/** Called in the Next render path, outside the core policy runner and its error handlers. */
export function renderPolicyRejection(error: unknown): never {
  if (error instanceof NextPolicyRejection) {
    if (error.redirectTo !== undefined) redirect(error.redirectTo);
    if (error.decision.type === 'not-found') notFound();
  }
  throw error;
}
