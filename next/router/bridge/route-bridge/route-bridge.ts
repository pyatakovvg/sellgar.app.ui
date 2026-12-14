import type {
  RouterBridgeCommitContextInterface,
  RouterBridgeInitializeContextInterface,
  RouterBridgeInterface,
  RouterBridgeLocationInterface,
} from '../../../../core/router/bridge/router-bridge';
import type { NavigationState } from '../../../../core/router/runtime/navigation-state';
import { createWebRouterBridge } from '../web-router-bridge';

export function locationFromUrl(value: string): RouterBridgeLocationInterface {
  const url = new URL(value, 'http://next.local');
  const query = readQuery(url.searchParams);
  const nestedUrl = url.hash ? new URL(url.hash.slice(1), 'http://next.local/') : null;

  return {
    address: readAddress(url.pathname),
    nested: nestedUrl ? { address: readAddress(nestedUrl.pathname), query: readQuery(nestedUrl.searchParams) } : null,
    query,
    state: undefined,
  };
}

const readAddress = (pathname: string): readonly string[] =>
  pathname.split('/').filter(Boolean).map(decodeURIComponent);
const readQuery = (params: URLSearchParams): Readonly<Record<string, string | readonly string[]>> =>
  Object.fromEntries(
    [...new Set(params.keys())].map((key) => {
      const values = params.getAll(key);
      return [key, values.length === 1 ? values[0] : values];
    }),
  );

export class ServerBridge implements RouterBridgeInterface {
  readonly runtimeRetention = 'release' as const;
  private readonly codec = createWebRouterBridge();
  url: string;

  constructor(readonly initialUrl: string) {
    this.url = initialUrl;
  }

  async initialize(context: RouterBridgeInitializeContextInterface): Promise<void> {
    await context.restore(locationFromUrl(this.initialUrl), { blockersConfirmed: false });
  }

  createHref(navigation: NavigationState): string {
    return this.codec.createHref(navigation);
  }

  commit(navigation: NavigationState): void {
    this.url = navigation.boundary === null ? this.createHref(navigation) : this.initialUrl;
  }

  back(): never {
    throw new Error('Server history traversal is unavailable during server rendering.');
  }

  dispose(): void {}
}

/** Replay the SSR entry in core and apply its navigation through browser history. */
export class BrowserBridge implements RouterBridgeInterface {
  createHref(navigation: NavigationState): string {
    return this.web.createHref(navigation);
  }

  readonly runtimeRetention = 'release' as const;
  private readonly web = createWebRouterBridge();
  private mounted = false;
  private initialCommit:
    | { readonly navigation: NavigationState; readonly context: RouterBridgeCommitContextInterface }
    | undefined;

  constructor(private readonly initialUrl: string) {}

  async initialize(context: RouterBridgeInitializeContextInterface) {
    let firstRestore = true;

    await this.web.initialize({
      ...context,
      restore: (location, options) => {
        const initial = firstRestore;
        firstRestore = false;
        return context.restore(
          initial ? { ...locationFromUrl(this.initialUrl), nested: location.nested } : location,
          options,
        );
      },
    });
  }

  commit(navigation: NavigationState, context: RouterBridgeCommitContextInterface) {
    if (!this.mounted) {
      this.initialCommit = { navigation, context };
      return;
    }

    return this.web.commit(navigation, context);
  }

  mount(): void {
    if (this.mounted) return;
    this.mounted = true;
    const initial = this.initialCommit;
    this.initialCommit = undefined;
    if (initial) this.web.commit(initial.navigation, initial.context);
  }

  back() {
    return this.web.back();
  }

  dispose() {
    this.initialCommit = undefined;
    return this.web.dispose();
  }
}
