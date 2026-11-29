export interface NextNavigateOptions {
  readonly replace?: boolean;
  readonly scroll?: boolean;
  readonly transitionTypes?: string[];
}

/** Application-owned navigation to a prepared Next framework page. */
export abstract class NextNavigateServiceInterface {
  abstract to(href: string, options?: NextNavigateOptions): Promise<void>;
}
