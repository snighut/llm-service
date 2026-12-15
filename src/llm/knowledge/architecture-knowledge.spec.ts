import {
  ArchitectureKnowledge,
  buildEvidence,
  corpusChunks,
  KnowledgeStore,
  sparseVector,
  queryFacets,
} from './architecture-knowledge';

describe('source-backed architecture knowledge', () => {
  const fingerprint = 'qwen:synthetic-model:bm25-v1';
  const hits = (ids: string[]) => ids.map((cardId) => ({ cardId, score: 0.5 }));

  it('seeds deterministic section IDs once and retries an interrupted index without duplicates', async () => {
    const indexed = new Set<string>();
    const store: KnowledgeStore = {
      prepare: jest.fn().mockResolvedValue(undefined),
      count: jest.fn(() => Promise.resolve(indexed.size)),
      upsert: jest.fn((chunks) => {
        chunks.forEach((chunk) => indexed.add(chunk.id));
        return Promise.resolve();
      }),
      search: jest.fn().mockResolvedValue([]),
    };
    const embeddings = {
      embedQuery: jest.fn().mockResolvedValue([1, 0]),
      embedDocuments: jest.fn((texts: string[]) =>
        Promise.resolve(texts.map(() => [1, 0])),
      ),
    };
    const knowledge = new ArchitectureKnowledge(store, embeddings, fingerprint);
    await expect(knowledge.retrieve('query')).rejects.toThrow('not ready');
    await knowledge.initialize();
    expect(indexed.size).toBe(corpusChunks().length);
    expect(new Set(corpusChunks().map((chunk) => chunk.id)).size).toBe(
      corpusChunks().length,
    );
    jest.mocked(store.upsert).mockClear();
    await knowledge.initialize();
    expect(store.upsert).not.toHaveBeenCalled();
    indexed.delete([...indexed][0]);
    await knowledge.initialize();
    expect(indexed.size).toBe(corpusChunks().length);
  });

  it('fails readiness on embedding dimension changes or incomplete persistence', async () => {
    const store: KnowledgeStore = {
      prepare: jest.fn().mockRejectedValue(new Error('dimension mismatch')),
      count: jest.fn().mockResolvedValue(0),
      upsert: jest.fn(),
      search: jest.fn(),
    };
    const embeddings = {
      embedQuery: () => Promise.resolve([1, 0]),
      embedDocuments: () => Promise.resolve([[1]]),
    };
    const knowledge = new ArchitectureKnowledge(store, embeddings, fingerprint);
    await expect(knowledge.initialize()).rejects.toThrow('dimension mismatch');
    expect(knowledge.status.ready).toBe(false);
    jest.mocked(store.prepare).mockResolvedValue(undefined);
    await expect(knowledge.initialize()).rejects.toThrow(
      'Invalid architecture embeddings',
    );
    expect(knowledge.status.ready).toBe(false);
  });

  it('excludes scale-incompatible and unrelated examples and expands causal prerequisites', () => {
    const small = buildEvidence(
      'Small social feed prototype without queues',
      [
        hits([
          'hybrid-feed',
          'pull-feed',
          'durable-publication',
          'social-graph',
        ]),
      ],
      fingerprint,
    );
    const ids = small.citations.map((citation) => citation.patternId);
    expect(ids).toContain('pull-feed');
    expect(ids).toContain('stable-pagination');
    expect(ids).not.toContain('hybrid-feed');
    expect(ids).not.toContain('durable-publication');
    const unrelated = buildEvidence(
      'Inventory checkout',
      [
        hits([
          'hybrid-feed',
          'social-graph',
          'media-origin',
          'durable-publication',
        ]),
      ],
      fingerprint,
    );
    expect(unrelated.citations.map((citation) => citation.patternId)).toEqual([
      'durable-publication',
      'idempotent-consumers',
    ]);
  });

  it('hydrates complete explanatory parents, bounds evidence and rejects unknown/private IDs', () => {
    const evidence = buildEvidence(
      'Large social feed for millions of users',
      [
        hits([
          'hybrid-feed',
          'durable-publication',
          'social-graph',
          'private-upload',
          'unreviewed-pattern',
          'cache-aside',
        ]),
      ],
      fingerprint,
    );
    expect(evidence.context.length).toBeLessThanOrEqual(7200);
    expect(evidence.citations.length).toBeLessThanOrEqual(8);
    expect(evidence.context).toContain('Causal guidance:');
    expect(evidence.context).toContain('Tradeoff:');
    expect(evidence.context).toContain('Avoid:');
    expect(
      evidence.citations.every((citation) =>
        evidence.context.includes(`[${citation.id}]`),
      ),
    ).toBe(true);
    expect(
      evidence.citations.some((citation) =>
        /private|unreviewed/.test(citation.patternId),
      ),
    ).toBe(false);
    expect(evidence.gaps.join(' ')).toContain('not measured causal proof');
  });

  it('reports an evidence gap rather than inventing support and builds bounded lexical vectors', () => {
    const evidence = buildEvidence(
      'Unknown quantum workload',
      [[]],
      fingerprint,
    );
    expect(evidence.citations).toEqual([]);
    expect(evidence.gaps.join(' ')).toContain('No applicable');
    const vector = sparseVector('outbox outbox atomic publication');
    expect(vector.indices).toEqual(
      [...new Set(vector.indices)].sort((a, b) => a - b),
    );
    expect(vector.indices).toHaveLength(3);
    expect(
      vector.values.every((value) => Number.isFinite(value) && value > 0),
    ).toBe(true);
  });

  it('does not fill narrow requests with unrelated top-k guidance', () => {
    const evidence = buildEvidence(
      'A cache outage must not lose saved product records',
      [
        hits([
          'cache-aside',
          'idempotent-consumers',
          'object-authorization',
          'durable-publication',
          'stable-pagination',
          'bounded-recovery',
        ]),
      ],
      fingerprint,
    );
    expect(evidence.citations.map((citation) => citation.patternId)).toEqual([
      'cache-aside',
    ]);
  });

  it('does not present competing pull and hybrid feed strategies as simultaneous anchors', () => {
    const evidence = buildEvidence(
      'create twitter system design',
      [
        hits([
          'hybrid-feed',
          'pull-feed',
          'stable-pagination',
          'social-graph',
          'media-origin',
        ]),
      ],
      fingerprint,
    );
    const ids = evidence.citations.map((citation) => citation.patternId);
    expect(ids).toContain('hybrid-feed');
    expect(ids).not.toContain('pull-feed');
    expect(ids).toContain('media-origin');
    expect(evidence.context.length).toBeLessThanOrEqual(7200);
  });

  it('retrieves keyed cold-miss protection with its cache prerequisite, not unrelated event publication', () => {
    const evidence = buildEvidence(
      'Prevent cache stampede with request coalescing for concurrent cold misses',
      [hits(['request-coalescing', 'cache-aside', 'durable-publication'])],
      fingerprint,
    );
    expect(evidence.citations.map((citation) => citation.patternId)).toEqual([
      'request-coalescing',
      'cache-aside',
    ]);
    expect(evidence.context).toContain('process-local');
    expect(evidence.context).toContain('Write-through');
  });

  it('retrieves domain-specific failure mechanisms without mixing payment, browser and game responsibilities', () => {
    const candidates = hits([
      'provider-idempotency',
      'payment-reconciliation',
      'conditional-inventory',
      'versioned-saves',
      'resumable-assets',
      'worker-rendering',
      'client-reconciliation',
      'entity-interpolation',
    ]);
    const cases = [
      {
        query:
          'Checkout limited stock with a payment timeout, duplicated callbacks and refund cancellation',
        expected: [
          'provider-idempotency',
          'payment-reconciliation',
          'conditional-inventory',
        ],
        forbidden: [
          'client-reconciliation',
          'entity-interpolation',
          'worker-rendering',
        ],
      },
      {
        query:
          'Image editor autosave revision conflict in two tabs, large resumable uploads and undo rendering',
        expected: ['versioned-saves', 'resumable-assets', 'worker-rendering'],
        forbidden: [
          'provider-idempotency',
          'payment-reconciliation',
          'client-reconciliation',
        ],
      },
      {
        query:
          'Multiplayer arena with snapshots, prediction, interpolation and authoritative tick reconciliation',
        expected: ['client-reconciliation', 'entity-interpolation'],
        forbidden: [
          'provider-idempotency',
          'payment-reconciliation',
          'worker-rendering',
        ],
      },
    ];
    for (const test of cases) {
      const evidence = buildEvidence(test.query, [candidates], fingerprint);
      const ids = evidence.citations.map((citation) => citation.patternId);
      expect(ids).toEqual(expect.arrayContaining(test.expected));
      for (const id of test.forbidden) expect(ids).not.toContain(id);
      expect(evidence.context.length).toBeLessThanOrEqual(7200);
    }
  });

  it('keeps image-origin retrieval alongside export-worker recovery instead of an exclusive async facet', () => {
    const facets = queryFacets(
      'Image editor upload and export worker crash recovery',
    );
    expect(facets.join(' ')).toContain('object storage origin CDN');
    expect(facets.join(' ')).toContain('revision version conditional saves');
    expect(facets.join(' ')).toContain('outbox CDC');
    expect(facets.length).toBeLessThanOrEqual(4);
  });

  it('retrieves lifecycle, pinned-job and atomic-effect guidance only for applicable failures', () => {
    const candidates = hits([
      'payment-lifecycle',
      'revision-pinned-jobs',
      'atomic-effect-ledger',
      'provider-idempotency',
      'payment-reconciliation',
      'versioned-saves',
      'client-reconciliation',
      'entity-interpolation',
      'cache-aside',
    ]);
    const cases = [
      {
        query:
          'Checkout cancel races a pending payment requiring refund reconciliation',
        expected: [
          'payment-lifecycle',
          'provider-idempotency',
          'payment-reconciliation',
        ],
        forbidden: ['revision-pinned-jobs', 'atomic-effect-ledger'],
      },
      {
        query:
          'Image editor export worker crash with a durable job pinned to an immutable document revision',
        expected: [
          'revision-pinned-jobs',
          'versioned-saves',
          'object-authorization',
        ],
        forbidden: ['payment-lifecycle', 'atomic-effect-ledger'],
      },
      {
        query:
          'Multiplayer result replay must atomically deduplicate player progression rewards',
        expected: [
          'atomic-effect-ledger',
          'durable-publication',
          'idempotent-consumers',
        ],
        forbidden: ['payment-lifecycle', 'revision-pinned-jobs'],
      },
      {
        query: 'A cache outage must not lose saved product records',
        expected: ['cache-aside'],
        forbidden: [
          'payment-lifecycle',
          'revision-pinned-jobs',
          'atomic-effect-ledger',
        ],
      },
    ];
    for (const test of cases) {
      const evidence = buildEvidence(test.query, [candidates], fingerprint);
      const ids = evidence.citations.map((citation) => citation.patternId);
      expect(ids).toEqual(expect.arrayContaining(test.expected));
      for (const id of test.forbidden) expect(ids).not.toContain(id);
      expect(evidence.context.length).toBeLessThanOrEqual(7200);
    }
  });
});
