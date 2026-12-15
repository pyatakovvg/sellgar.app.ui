import 'reflect-metadata';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Entity } from '../../declaration/entity';
import { updateEntity } from './update-entity';

@Entity({ identity: 'uuid' })
class VersionedEntity {
  uuid: string;
  version: number;
  value: string;
}

test('an optional predicate checks each matching instance before any patch is applied', () => {
  const older = Object.assign(new VersionedEntity(), { uuid: 'same', version: 1, value: 'old' });
  const newer = Object.assign(new VersionedEntity(), { uuid: 'same', version: 3, value: 'new' });
  const other = Object.assign(new VersionedEntity(), { uuid: 'other', version: 1, value: 'other' });
  updateEntity(VersionedEntity, { uuid: 'same', version: 2, value: 'accepted' }, (current) => current.version <= 2);
  assert.equal(older.version, 2);
  assert.equal(older.value, 'accepted');
  assert.equal(newer.version, 3);
  assert.equal(newer.value, 'new');
  assert.equal(other.value, 'other');
  updateEntity(VersionedEntity, { uuid: 'same', value: 'default' });
  assert.equal(older.value, 'default');
  assert.equal(newer.value, 'default');
});

test('a predicate failure cannot leave partially updated instances', () => {
  const first = Object.assign(new VersionedEntity(), { uuid: 'failure', version: 1, value: 'first' });
  const second = Object.assign(new VersionedEntity(), { uuid: 'failure', version: 2, value: 'second' });
  assert.throws(
    () =>
      updateEntity(VersionedEntity, { uuid: 'failure', value: 'patched' }, (current) => {
        if (current.version === 2) throw new Error('Invalid revision');
        return true;
      }),
    /Invalid revision/,
  );
  assert.equal(first.value, 'first');
  assert.equal(second.value, 'second');
});
