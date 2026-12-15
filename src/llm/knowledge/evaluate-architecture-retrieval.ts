import { QdrantClient } from '@qdrant/js-client-rest';
import { createEmbeddings } from '../provider';
import {
  ArchitectureKnowledge,
  QdrantKnowledgeStore,
} from './architecture-knowledge';

// Retrieval regression cases, not generation answers or reference graphs.
const cases = [
  {
    id: 'commit-notification-gap',
    query:
      'An e-commerce order commits but its downstream webhook never arrives after a crash.',
    expected: ['durable-publication', 'idempotent-consumers'],
  },
  {
    id: 'cache-loss',
    query:
      'A cache outage must not make previously saved product records disappear.',
    expected: ['cache-aside'],
    forbidden: [
      'durable-publication',
      'idempotent-consumers',
      'object-authorization',
    ],
  },
  {
    id: 'redelivered-side-effect',
    query:
      'A notification worker charges the same request twice when it is redelivered.',
    expected: ['idempotent-consumers'],
  },
  {
    id: 'ordered-audit-log',
    query:
      'Paginate an audit log by timestamp with ties without expensive skipped rows.',
    expected: ['stable-pagination'],
  },
  {
    id: 'tenant-isolation',
    query: 'A tenant must never read another tenant report by guessing its ID.',
    expected: ['object-authorization'],
  },
  {
    id: 'asset-origin',
    query:
      'Our photo upload service needs a correct CDN origin for approved images.',
    expected: ['media-origin'],
  },
  {
    id: 'small-feed',
    query: 'A small follower feed prototype without queues.',
    expected: ['pull-feed', 'social-graph', 'stable-pagination'],
    forbidden: ['hybrid-feed', 'durable-publication'],
  },
  {
    id: 'skewed-feed',
    query:
      'An Instagram-style feed for millions of users has celebrity accounts.',
    expected: ['hybrid-feed', 'social-graph'],
    forbidden: ['pull-feed'],
  },
  {
    id: 'uncertain-checkout',
    query:
      'Checkout for limited stock needs conditional inventory reservations, a stable payment idempotency key after an uncertain timeout, verified unordered webhooks, and reconciliation.',
    expected: [
      'conditional-inventory',
      'provider-idempotency',
      'payment-reconciliation',
    ],
    forbidden: [
      'client-reconciliation',
      'entity-interpolation',
      'worker-rendering',
    ],
  },
  {
    id: 'editor-conflict-and-upload',
    query:
      'A private image editor needs revision checked autosave across two tabs, conflict recovery, resumable multipart asset uploads, and bounded offscreen worker rendering of large images.',
    expected: ['versioned-saves', 'resumable-assets', 'worker-rendering'],
    forbidden: [
      'provider-idempotency',
      'payment-reconciliation',
      'entity-interpolation',
    ],
  },
  {
    id: 'cancel-payment-race',
    query:
      'A checkout cancel request races a pending payment and delayed provider success. Decide when cancellation is legal, when refund compensation is needed, and how the unknown outcome recovers.',
    expected: [
      'payment-lifecycle',
      'provider-idempotency',
      'payment-reconciliation',
    ],
    forbidden: ['atomic-effect-ledger', 'revision-pinned-jobs'],
  },
  {
    id: 'pinned-export-recovery',
    query:
      'An image editor export worker crashes after writing output. Retry the durable job at its pinned revision without allowing a stale leased attempt to overwrite the winning result.',
    expected: ['revision-pinned-jobs', 'versioned-saves'],
    forbidden: ['payment-lifecycle', 'atomic-effect-ledger'],
  },
  {
    id: 'duplicate-result-rewards',
    query:
      'An authoritative multiplayer match result is replayed after a reward consumer crash. Commit a unique effect ledger and player progression together so duplicate results cannot award rewards twice.',
    expected: [
      'atomic-effect-ledger',
      'durable-publication',
      'idempotent-consumers',
    ],
    forbidden: ['payment-lifecycle', 'revision-pinned-jobs'],
  },
  {
    id: 'game-responsiveness',
    query:
      'An authoritative multiplayer arena game needs client prediction, acknowledged input reconciliation, independent simulation ticks, bounded snapshots, and remote entity interpolation.',
    expected: ['client-reconciliation', 'entity-interpolation'],
    forbidden: [
      'provider-idempotency',
      'payment-reconciliation',
      'worker-rendering',
    ],
  },
];

async function evaluate() {
  const model = process.env.QWEN_EMBEDDING_MODEL || 'qwen3-embedding-0.6b';
  const fingerprint = `qwen:${model}:bm25-hash-v1`;
  const client = new QdrantClient({
    url: process.env.QDRANT_URL,
    apiKey: process.env.QDRANT_API_KEY,
  });
  const embeddings = createEmbeddings('qwen', {
    timeout: 15_000,
    maxRetries: 0,
  });
  const store = new QdrantKnowledgeStore(client, fingerprint);
  const knowledge = new ArchitectureKnowledge(store, embeddings, fingerprint);
  await knowledge.initialize();
  const results: Array<Record<string, unknown>> = [];
  let failures = 0;
  for (const test of cases) {
    const evidence = await knowledge.retrieve(test.query);
    const ids = evidence.citations.map((citation) => citation.patternId);
    const missing = test.expected.filter((id) => !ids.includes(id));
    const forbidden = test.forbidden?.filter((id) => ids.includes(id)) ?? [];
    if (missing.length || forbidden.length) failures++;
    results.push({
      id: test.id,
      retrieved: ids,
      expected: test.expected,
      missing,
      forbidden,
      contextCharacters: evidence.context.length,
    });
  }
  console.log(
    JSON.stringify({
      ...knowledge.status,
      cases: cases.length,
      passed: cases.length - failures,
      results,
      limitation:
        'Tests retrieval relevance and constraints, not generated-design quality or measured causal effects.',
    }),
  );
  if (failures) process.exitCode = 1;
}

if (require.main === module) {
  void evaluate().catch(() => {
    console.error(
      'Architecture retrieval evaluation failed; inspect readiness without exposing SDK errors',
    );
    process.exitCode = 1;
  });
}
