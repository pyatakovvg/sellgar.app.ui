import type React from 'react';

import { ApplicationConfiguratorInterface as CoreApplicationConfiguratorInterface } from '../../../../core/application/config/application-configurator';
import type { DependencyConstructor } from '../../../../core/di/binding/binding-builder';
import type { LayoutConstructor } from '../../../layout/declaration/layout';
import type { ShellInterface } from '../../../router/declaration/shell';
import type { ApplicationStateToken } from '../../state/application-state';

export interface ApplicationComponents {
  readonly exception?: React.ReactNode;
  readonly failed?: React.ReactNode;
  readonly fallback?: React.ReactNode;
  readonly forbidden?: React.ReactNode;
  readonly notFound?: React.ReactNode;
  readonly splash?: React.ReactNode;
}

export interface ApplicationRouting {
  readonly exception?: React.ReactNode;
  readonly fallback?: React.ReactNode;
  readonly forbidden?: React.ReactNode;
  readonly notFound?: React.ReactNode;
  readonly shell: DependencyConstructor<ShellInterface>;
}

export interface ResolvedApplicationRouting {
  readonly exception: React.ReactNode;
  readonly fallback: React.ReactNode;
  readonly forbidden: React.ReactNode;
  readonly notFound: React.ReactNode;
  readonly shell: DependencyConstructor<ShellInterface>;
}

export abstract class ApplicationConfiguratorInterface extends CoreApplicationConfiguratorInterface {
  abstract states(states: readonly ApplicationStateToken<any>[]): void;
  abstract components(components: ApplicationComponents): void;

  abstract layouts(layouts: readonly LayoutConstructor[]): void;

  abstract routing(routing: ApplicationRouting): void;
}
