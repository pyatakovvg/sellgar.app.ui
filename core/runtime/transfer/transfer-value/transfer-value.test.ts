import 'reflect-metadata';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Expose, Type } from 'class-transformer';

import { Entity } from '../../../reactive/entity/declaration/entity';
import { EntityCollection } from '../../../reactive/entity/declaration/entity-collection';
import { TransferSession } from '../transfer-session';
import { decodeTransferValue, encodeTransferValue } from './transfer-value';

function createModels() {
  class Meta {
    @Expose() nextToken!: string | null;
  }

  @Entity({ identity: 'uuid' })
  class Item {
    @Expose() uuid!: string;
    @Expose() name!: string;
  }

  @EntityCollection({ entity: Item, property: 'items' })
  class Page {
    @Expose() @Type(() => Item) items!: Item[];
    @Expose() @Type(() => Meta) meta!: Meta;
  }

  return { Meta, Item, Page };
}

test('domain collection values restore with browser constructors and nested types', () => {
  const server = createModels();
  const page = Object.assign(new server.Page(), {
    items: [Object.assign(new server.Item(), { uuid: 'offer', name: 'Product' })],
    meta: Object.assign(new server.Meta(), { nextToken: 'next.cursor' }),
  });
  const serialized = JSON.stringify(encodeTransferValue(page));
  const browser = createModels();
  const restored = decodeTransferValue(JSON.parse(serialized)) as InstanceType<typeof browser.Page>;

  assert.ok(restored instanceof browser.Page);
  assert.ok(!(restored instanceof server.Page));
  assert.ok(restored.items[0] instanceof browser.Item);
  assert.ok(restored.meta instanceof browser.Meta);
  assert.equal(restored.items[0].name, 'Product');
  assert.equal(restored.meta.nextToken, 'next.cursor');
});

test('lazy domain values need their constructor only when the owner restores', () => {
  const entry = { kind: 'instance', identity: 'not-loaded', value: { kind: 'object', entries: [] } };
  const session = new TransferSession({ version: 1, entries: [{ address: ['application', 'lazy'], value: entry }] });

  assert.throws(() => session.root.connect('lazy', { capture() {}, restore() {} }), /constructor/);
});

test('domain support still rejects arbitrary instances and cyclic entity graphs', () => {
  class Service {}
  assert.throws(() => encodeTransferValue(new Service()), /plain objects/);
  const { Item } = createModels();
  const cyclic = Object.assign(new Item(), { uuid: 'item', name: 'Product' });
  Object.assign(cyclic, { parent: cyclic });
  assert.throws(() => encodeTransferValue(cyclic), /cycles/);
});
