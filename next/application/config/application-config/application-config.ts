import { ApplicationConfig as CoreApplicationConfig } from '../../../../core/application/config/application-config';
import type { LayoutConstructor } from '../../../layout/declaration/layout';
import type {
  ApplicationComponents,
  ApplicationRouting,
  ResolvedApplicationRouting,
} from '../application-configurator';
import { ApplicationConfiguratorInterface } from '../application-configurator';
import type { ApplicationStateToken } from '../../state/application-state';

export class ApplicationConfig extends CoreApplicationConfig implements ApplicationConfiguratorInterface {
  private stateTokens: readonly ApplicationStateToken<any>[] = [];

  get statesValue() {
    return this.stateTokens;
  }

  states(states: readonly ApplicationStateToken<any>[]): void {
    if (new Set(states.map((state) => state.key)).size !== states.length)
      throw new Error('Application state keys must be unique.');
    this.stateTokens = Object.freeze([...states]);
  }
  private applicationComponents: ApplicationComponents = {};
  private applicationLayouts: readonly LayoutConstructor[] = [];
  private applicationRouting: ApplicationRouting | null = null;

  get componentsValue(): ApplicationComponents {
    return this.applicationComponents;
  }

  get layoutsValue(): readonly LayoutConstructor[] {
    return this.applicationLayouts;
  }

  get routingValue(): ResolvedApplicationRouting | null {
    if (this.applicationRouting === null) {
      return null;
    }

    return Object.freeze({
      exception: this.applicationRouting.exception ?? this.applicationComponents.exception,
      fallback: this.applicationRouting.fallback ?? this.applicationComponents.fallback,
      forbidden: this.applicationRouting.forbidden ?? this.applicationComponents.forbidden,
      notFound: this.applicationRouting.notFound ?? this.applicationComponents.notFound,
      shell: this.applicationRouting.shell,
    });
  }

  components(components: ApplicationComponents): void {
    this.applicationComponents = Object.freeze({ ...components });
  }

  layouts(layouts: readonly LayoutConstructor[]): void {
    this.applicationLayouts = Object.freeze([...layouts]);
  }

  routing(routing: ApplicationRouting): void {
    this.applicationRouting = Object.freeze({ ...routing });
  }
}
