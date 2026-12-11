import type { RuntimeContextInterface } from '../../context/runtime-context';

export type ProviderCleanup = () => void | Promise<void>;
export type ProviderResult = void | ProviderCleanup;

export interface ProviderRuntimeContextInterface<
  TProps extends object = Record<string, never>,
> extends RuntimeContextInterface {
  readonly params: Readonly<Record<string, unknown>>;
  readonly props: Readonly<TProps>;
}

export abstract class ProviderInterface<TProps extends object = never> {
  initialize?(context: RuntimeContextInterface): ProviderResult | Promise<ProviderResult>;

  prepare?(context: ProviderRuntimeContextInterface<TProps>): ProviderResult | Promise<ProviderResult>;

  activate?(context: RuntimeContextInterface): ProviderResult | Promise<ProviderResult>;

  revalidate?(context: ProviderRuntimeContextInterface<TProps>): void | Promise<void>;

  abstract dispose(): void | Promise<void>;
}
