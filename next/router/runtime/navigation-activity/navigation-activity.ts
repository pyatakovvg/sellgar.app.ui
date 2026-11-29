import { Injectable } from '../../../../core/di/injection/decorators';
import { createRuntimeInterruption } from '../../../../core/runtime/operation/runtime-interruption';

import { NextNavigateServiceInterface, type NextNavigateOptions } from '../../service/navigate-service';
import type { NavigationDriver } from './navigation-driver';

interface PreparedPage {
  readonly id: string;
  ready: boolean;
  leases: number;
}

interface NavigationOperation {
  readonly id: symbol;
  readonly sourcePage: string | undefined;
  readonly requiresPage: boolean;
  readonly history: boolean;
  readonly resolve: () => void;
  readonly reject: (error: unknown) => void;
  readonly promise: Promise<void>;
  page?: PreparedPage;
  transported: boolean;
}

/** One browser navigation owner for Link, controller commands and history. */
@Injectable()
export class NavigationActivity implements NextNavigateServiceInterface {
  private readonly listeners = new Set<() => void>();
  private readonly pages = new Map<string, PreparedPage>();
  private currentPage: string | undefined;
  private pageUrl: string | undefined;
  private operation: NavigationOperation | undefined;
  private driver: NavigationDriver | undefined;

  get connected(): boolean {
    return this.driver !== undefined;
  }

  getSnapshot = (): boolean => this.operation?.requiresPage ?? false;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  connect(driver: NavigationDriver): () => void {
    this.driver = driver;
    this.pageUrl ??= this.pageKey(new URL(driver.currentUrl()));

    return () => {
      if (this.driver !== driver) return;
      this.driver = undefined;
      // A StrictMode effect replay reconnects before the microtask runs.
      queueMicrotask(() => {
        if (!this.driver) this.cancel();
      });
    };
  }

  async to(href: string, options: NextNavigateOptions = {}): Promise<void> {
    const driver = this.driver;
    if (!driver) return Promise.reject(new Error('Навигация Next доступна после подключения browser host.'));

    const current = new URL(driver.currentUrl());
    const destination = new URL(href, current);
    if (!['http:', 'https:'].includes(destination.protocol) || destination.origin !== current.origin)
      return Promise.reject(new Error('Навигация Next принимает только URL текущего приложения.'));

    if (destination.href === current.href) {
      if (!this.operation) return;
      if (this.operation.page) return this.operation.promise;
    }

    const pending = this.begin(this.pageKey(destination) !== this.pageKey(current));
    try {
      driver.navigate(pending.id, destination.pathname + destination.search + destination.hash, options);
    } catch (error) {
      this.fail(pending.id, error);
    }
    return pending.promise;
  }

  /** Next already owns the Back/Forward request; only observe its preparation. */
  beginNavigation(url: string): void {
    const key = this.pageKey(new URL(url, 'http://next.local'));
    if (key === this.pageUrl) {
      this.cancel();
      return;
    }
    void this.begin(true, true).promise.catch(() => undefined);
  }

  locationChanged(url: string): void {
    if (!this.operation?.history || !this.driver) return;
    // A delayed URL effect must not settle a newer command or history entry.
    const current = new URL(this.driver.currentUrl());
    if (this.pageKey(new URL(url, current)) === this.pageKey(current)) this.transportSettled(this.operation.id);
  }

  transportSettled(id: symbol): void {
    const operation = this.operation;
    if (!operation || operation.id !== id) return;
    operation.transported = true;
    if (!operation.requiresPage || operation.page?.ready) this.complete(operation);
    else if (!operation.page) this.fail(id, new Error('Целевая страница Next не подготовила модуль.'));
  }

  enterPage(id: string) {
    let page = this.pages.get(id);
    if (!page) {
      page = { id, ready: false, leases: 0 };
      this.pages.set(id, page);
    }
    const retained = page;
    retained.leases++;
    if (this.operation && this.operation.sourcePage !== id) this.operation.page = retained;
    let released = false;
    return {
      ready: () => {
        if (released) return;
        retained.ready = true;
        if (!this.operation) {
          this.currentPage = id;
          if (this.driver) this.pageUrl = this.pageKey(new URL(this.driver.currentUrl()));
        } else if (this.operation.page === retained && this.operation.transported) this.complete(this.operation);
      },
      fail: (error: unknown) => {
        if (!released && this.operation?.page === retained) this.fail(this.operation.id, error);
      },
      release: () => {
        if (released) return;
        released = true;
        retained.leases--;
        queueMicrotask(() => {
          if (retained.leases || this.pages.get(id) !== retained) return;
          this.pages.delete(id);
          if (this.currentPage === id) this.currentPage = undefined;
          if (this.operation?.page === retained) this.cancel();
        });
      },
    };
  }

  fail(id: symbol, error: unknown): void {
    if (this.operation?.id !== id) return;
    const operation = this.operation;
    this.finish();
    operation.reject(error);
  }

  dispose(): void {
    this.cancel();
    this.driver = undefined;
    this.pages.clear();
    this.listeners.clear();
  }

  private begin(requiresPage: boolean, history = false) {
    const previous = this.getSnapshot();
    const replaced = this.operation;
    const pending = Promise.withResolvers<void>();
    const id = Symbol('Next navigation');
    this.operation = { id, sourcePage: this.currentPage, requiresPage, history, transported: false, ...pending };
    replaced?.reject(this.interruption());
    this.notify(previous);
    return { id, promise: pending.promise };
  }

  private complete(operation: NavigationOperation): void {
    if (this.operation !== operation) return;
    if (operation.page) this.currentPage = operation.page.id;
    if (this.driver) this.pageUrl = this.pageKey(new URL(this.driver.currentUrl()));
    this.finish();
    operation.resolve();
  }

  private cancel(): void {
    if (this.operation) this.fail(this.operation.id, this.interruption());
  }

  private interruption() {
    return createRuntimeInterruption(new DOMException('Переход Next прерван.', 'AbortError'), 'request-cancelled');
  }

  private finish(): void {
    const previous = this.getSnapshot();
    this.operation = undefined;
    this.notify(previous);
  }

  private pageKey(url: URL): string {
    const search = url.searchParams.toString();
    return url.pathname + (search ? `?${search}` : '');
  }

  private notify(previous: boolean): void {
    if (previous !== this.getSnapshot()) for (const listener of this.listeners) listener();
  }
}
