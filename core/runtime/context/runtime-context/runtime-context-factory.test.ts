import { describe, expect, it } from 'vitest';
import { ApplicationScope } from '../../scope/kind/application-scope';
import { ModuleScope } from '../../scope/kind/module-scope';
import { RuntimeContextFactory } from './runtime-context-factory.ts';
import { createTestRuntimeContext, installTestRuntimeContext } from './__test__/runtime-context.fixture';

// A new common capability is propagated by the factory rather than enumerated by each consumer.
describe('RuntimeContextFactory', () => {
  it('keeps application capabilities stable while isolating signals and local operation data', () => {
    const applicationContext = createTestRuntimeContext();
    const factory = new RuntimeContextFactory(applicationContext);
    const firstController = new AbortController();
    const secondController = new AbortController();
    const first = factory.create(firstController.signal, { payload: { id: 1 } });
    const second = factory.create(secondController.signal, { params: { id: 'next' } });
    for (const key of ['app', 'session', 'store', 'disposables'] as const) {
      expect(first[key]).toBe(applicationContext[key]);
      expect(second[key]).toBe(applicationContext[key]);
    }
    expect(first.payload).toEqual({ id: 1 });
    expect(second.params).toEqual({ id: 'next' });
    expect(first).not.toHaveProperty('params');
    expect(second).not.toHaveProperty('payload');
    expect(Object.isFrozen(first)).toBe(true);
    firstController.abort();
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(false);
    expect(applicationContext.signal.aborted).toBe(false);
  });

  it('prevents local data from replacing application capabilities or the operation signal', () => {
    const applicationContext = createTestRuntimeContext();
    const other = createTestRuntimeContext();
    const signal = new AbortController().signal;
    const context = new RuntimeContextFactory(applicationContext).create(signal, {
      ...other,
      payload: 'local',
    });
    expect(context).toEqual({ ...applicationContext, signal, payload: 'local' });
  });

  it('checks application capabilities centrally when an operation extends its context', () => {
    const factory = new RuntimeContextFactory(createTestRuntimeContext());
    const original = factory.create();
    expect(factory.preserves({ ...original, ...{} }, original)).toBe(true);
    expect(factory.preserves({ ...original, store: createTestRuntimeContext().store }, original)).toBe(false);
    expect(factory.preserves({ ...original, signal: new AbortController().signal }, original)).toBe(false);
  });

  it('uses the same application factory in descendant scopes and keeps separate applications isolated', () => {
    const first = new ApplicationScope();
    const second = new ApplicationScope();
    const firstContext = installTestRuntimeContext(first);
    const secondContext = installTestRuntimeContext(second);
    const module = new ModuleScope(first);
    const signal = module.getRequestSignal();
    expect(module.createContext(signal).store).toBe(firstContext.store);
    expect(module.createContext(signal).disposables).toBe(firstContext.disposables);
    expect(second.createContext(signal).store).toBe(secondContext.store);
    expect(secondContext.store).not.toBe(firstContext.store);
    module.dispose();
    first.dispose();
    second.dispose();
  });
});
