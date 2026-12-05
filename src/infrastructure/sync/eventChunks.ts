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
 *
 * Bug Hunt 6 BH6-33: JSON.stringify collapses NaN, Infinity
 * and -Infinity ALL to `null`, so an in-place edit that only
 * turned a NaN into a null (or an Infinity into a NaN) left
 * the chunk checksum unchanged and the chunk was never
 * re-uploaded — the cloud stayed permanently wrong. Non-finite
 * numbers now serialize as bare sentinel tokens (a real string
 * can never produce one: strings are always quoted), and Date
 * values serialize by epoch-ms (a Date's enumerable entries
 * are empty, so two different Dates used to both canonicalize
 * to `{}`). This is a checksum-only representation — the
 * stored events are untouched. Changing the canonical form
 * changes every checksum, so each match re-uploads its chunks
 * once after the upgrade; accepted (checksums are a change
 * detector, not a contract).
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return '#NaN';
    if (value === Infinity) return '#Infinity';
    if (value === -Infinity) return '#-Infinity';
    return JSON.stringify(value);
  }
  if (value instanceof Date) {
    return `#Date(${value.getTime()})`;
  }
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
 *
 * Bug Hunt 6 BH6-34: version-range bucketing can overflow a
 * range — a log whose versions repeat (duplicate versions
 * from a re-based or imported log, e.g. 150 events cycling
 * versions 1–50) puts EVERY event into one bucket, producing
 * a >100-event chunk document the rules deny outright, which
 * parked the push and stopped the match syncing entirely.
 * When any range would overflow, the WHOLE log falls back to
 * POSITION-based chunking: consecutive 100-event slices of
 * the log, each stamped with its grid-valid position range
 * (fromVersion = position + 1). Events keep their original
 * fields — only their chunk assignment changes — and
 * assembleEventChunks detects the positional layout (events
 * whose effective version falls outside their chunk's range)
 * and reproduces the original sequence exactly. Well-formed
 * logs (the engine's monotonic counter) never overflow and
 * take the version path unchanged.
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
  const versionChunks = [...byChunk.entries()]
    .sort(([, a], [, b]) => a.rangeStart - b.rangeStart)
    .map(([chunkId, bucket]) => ({
      chunkId,
      fromVersion: bucket.rangeStart + 1,
      toVersion: bucket.rangeStart + EVENTS_PER_CHUNK,
      events: bucket.events,
      checksum: chunkChecksum(bucket.events),
    }));
  if (versionChunks.every((chunk) => chunk.events.length <= EVENTS_PER_CHUNK)) {
    return versionChunks;
  }
  // BH6-34 fallback: position-based chunking for the whole log.
  const positional: EventChunk[] = [];
  for (let start = 0; start < events.length; start += EVENTS_PER_CHUNK) {
    const slice = events.slice(start, start + EVENTS_PER_CHUNK);
    positional.push({
      chunkId: chunkIdForRangeStart(start),
      fromVersion: start + 1,
      toVersion: start + EVENTS_PER_CHUNK,
      events: slice,
      checksum: chunkChecksum(slice),
    });
  }
  return positional;
}

/** A chunk document assembleEventChunks / the completeness
 * assessment can use: numeric range start + an events array.
 * Anything else is ignored (see assembleEventChunks). */
function isAssemblableChunkDoc(
  doc: Record<string, unknown> | null | undefined,
): doc is Record<string, unknown> {
  return (
    !!doc &&
    typeof doc.fromVersion === 'number' &&
    Number.isFinite(doc.fromVersion) &&
    Array.isArray(doc.events)
  );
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
 *
 * Bug Hunt 6 BH6-34: a POSITION-chunked log (the split
 * fallback for duplicate/version-less versions) must NOT be
 * version-sorted — its events' versions repeat across chunks,
 * so sorting would scramble the sequence the scorer recorded.
 * A positional set is detected structurally: in a
 * version-chunked set every event's effective version lies
 * inside its own chunk's [fromVersion, toVersion] range (the
 * splitter buckets BY effective version); a single event
 * outside its chunk's range proves the set is positional, and
 * the concatenated chunk order — which is the original log
 * order for both layouts — is returned untouched. (A false
 * positive is harmless: for a version-sorted log the
 * concatenated order IS the version order.)
 */
export function assembleEventChunks(
  chunkDocs: Array<Record<string, unknown> | null | undefined>,
): unknown[] {
  const valid = chunkDocs.filter(isAssemblableChunkDoc);
  valid.sort(
    (a, b) => (a.fromVersion as number) - (b.fromVersion as number),
  );
  const seen = new Set<string>();
  const assembled: unknown[] = [];
  const assembledRanges: Array<{ from: number; to: number }> = [];
  for (const doc of valid) {
    const from = doc.fromVersion as number;
    const to =
      typeof doc.toVersion === 'number' && Number.isFinite(doc.toVersion)
        ? (doc.toVersion as number)
        : from + EVENTS_PER_CHUNK - 1;
    for (const event of doc.events as unknown[]) {
      const id = (event as { eventId?: unknown } | null)?.eventId;
      if (typeof id === 'string') {
        if (seen.has(id)) continue;
        seen.add(id);
      }
      assembled.push(event);
      assembledRanges.push({ from, to });
    }
  }
  const isPositional = assembled.some((event, index) => {
    const version = effectiveVersion(event, index);
    return version < assembledRanges[index].from || version > assembledRanges[index].to;
  });
  if (isPositional) return assembled;
  return assembled
    .map((event, index) => ({ event, index, version: effectiveVersion(event, index) }))
    .sort((a, b) => a.version - b.version || a.index - b.index)
    .map(({ event }) => event);
}

/**
 * Bug Hunt 6 BH6-13: may a pulled chunk set be treated as the
 * match's authoritative event log? Before BH6-13 ANY non-empty
 * set won the dual-read, so a pull landing mid-push (light
 * document written, only some chunks uploaded) installed the
 * partial log AND converged the puller's fuller local log away
 * via applyRemoteMatchEvents' stale-delete. A set is
 * authoritative only when it is COMPLETE:
 *
 *  (a) its distinct version ranges are continuous from the
 *      first range (v000000) with no gaps, and
 *  (b) when the pushing device stamped the expected chunk
 *      count (EVENT_CHUNK_COUNT_KEY on the light document),
 *      the number of chunk documents present equals it.
 *
 * Documents written before the stamp existed carry no count;
 * for them continuity alone decides (the pre-BH6-13 cloud
 * shape). Malformed documents do not count toward either
 * check — assembly ignores them too.
 */
export function chunkSetIsAuthoritative(
  chunkDocs: Array<Record<string, unknown> | null | undefined>,
  expectedChunkCount?: number,
): boolean {
  const valid = chunkDocs.filter(isAssemblableChunkDoc);
  if (valid.length === 0) return false;
  if (
    typeof expectedChunkCount === 'number' &&
    Number.isFinite(expectedChunkCount) &&
    valid.length !== expectedChunkCount
  ) {
    return false;
  }
  const rangeStarts = [
    ...new Set(valid.map((doc) => (doc.fromVersion as number) - 1)),
  ].sort((a, b) => a - b);
  return rangeStarts.every((start, i) => start === i * EVENTS_PER_CHUNK);
}

/**
 * Bug Hunt 6 BH6-13: the reserved key the pusher stamps into
 * the SERIALIZED light scorecard_data copy (never the local
 * Dexie record — the same discipline as the Wave 3 / BH6-35
 * sharing-field strip): the number of eventChunks documents
 * the complete log consists of, so a puller can tell a
 * complete chunk set from a mid-push partial one. Written with
 * the light document BEFORE the chunks upload.
 */
export const EVENT_CHUNK_COUNT_KEY = '_eventChunkCount';

/** One chunk document a push will write, after byte-splitting
 * (BH6-49): the unit sync_meta checksums and the BH6-12 cloud
 * reconciliation key on — the DOCUMENT id, which for a
 * byte-split range is the range's chunk id for the first part
 * and a zero-padded `${chunkId}_NNN` suffix for later parts
 * (lexicographic order = part order). */
export interface PlannedEventChunk {
  docId: string;
  fromVersion: number;
  toVersion: number;
  events: unknown[];
  checksum: string;
}

/** Serialized byte size of a chunk document as pushEventChunks
 * writes it. updatedAtMs is measured at a fixed 13-digit
 * placeholder so planning is deterministic across pushes (the
 * real stamp is 13 digits too, so measured == written). */
function plannedChunkDocBytes(
  fromVersion: number,
  toVersion: number,
  events: unknown[],
  checksum: string,
): number {
  return utf8ByteLength(
    JSON.stringify({
      fromVersion,
      toVersion,
      events,
      checksum,
      updatedAtMs: 9_999_999_999_999,
    }),
  );
}

/**
 * Bug Hunt 6 BH6-49: plans the chunk documents for a push —
 * splitEventsIntoChunks, then byte-splitting. MAX_CHUNK_BYTES
 * used to be asserted only "by construction" in tests; nothing
 * enforced it at runtime, so a range of fat events (a 20 KB
 * payload per ball is entirely possible with wagon/commentary
 * data) produced a chunk document Firestore rejected with an
 * opaque error that parked the op. The rules validator caps a
 * chunk document at 100 events on the fromVersion/toVersion
 * grid but does NOT inspect each event's version, so an
 * oversized range may be split by event count into several
 * documents sharing the range's grid fields until each fits.
 *
 * Throws when even a SINGLE event exceeds the cap: no
 * grid-valid document could ever carry it, and the caller
 * fails the op before any network write with the reason.
 */
export function planEventChunkWrites(events: unknown[]): PlannedEventChunk[] {
  const planned: PlannedEventChunk[] = [];
  for (const chunk of splitEventsIntoChunks(events)) {
    if (
      plannedChunkDocBytes(
        chunk.fromVersion,
        chunk.toVersion,
        chunk.events,
        chunk.checksum,
      ) <= MAX_CHUNK_BYTES
    ) {
      planned.push({
        docId: chunk.chunkId,
        fromVersion: chunk.fromVersion,
        toVersion: chunk.toVersion,
        events: chunk.events,
        checksum: chunk.checksum,
      });
      continue;
    }
    // Byte-split the range by event count, greedily.
    const partEventsList: unknown[][] = [];
    let current: unknown[] = [];
    for (const event of chunk.events) {
      if (current.length > 0) {
        const candidate = [...current, event];
        if (
          plannedChunkDocBytes(
            chunk.fromVersion,
            chunk.toVersion,
            candidate,
            chunkChecksum(candidate),
          ) > MAX_CHUNK_BYTES
        ) {
          partEventsList.push(current);
          current = [];
        }
      }
      current.push(event);
      const singleBytes = plannedChunkDocBytes(
        chunk.fromVersion,
        chunk.toVersion,
        current,
        chunkChecksum(current),
      );
      if (current.length === 1 && singleBytes > MAX_CHUNK_BYTES) {
        throw new Error(
          `a single event in chunk ${chunk.chunkId} (versions ${chunk.fromVersion}–${chunk.toVersion}) serializes to ${singleBytes} bytes, over the ${MAX_CHUNK_BYTES}-byte chunk document cap; no grid-valid chunk document can carry it`,
        );
      }
    }
    if (current.length > 0) partEventsList.push(current);
    partEventsList.forEach((partEvents, i) => {
      planned.push({
        docId:
          i === 0
            ? chunk.chunkId
            : `${chunk.chunkId}_${String(i + 1).padStart(3, '0')}`,
        fromVersion: chunk.fromVersion,
        toVersion: chunk.toVersion,
        events: partEvents,
        checksum: chunkChecksum(partEvents),
      });
    });
  }
  return planned;
}
