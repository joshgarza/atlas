import { z } from 'zod';
import { getDb } from '../db/connection.js';

export const RecallNodeIdSchema = z.string().regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
const MetadataSchema = z.record(z.string(), z.unknown());
const ObservationSchema = z.object({
  title: z.string(),
  content: z.unknown().optional(),
  body: z.unknown().optional(),
});

interface RecordedText {
  title: string;
  content: string;
}

export interface DecisionRecall {
  decision: RecordedText & { id: string };
  original: (RecordedText & { source: string }) | null;
}

interface RecallNode extends RecordedText {
  id: string;
  version: number;
  metadata: string | null;
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

export function readDecisionRecall(id: string): DecisionRecall | null {
  const db = getDb();

  return db.transaction(() => {
    const node = db.prepare(
      'SELECT id, title, content, version, metadata FROM nodes WHERE id = ?'
    ).get(id) as RecallNode | undefined;
    if (!node) return null;

    const decision = { id: node.id, title: node.title, content: node.content };
    const unavailable = { decision, original: null };
    const metadata = MetadataSchema.safeParse(node.metadata === null ? {} : parseJson(node.metadata));
    if (!metadata.success) return unavailable;

    // Externally posted actions are indistinguishable individually. Consolidation always
    // records an outcome before setting processed_at, so forged associations add a conflict.
    const actions = db.prepare(`
      SELECT event_id, source, method
      FROM (
        SELECT source,
          CASE WHEN json_valid(content) THEN json_extract(content, '$.event_id') END AS event_id,
          CASE WHEN json_valid(content) THEN json_extract(content, '$.node_id') END AS node_id,
          CASE WHEN json_valid(content) THEN json_extract(content, '$.action') END AS action,
          CASE WHEN json_valid(content) THEN json_extract(content, '$.method') END AS method
        FROM events WHERE type = 'archivist_action'
      )
      WHERE node_id = ? AND action = 'create'
      LIMIT 2
    `).all(id) as { event_id: unknown; source: string; method: unknown }[];
    if (actions.length !== 1) return unavailable;

    const [action] = actions;
    const eventId = RecallNodeIdSchema.safeParse(action.event_id);
    if (!eventId.success || action.source !== 'archivist/consolidate') return unavailable;
    if (action.method !== 'fts' && action.method !== 'llm') return unavailable;

    const metadataEventId = metadata.data.source_event_id;
    if (metadataEventId !== undefined && metadataEventId !== eventId.data) return unavailable;

    const outcome = db.prepare(`
      SELECT count(*) AS count
      FROM events
      WHERE type = 'archivist_action'
        AND CASE WHEN json_valid(content) THEN json_extract(content, '$.event_id') END = ?
    `).get(eventId.data) as { count: number };
    if (outcome.count !== 1) return unavailable;

    const event = db.prepare(`
      SELECT content, source
      FROM events
      WHERE id = ? AND type = 'observation' AND processed_at IS NOT NULL
    `).get(eventId.data) as { content: string; source: string } | undefined;
    if (!event || !event.source.trim()) return unavailable;

    const payload = ObservationSchema.safeParse(parseJson(event.content));
    if (!payload.success) return unavailable;

    // An edited node's current content is separate from what was originally recorded.
    const history = node.version === 1 ? [node] : db.prepare(
      'SELECT title, content FROM node_history WHERE node_id = ? AND version = 1 LIMIT 2'
    ).all(id) as RecordedText[];
    if (history.length !== 1) return unavailable;

    const [original] = history;
    const recordedContent = payload.data.content ?? payload.data.body;
    if (original.title !== payload.data.title || original.content !== recordedContent) return unavailable;

    return { decision, original: { title: original.title, content: original.content, source: event.source } };
  })();
}
