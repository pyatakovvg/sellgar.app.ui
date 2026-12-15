import { decodeTransferValue, encodeTransferValue, type TransferValue } from '../transfer-value';

export interface TransferSnapshot {
  readonly version: 1;
  readonly entries: readonly { readonly address: readonly string[]; readonly value: TransferValue }[];
}

interface TransferState {
  capture(): unknown;
  restore(value: unknown): void;
}

interface TransferSeed {
  readonly address: readonly string[];
  readonly value: TransferValue;
  claimed: boolean;
}

interface ConnectedState {
  readonly address: readonly string[];
  readonly state: TransferState;
}

export class TransferSession {
  readonly root = new TransferScope(this, ['application']);

  private readonly seeds = new Map<string, TransferSeed>();
  private readonly states = new Map<string, ConnectedState>();
  private restoring = true;
  private disposed = false;
  private readonly receivesSnapshot: boolean;

  constructor(snapshot?: unknown) {
    this.receivesSnapshot = snapshot !== undefined;
    if (snapshot === undefined) return;
    if (typeof snapshot !== 'object' || snapshot === null) throw new Error('Invalid transfer snapshot.');
    const input = snapshot as Partial<TransferSnapshot>;
    if (input.version !== 1 || !Array.isArray(input.entries)) throw new Error('Unsupported transfer snapshot.');
    for (const entry of input.entries) {
      if (
        !entry ||
        !Array.isArray(entry.address) ||
        entry.address.length === 0 ||
        entry.address.some((part: unknown) => typeof part !== 'string')
      ) {
        throw new Error('Invalid transfer address.');
      }
      const key = JSON.stringify(entry.address);
      if (this.seeds.has(key)) throw new Error(`Duplicate transfer address: ${key}`);
      decodeTransferValue(entry.value, false);
      this.seeds.set(key, { address: [...entry.address], value: entry.value, claimed: false });
    }
  }

  connect(address: readonly string[], state: TransferState): () => void {
    this.assertActive();
    const key = JSON.stringify(address);
    const collecting = this.restoring || !this.receivesSnapshot;
    if (collecting && this.states.has(key)) throw new Error(`Transfer address already belongs to a live state: ${key}`);
    const seed = this.seeds.get(key);
    if (seed && !seed.claimed) {
      state.restore(decodeTransferValue(seed.value));
      seed.claimed = true;
      if (!this.restoring) this.seeds.delete(key);
    }
    if (!collecting) return () => {};
    const connected: ConnectedState = { address: [...address], state };
    this.states.set(key, connected);
    return () => {
      if (this.states.get(key) !== connected) return;
      this.states.delete(key);
      if (seed && this.restoring) seed.claimed = false;
    };
  }

  completeRestore(): void {
    this.assertActive();
    this.restoring = false;
    if (this.receivesSnapshot) this.states.clear();
    for (const [key, seed] of this.seeds) if (seed.claimed) this.seeds.delete(key);
  }

  capture(): TransferSnapshot {
    this.assertActive();
    const entries = new Map<string, TransferSnapshot['entries'][number]>();
    for (const [key, seed] of this.seeds)
      if (!seed.claimed) entries.set(key, { address: seed.address, value: seed.value });
    for (const [key, connected] of this.states) {
      entries.set(key, { address: connected.address, value: encodeTransferValue(connected.state.capture()) });
    }
    return { version: 1, entries: [...entries.values()] };
  }

  dispose(): void {
    this.disposed = true;
    this.states.clear();
    this.seeds.clear();
  }

  private assertActive(): void {
    if (this.disposed) throw new Error('Transfer session has been disposed.');
  }
}

export class TransferScope {
  private readonly releases = new Set<() => void>();

  constructor(
    private readonly session: TransferSession,
    private readonly address: readonly string[],
  ) {}

  fork(): TransferScope {
    return new TransferScope(this.session, this.address);
  }

  child(...parts: readonly string[]): TransferScope {
    return new TransferScope(this.session, [...this.address, ...parts]);
  }

  connect(slot: string | readonly string[], state: TransferState): () => void {
    const detach = this.session.connect([...this.address, ...(typeof slot === 'string' ? [slot] : slot)], state);
    const release = () => {
      this.releases.delete(release);
      detach();
    };
    this.releases.add(release);
    return release;
  }

  dispose(): void {
    for (const release of [...this.releases]) release();
  }
}
