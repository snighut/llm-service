import { createHash } from 'node:crypto';
import { QdrantClient, Schemas } from '@qdrant/js-client-rest';
import {
  ARCHITECTURE_PATTERNS,
  ArchitecturePattern,
} from './architecture-corpus';

const digest = (text: string) =>
  createHash('sha256').update(text).digest('hex');
export const CORPUS_VERSION = digest(
  JSON.stringify(ARCHITECTURE_PATTERNS),
).slice(0, 16);
const MAX_CONTEXT = 7200;
const MAX_CARDS = 8;

export interface EvidenceCitation {
  id: string;
  patternId: string;
  title: string;
  url: string;
  section: string;
}

export interface ArchitectureEvidence {
  corpusVersion: string;
  embeddingFingerprint: string;
  strategy: 'dense-sparse-rrf-constraint-diversity';
  citations: EvidenceCitation[];
  gaps: string[];
  context: string;
}

export interface KnowledgeEmbeddings {
  embedQuery(text: string): Promise<number[]>;
  embedDocuments(texts: string[]): Promise<number[][]>;
}

export interface KnowledgeChunk {
  id: string;
  cardId: string;
  text: string;
}

export interface KnowledgeHit {
  cardId: string;
  score: number;
}

export interface KnowledgeStore {
  prepare: (dimensions: number) => Promise<void>;
  count: () => Promise<number>;
  upsert: (chunks: KnowledgeChunk[], vectors: number[][]) => Promise<void>;
  search: (dense: number[], text: string) => Promise<KnowledgeHit[]>;
}

export function terms(text: string): string[] {
  return (
    text
      .toLowerCase()
      .match(/[a-z0-9]+(?:-[a-z0-9]+)*/g)
      ?.filter(
        (word) =>
          word.length > 2 &&
          !new Set([
            'the',
            'and',
            'for',
            'with',
            'this',
            'that',
            'from',
            'design',
            'system',
            'create',
            'build',
            'should',
            'must',
            'have',
            'into',
          ]).has(word),
      ) ?? []
  );
}

export function sparseVector(text: string): {
  indices: number[];
  values: number[];
} {
  const counts = new Map<number, number>();
  const tokens = terms(text);
  for (const token of tokens) {
    const index = createHash('sha256').update(token).digest().readUInt32LE(0);
    counts.set(index, (counts.get(index) ?? 0) + 1);
  }
  const indices = [...counts.keys()].sort((a, b) => a - b);
  return {
    indices,
    values: indices.map((index) => {
      const count = counts.get(index)!;
      return (
        (count * 2.2) / (count + 1.2 * (0.25 + (0.75 * tokens.length) / 120))
      );
    }),
  };
}

