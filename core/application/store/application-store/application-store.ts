import { instanceToPlain, plainToInstance, type ClassConstructor } from 'class-transformer';

import { Inject, Injectable, Optional } from '../../../di/injection/decorators';
import { TransferScope } from '../../../runtime/transfer/transfer-session';
import { getTransferIdentity } from '../../../runtime/transfer/transfer-identity';

import { ApplicationStoreInterface, type ApplicationStoreClassKey } from './application-store.interface.ts';

type ApplicationStoreEntry =
  | {
      readonly kind: 'single';
      readonly value: unknown;
      readonly instance?: boolean;
    }
  | {
      readonly kind: 'many';
      readonly values: readonly unknown[];
      readonly instances?: readonly boolean[];
    };

@Injectable()
export class ApplicationStore implements ApplicationStoreInterface {
  private readonly entries = new Map<ApplicationStoreClassKey<unknown>, ApplicationStoreEntry>();
  private readonly restored = new Map<string, ApplicationStoreEntry>();

  constructor(@Inject(TransferScope) @Optional() private readonly transfer?: TransferScope) {
    transfer?.connect('application-store', {
      capture: () => {
        const entries = new Map(this.restored);
        const identities = new Set<string>();
        for (const [key, entry] of this.entries) {
          const id = getTransferIdentity(key);
          if (identities.has(id)) throw new Error('Application store keys have the same transfer identity.');
          identities.add(id);
          entries.set(id, entry.kind === 'single'
            ? { kind: 'single', value: this.toTransferValue(key, entry.value), instance: entry.value instanceof key }
            : { kind: 'many', values: entry.values.map((value) => this.toTransferValue(key, value)),
                instances: entry.values.map((value) => value instanceof key) });
        }
        return [...entries];
      },
      restore: (value) => {
        if (!Array.isArray(value)) throw new Error('Invalid transferred application store.');
        for (const item of value) {
          if (
            !Array.isArray(item) ||
            item.length !== 2 ||
            typeof item[0] !== 'string' ||
            !item[1] ||
            typeof item[1] !== 'object' ||
            this.restored.has(item[0])
          ) {
            throw new Error('Invalid transferred application store entry.');
          }
          const entry = item[1] as ApplicationStoreEntry;
          if (entry.kind === 'single' ? (entry.instance !== undefined && typeof entry.instance !== 'boolean') :
            entry.kind !== 'many' || !Array.isArray(entry.values) ||
            (entry.instances !== undefined && (!Array.isArray(entry.instances) || entry.instances.length !== entry.values.length || entry.instances.some((value) => typeof value !== 'boolean')))) {
            throw new Error('Invalid transferred application store entry.');
          }
          this.restored.set(item[0], entry);
        }
      },
    });
  }

  clear(): void {
    this.entries.clear();
    this.restored.clear();
  }

  delete(key: ApplicationStoreClassKey<unknown>): void {
    this.entries.delete(key);
    if (this.transfer) this.restored.delete(getTransferIdentity(key));
  }

  get<TValue>(key: ApplicationStoreClassKey<TValue>): TValue | undefined {
    const entry = this.readEntry(key);

    if (entry?.kind !== 'single') {
      return void 0;
    }

    return entry.value as TValue;
  }

  getMany<TValue>(key: ApplicationStoreClassKey<TValue>): TValue[] | undefined {
    const entry = this.readEntry(key);

    if (entry?.kind !== 'many') {
      return void 0;
    }

    return [...entry.values] as TValue[];
  }

  has(key: ApplicationStoreClassKey<unknown>): boolean {
    return this.readEntry(key) !== undefined;
  }

  set<TValue>(key: ApplicationStoreClassKey<TValue>, value: TValue): void {
    if (this.transfer) this.restored.delete(getTransferIdentity(key));
    this.entries.set(key, {
      kind: 'single',
      value,
    });
  }

  setMany<TValue>(key: ApplicationStoreClassKey<TValue>, values: readonly TValue[]): void {
    if (this.transfer) this.restored.delete(getTransferIdentity(key));
    this.entries.set(key, {
      kind: 'many',
      values: [...values],
    });
  }

  private toTransferValue(key: ApplicationStoreClassKey<unknown>, value: unknown): unknown {
    return value instanceof key ? instanceToPlain(value) : value;
  }

  private fromTransferValue(key: ApplicationStoreClassKey<unknown>, value: unknown, instance?: boolean): unknown {
    return instance ? plainToInstance(key as ClassConstructor<object>, value) : value;
  }

  private readEntry(key: ApplicationStoreClassKey<unknown>): ApplicationStoreEntry | undefined {
    if (!this.entries.has(key) && this.transfer) {
      const id = getTransferIdentity(key);
      const entry = this.restored.get(id);
      if (entry) {
        this.entries.set(key, entry.kind === 'single'
          ? { kind: 'single', value: this.fromTransferValue(key, entry.value, entry.instance) }
          : { kind: 'many', values: entry.values.map((value, index) => this.fromTransferValue(key, value, entry.instances?.[index])) });
        this.restored.delete(id);
      }
    }
    return this.entries.get(key);
  }
}
