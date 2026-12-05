/**
 * Wave Y2 (audit 2026-12-05 #10): chunked event replication for
 * Firestore match documents.
 *
 * Before Y2, every UPSERT_MATCH execution uploaded the ENTIRE
 * scorecard with the ENTIRE event history embedded in the
 * scorecard_data map, on every sync cycle, to both backends. A
 * 400-ball match's document reaches ~0.25–0.4 MB; a 50-over
 * match with heavy extras (~700 events) approaches Firestore's
 * 1 MiB document limit, where the write is rejected outright
 * and the op parks — at the end of the longest matches.
 *
 * The split (Firestore only; Supabase remains the full-payload
 * mirror — see the SyncEngine header):
 *
 *  - The match document's scorecard_data becomes LIGHT: the
 *    scorecard core WITHOUT the embedded events array (~60 KB,
 *    bounded by the scorecard itself).
 *  - Events live in matches/{matchId}/eventChunks/{chunkId},
 *    grouped by VERSION RANGE: chunk `v000000` carries versions
 *    1–100, `v000100` carries 101–200, and so on. Range-based
 *    (not position-based) chunking is load-bearing: the engine's
 *    log is NOT strictly append-only. Versions come from a
 *    monotonic counter that undo never decrements (so the log
 *    has gaps), editHistoricalBall MUTATES an existing
 *    BALL_SCORED payload in place, undo() splices events out,
 *    and the C-M4 derived-field heal rewrites stored payloads
 *    across the log. Under range chunking an event never changes
 *    chunks when a neighbour is removed or a later event is
 *    appended; only its own chunk's content can change.
 *  - Each chunk document carries a checksum (FNV-1a over a
 *    canonical, key-sorted serialization of its events). The
 *    pushing device stores the last-synced checksums in the
 *    Dexie sync_meta table and, on each push cycle, recomputes
 *    every local chunk's checksum and uploads only the chunks
 *    that differ — so an in-place edit deep in the log
 *    re-uploads exactly its own chunk, and a quiet cycle
 *    uploads no chunks at all.
 *
 * This module is pure (no Firestore, no Dexie) so the split /
 * checksum / assembly contract is unit-testable in isolation;
 * SyncEngine owns the I/O.
 */

/** Events per chunk document. At the measured ~450–750 B per
 * serialized event this keeps a chunk ≲100 KB by construction
 * (asserted in the Y2 tests, including a fat-payload case). */
export const EVENTS_PER_CHUNK = 100;

/** Hard ceiling asserted by construction in tests: no chunk
 * document payload may approach Firestore's 1 MiB limit. */
export const MAX_CHUNK_BYTES = 200_000;

/** One chunk of a match's event log, as stored in Firestore. */
export interface EventChunk {
  /** `v` + zero-padded range start: v000000, v000100, … */
  chunkId: string;
  /** First version in the range (range start + 1). */
  fromVersion: number;
  /** Last version in the range (range start + EVENTS_PER_CHUNK). */
  toVersion: number;
  /** The events whose versions fall in the range, in log order. */
  events: unknown[];
  /** FNV-1a checksum of the canonical event serialization. */
  checksum: string;
}

/** The version used for chunk assignment and ordering: the
 * event's own version when it is a finite positive number,
 * otherwise its 1-based position in the (already version-sorted)
 * log — legacy logs with missing versions still chunk stably. */
function effectiveVersion(event: unknown, position: number): number {
  const v = (event as { version?: unknown } | null)?.version;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : position + 1;
}

/** Zero-padded chunk id for a version range start (0, 100, …). */
export function chunkIdForRangeStart(rangeStart: number): string {
  return `v${String(rangeStart).padStart(6, '0')}`;
}

/** The chunk id a version belongs to. */
export function chunkIdForVersion(version: number): string {
  const rangeStart =
    Math.floor((version - 1) / EVENTS_PER_CHUNK) * EVENTS_PER_CHUNK;
  return chunkIdForRangeStart(rangeStart);
}

/**
 * Canonical serialization: JSON with object keys sorted at
 * every depth, undefined object values dropped (undefined is
 * equivalent to absent — the same contract
 * stripUndefinedForFirestore enforces at the write boundary).
 * Two devices holding the same logical events serialize them
 * identically regardless of key insertion order.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** FNV-1a 32-bit over the UTF-8 bytes of the input, as 8 hex
 * chars. A change-detection checksum, not a security hash: it
 * only decides whether a chunk needs re-uploading. */
export function fnv1aChecksum(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

/** Checksum of one chunk's event list. */
export function chunkChecksum(events: unknown[]): string {
  return fnv1aChecksum(canonicalStringify(events));
}

/** UTF-8 byte length of a string (the size Firestore bills and
 * caps — string .length undercounts non-ASCII, e.g. Bengali
 * player names in payloads). */
export function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/**
 * Splits a version-sorted event log into range chunks. The
 * input order is preserved within each chunk; the returned
 * chunks are ordered by range. Events are NOT cloned or
 * mutated.
 */
export function splitEventsIntoChunks(events: unknown[]): EventChunk[] {
  const byChunk = new Map<string, { rangeStart: number; events: unknown[] }>();
  events.forEach((event, index) => {
    const version = effectiveVersion(event, index);
    const rangeStart =
      Math.floor((version - 1) / EVENTS_PER_CHUNK) * EVENTS_PER_CHUNK;
    const chunkId = chunkIdForRangeStart(rangeStart);
    let bucket = byChunk.get(chunkId);
    if (!bucket) {
      bucket = { rangeStart, events: [] };
      byChunk.set(chunkId, bucket);
    }
    bucket.events.push(event);
  });
  return [...byChunk.entries()]
    .sort(([, a], [, b]) => a.rangeStart - b.rangeStart)
    .map(([chunkId, bucket]) => ({
      chunkId,
      fromVersion: bucket.rangeStart + 1,
      toVersion: bucket.rangeStart + EVENTS_PER_CHUNK,
      events: bucket.events,
      checksum: chunkChecksum(bucket.events),
    }));
}

/**
 * Reassembles an event log from chunk documents (the raw
 * Firestore data of every doc in the eventChunks
 * subcollection). Malformed documents (no numeric fromVersion,
 * no events array) are ignored — a pull must degrade to the
 * dual-read fallback, never to garbage. Events are deduplicated
 * by eventId (first copy wins) and ordered by version
 * (position-stable for equal/missing versions), mirroring the
 * invariants applyRemoteMatchEvents relies on.
 */
export function assembleEventChunks(
  chunkDocs: Array<Record<string, unknown> | null | undefined>,
): unknown[] {
  const valid = chunkDocs.filter(
    (doc): doc is Record<string, unknown> =>
      !!doc &&
      typeof doc.fromVersion === 'number' &&
      Number.isFinite(doc.fromVersion) &&
      Array.isArray(doc.events),
  );
  valid.sort(
    (a, b) => (a.fromVersion as number) - (b.fromVersion as number),
  );
  const seen = new Set<string>();
  const assembled: unknown[] = [];
  for (const doc of valid) {
    for (const event of doc.events as unknown[]) {
      const id = (event as { eventId?: unknown } | null)?.eventId;
      if (typeof id === 'string') {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      assembled.push(event);
    }
  }
  return assembled
    .map((event, index) => ({ event, index, version: effectiveVersion(event, index) }))
    .sort((a, b) => a.version - b.version || a.index - b.index)
    .map(({ event }) => event);
}
