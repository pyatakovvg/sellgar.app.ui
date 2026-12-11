import type { RuntimeContextInterface } from './runtime-context.interface.ts';

/** Application-owned capabilities, combined with the signal of each operation. */
export class RuntimeContextFactory {
  private readonly context: RuntimeContextInterface;

  constructor(context: RuntimeContextInterface) {
    this.context = Object.freeze({ ...context });
  }

  preserves(context: RuntimeContextInterface, original: RuntimeContextInterface): boolean {
    return (Object.keys(this.context) as (keyof RuntimeContextInterface)[]).every(
      (key) => context[key] === original[key],
    );
  }

  create(signal?: AbortSignal): RuntimeContextInterface;
  create<const TData extends object>(
    signal: AbortSignal,
    data: TData,
  ): Omit<TData, keyof RuntimeContextInterface> & RuntimeContextInterface;
  create(signal: AbortSignal = this.context.signal, data: object = {}): RuntimeContextInterface {
    return Object.freeze({ ...data, ...this.context, signal });
  }
}
