import type { NextNavigateOptions } from '../../service/navigate-service';

export interface NavigationDriver {
  currentUrl(): string;
  navigate(id: symbol, href: string, options: NextNavigateOptions): void;
}