function pointId(key: string): string {
  const hex = digest(key);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

export function corpusChunks(): KnowledgeChunk[] {
  return ARCHITECTURE_PATTERNS.flatMap((card) =>
    [
      `Conditions: ${card.conditions}\nMechanism: ${card.mechanism}`,
      `Flow: ${card.flow}\nFailure: ${card.failure}`,
      `Intervention: ${card.intervention}\nTradeoff: ${card.tradeoff}\nCounterexample: ${card.counterexample}`,
    ].map((text, section) => ({
      id: pointId(`${CORPUS_VERSION}:${card.id}:${section}`),
      cardId: card.id,
      text: `${card.title}\nTags: ${card.tags.join(' ')}\n${text}`,
    })),
  );
}

export class QdrantKnowledgeStore implements KnowledgeStore {
  readonly collectionName: string;
  private readonly filter: Schemas['Filter'] = {
    must: [
      { key: 'corpus_version', match: { value: CORPUS_VERSION } },
      { key: 'scope', match: { value: 'public-pattern' } },
      { key: 'review', match: { value: 'source-checked' } },
    ],
  };

  constructor(
    private readonly client: QdrantClient,
    private readonly fingerprint: string,
  ) {
    this.collectionName = `architecture_evidence_v1_${digest(fingerprint).slice(0, 12)}`;
  }

  async prepare(dimensions: number): Promise<void> {
    const collections = await this.client.getCollections();
    if (
      !collections.collections.some((item) => item.name === this.collectionName)
    ) {
      try {
        await this.client.createCollection(this.collectionName, {
          vectors: { dense: { size: dimensions, distance: 'Cosine' } },
          sparse_vectors: { lexical: { modifier: 'idf' } },
        });
      } catch {
        // A concurrent replica may have created it; the read below must validate it.
        await this.client.getCollection(this.collectionName);
      }
    }
    const info = await this.client.getCollection(this.collectionName);
    const vectors = info.config.params.vectors;
    if (
      !vectors ||
      !('dense' in vectors) ||
      vectors.dense?.size !== dimensions ||
      vectors.dense.distance !== 'Cosine' ||
      info.config.params.sparse_vectors?.lexical?.modifier !== 'idf'
    ) {
      throw new Error('Architecture embedding/index configuration mismatch');
    }
  }

  async count(): Promise<number> {
    return (
      await this.client.count(this.collectionName, {
        exact: true,
        filter: this.filter,
      })
    ).count;
  }

  async upsert(chunks: KnowledgeChunk[], vectors: number[][]): Promise<void> {
    await this.client.upsert(this.collectionName, {
      wait: true,
      points: chunks.map((chunk, index) => ({
        id: chunk.id,
        vector: { dense: vectors[index], lexical: sparseVector(chunk.text) },
        payload: {
          card_id: chunk.cardId,
          page_content: chunk.text,
          corpus_version: CORPUS_VERSION,
          embedding_fingerprint: this.fingerprint,
          scope: 'public-pattern',
          review: 'source-checked',
          parent_id: chunk.cardId,
          source:
            ARCHITECTURE_PATTERNS.find((card) => card.id === chunk.cardId)
              ?.source ?? {},
        },
      })),
    });
  }

  async search(dense: number[], text: string): Promise<KnowledgeHit[]> {
    const result = await this.client.query(this.collectionName, {
      prefetch: [
        { query: dense, using: 'dense', filter: this.filter, limit: 18 },
        {
          query: sparseVector(text),
          using: 'lexical',
          filter: this.filter,
          limit: 18,
        },
      ],
      query: { fusion: 'rrf' },
      filter: this.filter,
      limit: 18,
      with_payload: ['card_id'],
    });
    return result.points.flatMap((point) =>
      typeof point.payload?.card_id === 'string'
        ? [{ cardId: point.payload.card_id, score: point.score }]
        : [],
    );
  }
}

function workload(query: string): ArchitecturePattern['scale'] {
  if (
    /\b(small|prototype|mvp|single[- ]server|hundred|low[- ]traffic)\b/i.test(
      query,
    )
  )
    return 'small';
  if (
    /\b(millions?|billions?|large[- ]scale|high[- ]traffic|high[- ]degree|celebrity)\b/i.test(
      query,
    )
  )
    return 'large';
  return 'any';
}

export function queryFacets(query: string): string[] {
  const facets = [query.slice(0, 4000)];
  if (/\b(checkout|payments?|refunds?|inventory|stock)\b/i.test(query)) {
    facets.push(
      'conditional inventory reservation stock concurrency payment idempotency uncertain timeout webhook callback ordering reconciliation refund cancellation',
    );
  }
  if (
    /\b(editor|autosave|layers|undo|canvas|conflicting saves)\b/i.test(query)
  ) {
    facets.push(
      'editor document revision version conditional saves conflict tabs undo bitmap offscreen worker rendering resumable multipart assets export',
    );
  }
  if (/\b(multiplayer|gaming|arena|matchmaking|game)\b/i.test(query)) {
    facets.push(
      'authoritative multiplayer game simulation tick snapshots prediction reconciliation interpolation reconnect idempotent progression result publication',
    );
  }
  if (/\b(twitter|instagram|social|feed|timeline|follow)/i.test(query)) {
    facets.push(
      'follower following graph home feed timeline read hydration pagination high-follower fanout',
    );
  }
  if (/\b(event|async|queue|worker|notification|payment|order)/i.test(query)) {
    facets.push(
      'atomic durable event publication outbox CDC idempotent retry worker backpressure',
    );
  }
  if (/\b(media|image|video|upload)/i.test(query)) {
    facets.push('authorized upload object storage origin CDN media processing');
  }
  return facets.slice(0, 4);
}

export function buildEvidence(
  query: string,
  hitLists: KnowledgeHit[][],
  fingerprint: string,
): ArchitectureEvidence {
  const scale = workload(query);
  const queryTerms = new Set(terms(queryFacets(query).join(' ')));
  const scores = new Map<string, number>();
  for (const hits of hitLists) {
    const seen = new Set<string>();
    hits.forEach((hit, rank) => {
      if (!seen.has(hit.cardId)) {
        scores.set(hit.cardId, (scores.get(hit.cardId) ?? 0) + 1 / (20 + rank));
        seen.add(hit.cardId);
      }
    });
  }
  const allowed = ARCHITECTURE_PATTERNS.filter((card) => {
    if (
      [
        'provider-idempotency',
        'payment-reconciliation',
        'payment-lifecycle',
      ].includes(card.id) &&
      !/\b(payments?|checkout|billing|refunds?|charg\w*|webhooks?|callbacks?)\b/i.test(
        query,
      )
    )
      return false;
    if (
      card.id === 'revision-pinned-jobs' &&
      !/\b(exports?|pinned|immutable|leased?|jobs?)\b/i.test(query)
    )
      return false;
    if (
      card.id === 'atomic-effect-ledger' &&
      !/\b(rewards?|progression|ledger|loyalty|result replay|replayed results?)\b/i.test(
        query,
      )
    )
      return false;
    if (
      card.id === 'conditional-inventory' &&
      !/\b(inventory|stock|reservations?|checkout|overselling)\b/i.test(query)
    )
      return false;
    if (
      ['client-reconciliation', 'entity-interpolation'].includes(card.id) &&
      !/\b(multiplayer|gaming|arena|matchmaking|game)\b/i.test(query)
    )
      return false;
    if (
      card.id === 'worker-rendering' &&
      !/\b(editor|canvas|offscreen|images?|bitmaps?|render\w*)\b/i.test(query)
    )
      return false;
    if (
      ['social-graph', 'pull-feed', 'hybrid-feed'].includes(card.id) &&
      !/\b(twitter|instagram|social|feed|timeline|follow)/i.test(query)
    )
      return false;
    if (
      card.id === 'media-origin' &&
      !/\b(media|images?|video|uploads?|instagram|twitter)/i.test(query)
    )
      return false;
    if (scale !== 'any' && card.scale !== 'any' && card.scale !== scale)
      return false;
    if (
      /\b(no|without)\s+(queues?|brokers?|async|asynchronous)\b/i.test(query) &&
      ['hybrid-feed', 'durable-publication', 'idempotent-consumers'].includes(
        card.id,
      )
    )
      return false;
    return true;
  });
  const allRanked = allowed
    .filter((card) => scores.has(card.id))
    .map((card) => ({
      card,
      score:
        scores.get(card.id)! +
        card.tags.filter((tag) => queryTerms.has(tag)).length * 0.035,
    }))
    .sort((a, b) => b.score - a.score || a.card.id.localeCompare(b.card.id));
  const feedStrategies = new Set(['pull-feed', 'hybrid-feed']);
  const preferredFeed = allRanked.find(({ card }) =>
    feedStrategies.has(card.id),
  )?.card.id;
  const ranked = allRanked.filter(
    ({ card }) => !feedStrategies.has(card.id) || card.id === preferredFeed,
  );
  const selected: ArchitecturePattern[] = [];
  const add = (card: ArchitecturePattern) => {
    if (
      selected.length < MAX_CARDS &&
      !selected.some((item) => item.id === card.id)
    )
      selected.push(card);
  };
  // Penalize overlapping tag sets, reserving room for causal prerequisites.
  const broadTags = new Set([
    'read',
    'write',
    'recovery',
    'security',
    'persistence',
    'latency',
  ]);
  const matching = ranked.filter(({ card }) =>
    card.tags.some((tag) => !broadTags.has(tag) && queryTerms.has(tag)),
  );
  const candidates = matching.length ? matching : ranked.slice(0, 1);
  while (selected.length < 4 && candidates.length) {
    const adjusted = (candidate: (typeof ranked)[number]) =>
      candidate.score -
      Math.max(
        0,
        ...selected.map((card) => {
          const shared = candidate.card.tags.filter((tag) =>
            card.tags.includes(tag),
          ).length;
          return (
            (shared / new Set([...candidate.card.tags, ...card.tags]).size) *
            0.06
          );
        }),
      );
    candidates.sort(
      (a, b) => adjusted(b) - adjusted(a) || a.card.id.localeCompare(b.card.id),
    );
    add(candidates.shift()!.card);
  }
  for (const card of [...selected]) {
    for (const dependency of card.dependencies) {
      const related = allowed.find((item) => item.id === dependency);
      if (related) add(related);
    }
  }
  const citations: EvidenceCitation[] = [];
  const sections: string[] = [];
  const gaps: string[] = [];
  for (const card of selected) {
    const id = `K:${card.id}`;
    const section = `[${id}] ${card.title}\nApplies when: ${card.conditions}\nMechanism: ${card.mechanism}\nFlow: ${card.flow}\nCausal guidance: ${card.failure} Intervention: ${card.intervention}\nTradeoff: ${card.tradeoff}\nAvoid: ${card.counterexample}`;
    if (sections.join('\n\n').length + section.length + 2 > MAX_CONTEXT) {
      gaps.push(
        `Context budget excluded ${id}; do not assume its prerequisites are satisfied.`,
      );
      continue;
    }
    sections.push(section);
    citations.push({
      id,
      patternId: card.id,
      title: card.title,
      url: card.source.url,
      section: card.source.section,
    });
  }
  const included = new Set(citations.map((citation) => citation.patternId));
  for (const card of selected.filter((item) => included.has(item.id))) {
    for (const dependency of card.dependencies) {
      if (!included.has(dependency))
        gaps.push(
          `Review prerequisite K:${dependency} for K:${card.id}; not supplied in this bounded bundle.`,
        );
    }
  }
  if (scale === 'any')
    gaps.push(
      'Workload scale is unspecified; choose a minimal baseline and state scaling alternatives conditionally.',
    );
  if (!citations.length)
    gaps.push(
      'No applicable source-backed pattern was retrieved; do not fabricate citations.',
    );
  gaps.push(
    'Guidance is not measured causal proof or a complete system design; validate concrete paths independently.',
  );
  return {
    corpusVersion: CORPUS_VERSION,
    embeddingFingerprint: fingerprint,
    strategy: 'dense-sparse-rrf-constraint-diversity',
    citations,
    gaps,
    context: sections.join('\n\n'),
  };
}

export class ArchitectureKnowledge {
  private ready = false;
  constructor(
    private readonly store: KnowledgeStore,
    private readonly embeddings: KnowledgeEmbeddings,
    readonly fingerprint: string,
  ) {}

  get status() {
    return {
      ready: this.ready,
      corpusVersion: CORPUS_VERSION,
      patternCount: ARCHITECTURE_PATTERNS.length,
      strategy: 'dense-sparse-rrf-constraint-diversity',
      embeddingFingerprint: this.fingerprint,
    };
  }

  async initialize(): Promise<void> {
    this.ready = false;
    const probe = await this.embeddings.embedQuery(
      'architecture index dimension check',
    );
    this.validateVectors([probe], 1, probe.length);
    await this.store.prepare(probe.length);
    const chunks = corpusChunks();
    if ((await this.store.count()) !== chunks.length) {
      for (let offset = 0; offset < chunks.length; offset += 6) {
        const batch = chunks.slice(offset, offset + 6);
        const vectors = await this.embeddings.embedDocuments(
          batch.map((chunk) => chunk.text),
        );
        this.validateVectors(vectors, batch.length, probe.length);
        await this.store.upsert(batch, vectors);
      }
    }
    if ((await this.store.count()) !== chunks.length)
      throw new Error('Architecture corpus indexing is incomplete');
    this.ready = true;
  }

  async retrieve(
    query: string,
    signal?: AbortSignal,
  ): Promise<ArchitectureEvidence> {
    if (!this.ready) throw new Error('Architecture retrieval is not ready');
    const facets = queryFacets(query);
    const hits: KnowledgeHit[][] = [];
    for (const facet of facets) {
      signal?.throwIfAborted();
      const vector = await this.embeddings.embedQuery(facet);
      hits.push(await this.store.search(vector, facet));
    }
    signal?.throwIfAborted();
    return buildEvidence(query, hits, this.fingerprint);
  }

  private validateVectors(
    vectors: number[][],
    count: number,
    dimensions: number,
  ) {
    if (
      !dimensions ||
      vectors.length !== count ||
      vectors.some(
        (vector) =>
          vector.length !== dimensions ||
          vector.some((value) => !Number.isFinite(value)),
      )
    )
      throw new Error('Invalid architecture embeddings');
  }
}
