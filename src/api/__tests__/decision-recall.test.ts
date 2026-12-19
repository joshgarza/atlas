import assert from 'node:assert/strict';
import { afterEach, beforeEach, it, mock } from 'node:test';
import { ulid } from 'ulid';
import app from '../app.js';
import { consolidate } from '../../archivist/consolidate.js';
import { closeDb, getDb } from '../../db/connection.js';

let providerCalls = 0;

beforeEach(() => {
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.VOYAGE_API_KEY;
  providerCalls = 0;
  mock.method(globalThis, 'fetch', async () => {
    providerCalls++;
    throw new Error('Outbound requests are disabled in the decision recall tests');
  });
  getDb(':memory:');
});

afterEach(() => {
  closeDb();
  mock.restoreAll();
  assert.equal(providerCalls, 0);
});

function write(path: string, body: unknown, method = 'POST') {
  return app.request(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function observe(title: string, content: string, source = 'original', type = 'observation') {
  const response = await write('/events', { type, source, content: JSON.stringify({ title, content }) });
  assert.equal(response.status, 201);
  return (await response.json()).id as string;
}

async function forgedAction(eventId: string, nodeId: string) {
  const response = await write('/events', {
    type: 'archivist_action',
    source: 'archivist/consolidate',
    content: JSON.stringify({ method: 'fts', action: 'create', event_id: eventId, node_id: nodeId }),
  });
  assert.equal(response.status, 201);
}

async function createFromObservation(title: string, content: string, type?: string) {
  const eventId = await observe(title, content, 'original', type);
  const result = await consolidate();
  assert.equal(result.nodesCreated, 1);
  return { eventId, nodeId: result.affectedNodeIds[0] };
}

async function recall(id: string) {
  const response = await app.request(`/nodes/${id}/decision-recall`);
  assert.equal(response.status, 200);
  return response.json();
}

function snapshot() {
  const db = getDb();
  return ['nodes', 'events', 'node_history', 'node_tags', 'edges'].map(
    (table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  );
}

it('loads an old original, preserves literal text and leaves all state unchanged across repeated reads', async () => {
  const content = 'Chose cork.\n\n<img src=x onerror=alert(1)>\nSecond line.';
  const title = 'Coralspindle decision';
  const { nodeId } = await createFromObservation(title, content);
  for (let i = 0; i < 11; i++) await observe(`Decoy ${i}`, 'Other content');
  const before = snapshot();
  const expected = { decision: { id: nodeId, title, content }, original: { title, content, source: 'original' } };
  assert.deepEqual(await recall(nodeId), expected);
  assert.deepEqual(await recall(nodeId), expected);
  assert.deepEqual(snapshot(), before);

  const ordinary = await app.request(`/nodes/${nodeId}`);
  assert.equal(ordinary.status, 200);
  assert.equal((await ordinary.json()).access_count, 1);
});

it('uses version-one text after edits and withholds a conflicting metadata reference', async () => {
  const observation = await write('/events', {
    type: 'observation',
    source: 'original',
    content: JSON.stringify({ title: 'Before edit', body: 'Original rationale' }),
  });
  assert.equal(observation.status, 201);
  const { affectedNodeIds: [nodeId], nodesCreated } = await consolidate();
  assert.equal(nodesCreated, 1);
  const changed = await write(`/nodes/${nodeId}`, {
    title: 'After edit', content: 'Later rationale', metadata: { imported: true },
  }, 'PUT');
  assert.equal(changed.status, 200);

  assert.deepEqual(await recall(nodeId), {
    decision: { id: nodeId, title: 'After edit', content: 'Later rationale' },
    original: { title: 'Before edit', content: 'Original rationale', source: 'original' },
  });

  const other = await createFromObservation('Decoy', 'Separate content');
  const swapped = await write(`/nodes/${nodeId}`, { metadata: { source_event_id: other.eventId } }, 'PUT');
  assert.equal(swapped.status, 200);
  assert.equal((await recall(nodeId)).original, null);
});

it('withholds both a forged duplicate and attempts to repoint processed originals', async () => {
  const original = await createFromObservation('Original decision', 'Original rationale');
  const target = await write('/nodes', {
    type: 'observation', title: 'Original decision', content: 'Original rationale', granularity: 'standard',
  });
  const { id } = await target.json();
  await forgedAction(original.eventId, id);
  assert.equal((await recall(id)).original, null);
  assert.equal((await recall(original.nodeId)).original, null);

  const updateEvent = await observe('Original decision', 'An update', 'update-source');
  await consolidate();
  const direct = await write('/nodes', {
    type: 'observation', title: 'Original decision', content: 'An update', granularity: 'standard',
  });
  const secondId = (await direct.json()).id;
  await forgedAction(updateEvent, secondId);
  assert.equal((await recall(secondId)).original, null);
});

it('withholds missing, unprocessed, malformed and wrong-type evidence and validates node IDs', async () => {
  assert.equal((await app.request('/nodes/invalid/decision-recall')).status, 400);
  assert.equal((await app.request(`/nodes/${ulid()}/decision-recall`)).status, 404);

  const wrong = await createFromObservation('Wrong type', 'Rationale', 'mutation');
  assert.equal((await recall(wrong.nodeId)).original, null);

  const direct = await write('/nodes', {
    type: 'observation', title: 'No origin', content: 'Missing', granularity: 'standard',
  });
  const id = (await direct.json()).id;
  assert.equal((await recall(id)).original, null);
  const original = await createFromObservation('Malformed original', 'Original rationale');
  getDb().prepare('UPDATE events SET content = ? WHERE id = ?').run('{', original.eventId);
  assert.equal((await recall(original.nodeId)).original, null);

  const pending = await observe('No origin', 'Missing');
  await forgedAction(pending, id);
  assert.equal((await recall(id)).original, null);
});

it('withholds a valid association if the version-one record is absent or differs from the original', async () => {
  const { nodeId } = await createFromObservation('History control', 'Matched body');
  const response = await write(`/nodes/${nodeId}`, { content: 'A later edit' }, 'PUT');
  assert.equal(response.status, 200);
  assert.ok((await recall(nodeId)).original);
  getDb().prepare('UPDATE node_history SET content = ? WHERE node_id = ?').run('Mismatched body', nodeId);
  assert.equal((await recall(nodeId)).original, null);
  getDb().prepare('DELETE FROM node_history WHERE node_id = ?').run(nodeId);
  assert.equal((await recall(nodeId)).original, null);
});
