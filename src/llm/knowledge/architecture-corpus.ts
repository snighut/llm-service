export interface ArchitecturePattern {
  id: string;
  title: string;
  tags: string[];
  scale: 'any' | 'small' | 'large';
  conditions: string;
  mechanism: string;
  flow: string;
  failure: string;
  intervention: string;
  tradeoff: string;
  counterexample: string;
  dependencies: string[];
  source: { title: string; url: string; section: string };
}

const outbox = {
  title: 'AWS Prescriptive Guidance: Transactional outbox',
  url: 'https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html',
  section: 'Intent; issues and considerations',
};
const cache = {
  title: 'Azure Architecture Center: Cache-Aside',
  url: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/cache-aside',
  section: 'Solution; issues and considerations',
};
const feed = {
  title: 'System Design Primer: Timeline design',
  url: 'https://github.com/donnemartin/system-design-primer/blob/master/solutions/system_design/twitter/README.md',
  section:
    'Posting and home-timeline tradeoffs; illustrative, not current product internals',
};
const social = {
  title: 'AWS DynamoDB: Social network schema design',
  url: 'https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/data-modeling-schema-social-network.html',
  section: 'Access patterns and schema evolution',
};
const pagination = {
  title: 'PostgreSQL 17: LIMIT and OFFSET',
  url: 'https://www.postgresql.org/docs/17/queries-limit.html',
  section: 'Unique ordering and offset cost',
};
const retries = {
  title: 'Amazon Builders Library: Timeouts, retries, and backoff with jitter',
  url: 'https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/',
  section: 'Retries, side effects, overload and jitter',
};

// Original mechanism summaries, not copied diagrams or claims of measured causality.
export const ARCHITECTURE_PATTERNS: readonly ArchitecturePattern[] = [
  {
    id: 'durable-publication',
    title: 'Atomic business writes and durable event publication',
    tags: [
      'events',
      'outbox',
      'cdc',
      'transactions',
      'queue',
      'async',
      'write',
    ],
    scale: 'any',
    conditions:
      'A committed business write must reliably trigger downstream asynchronous work.',
    mechanism:
      'Commit the business record and an outbox record atomically; a relay or CDC publishes committed events. Use stable event IDs.',
    flow: 'Writer -> authoritative database (business row + outbox transaction); relay -> database (read committed outbox) or database -> CDC; relay/CDC -> broker; broker -> consumers.',
    failure:
      'Independent database and broker writes can leave a committed record without its event, or publish an event for an aborted write.',
    intervention:
      'Use a transactional outbox, CDC, or a justified durable event log as the source of truth.',
    tradeoff:
      'Relays add operational work and eventual delivery; duplicate publication still requires idempotent consumers.',
    counterexample:
      'A service -> database edge plus service -> broker edge alone does not establish atomic publication.',
    dependencies: ['idempotent-consumers'],
    source: outbox,
  },
  {
    id: 'idempotent-consumers',
    title: 'Retryable consumers with duplicate protection',
    tags: [
      'events',
      'retry',
      'deduplication',
      'idempotent',
      'worker',
      'dlq',
      'notifications',
    ],
    scale: 'any',
    conditions:
      'Events or requests can be retried after timeouts, redelivery or worker failure.',
    mechanism:
      'Use a stable event/operation key and an atomic uniqueness check with the state change; acknowledge only after commit. Bound retries and isolate poison events.',
    flow: 'Broker -> worker -> durable deduplication/state transaction; failed attempts -> bounded backoff -> retry or dead-letter triage.',
    failure:
      'A crash after applying a side effect but before acknowledgment can cause that side effect to repeat.',
    intervention:
      'Make side effects idempotent; use backoff with jitter and a defined dead-letter recovery process.',
    tradeoff:
      'Deduplication retention must cover the replay horizon; an external side effect may need its own idempotency key.',
    counterexample:
      'Naming a worker idempotent, or adding duplicate fallback workers, does not define duplicate protection.',
    dependencies: [],
    source: retries,
  },
  {
    id: 'cache-aside',
    title: 'Cache-aside reads with authoritative fallback',
    tags: ['read', 'cache', 'redis', 'latency', 'hot', 'recovery'],
    scale: 'any',
    conditions:
      'Repeated reads benefit from caching, but durable state remains authoritative elsewhere.',
    mechanism:
      'The read service checks cache, loads the authoritative store on a miss, and populates cache. Define TTL, invalidation and bounded miss concurrency.',
    flow: 'Read service -> cache (lookup); read service -> owning service/database (miss); read service -> cache (populate/invalidate).',
    failure:
      'Stale cache entries can survive writes, and simultaneous misses can overload the database.',
    intervention:
      'Use explicit invalidation/versioning and TTL; coalesce concurrent misses and permit controlled degraded reads.',
    tradeoff:
      'Extra read-path logic and eventual cache consistency; caching is not automatically suitable for strict freshness.',
    counterexample:
      'A cache node with no miss path is not a complete read strategy; cache loss must not lose business records.',
    dependencies: [],
    source: cache,
  },
  {
    id: 'stable-pagination',
    title: 'Stable bounded pagination with a unique ordering',
    tags: ['read', 'cursor', 'pagination', 'timeline', 'ordering', 'keyset'],
    scale: 'any',
    conditions:
      'A changing ordered dataset must be read in bounded pages without ambiguous ties.',
    mechanism:
      'Use a deterministic unique order, such as (createdAt, postId), and a matching keyset predicate/index. Define the cursor boundary and concurrent-update semantics.',
    flow: 'Client cursor -> read service -> indexed ordered query with limit -> visible results and next cursor.',
    failure:
      'Non-unique ordering can skip or repeat tied rows; large offsets require computing and discarding earlier rows.',
    intervention:
      'Include a unique tie-breaker and use keyset pagination where its access pattern fits.',
    tradeoff:
      'Keyset paging does not provide arbitrary page-number jumps; it does not itself create a consistent snapshot.',
    counterexample:
      'Storing an opaque cursor in Redis does not establish stable ordering.',
    dependencies: [],
    source: pagination,
  },
  {
    id: 'social-graph',
    title: 'Persisted following and reverse-follower access paths',
    tags: ['social', 'follow', 'followers', 'graph', 'timeline', 'persistence'],
    scale: 'any',
    conditions:
      'A follower-based product needs both following lookup for reads and reverse follower enumeration for delivery.',
    mechanism:
      'Persist unique (followerId, followedId) edges and support both access directions with suitable indexes or materialized adjacency. Authorize changes.',
    flow: 'Follow service -> authoritative relationship store (follow/unfollow); timeline/fanout -> graph service (following or paginated followers).',
    failure:
      'An index supporting only following lookup cannot efficiently enumerate a popular author’s followers.',
    intervention:
      'Choose explicit forward/reverse access paths; invalidate derived feeds after unfollows and enforce current visibility.',
    tradeoff:
      'Duplicated adjacency increases write/repair work; a graph database is not mandatory for simple adjacency lookups.',
    counterexample:
      'Do not expire durable follow relationships merely because a feed cache uses TTL.',
    dependencies: [],
    source: social,
  },
  {
    id: 'pull-feed',
    title: 'Pull-on-read feed for a small workload',
    tags: ['social', 'timeline', 'feed', 'pull', 'prototype', 'small'],
    scale: 'small',
    conditions:
      'A small workload has bounded following counts and can afford indexed read-time merging.',
    mechanism:
      'Read followed authors, query their authoritative posts in a bounded unique order, apply visibility/block checks, hydrate and return a cursor.',
    flow: 'Timeline service -> graph owner (following); timeline -> post owner/store (ordered visible posts); timeline -> client (page/cursor).',
    failure:
      'Read cost grows with followed authors and merge candidates; unbounded scans increase latency.',
    intervention:
      'Bound candidate reads and measure latency; introduce materialized or hybrid feeds only when the workload justifies them.',
    tradeoff:
      'Simpler writes and fewer async components, but more read-time work.',
    counterexample:
      'A small prototype does not automatically require Kafka, fanout workers or a materialized home-feed cache.',
    dependencies: ['social-graph', 'stable-pagination'],
    source: feed,
  },
  {
    id: 'hybrid-feed',
    title: 'Bounded materialized feeds with high-degree-author fallback',
    tags: [
      'social',
      'timeline',
      'feed',
      'fanout',
      'celebrity',
      'high-follower',
      'twitter',
      'instagram',
    ],
    scale: 'large',
    conditions:
      'Read-heavy follower feeds have skewed follower counts and expensive push-to-every-follower writes.',
    mechanism:
      'Materialize bounded post-ID feeds for ordinary authors; pull/merge high-degree authors on read. Hydrate from authoritative posts and enforce visibility before returning.',
    flow: 'Broker -> fanout workers (committed post event); workers -> graph owner (enumerate followers); workers -> feed cache (bounded ID writes); timeline -> cache (read IDs); timeline -> post owner/store (hydrate/high-degree merge).',
    failure:
      'Large follower counts amplify writes and queue lag; copied post bodies and stale feeds can retain deleted or now-private content.',
    intervention:
      'Bound fanout batches/concurrency and retained IDs; choose the push/pull crossover from measurements; invalidate on delete/unfollow.',
    tradeoff:
      'Less high-degree write amplification, but read-time merging, eventual feeds and more recovery logic.',
    counterexample:
      'A hard follower-count cap is not a hybrid strategy, and a queue alone does not implement timeline delivery.',
    dependencies: [
      'social-graph',
      'durable-publication',
      'idempotent-consumers',
      'stable-pagination',
    ],
    source: feed,
  },
  {
    id: 'media-origin',
    title: 'Authorized object uploads and CDN delivery',
    tags: [
      'media',
      'image',
      'video',
      'upload',
      'cdn',
      'object',
      'instagram',
      'twitter',
    ],
    scale: 'any',
    conditions:
      'Users upload media that must be authorized, processed when needed and delivered efficiently.',
    mechanism:
      'An authorized service grants a scoped upload; object storage holds assets. Scan/transcode before publishing approved object references; apply access policy to delivery.',
    flow: 'Client -> object storage (scoped upload); storage -> media worker (object event); worker -> storage (approved assets); CDN -> object storage (origin fetch); storage -> CDN (origin response); CDN -> client (asset).',
    failure:
      'Publishing unapproved assets or broadly reusable upload grants can bypass content/access policy.',
    intervention:
      'Bound grants by object, operation and expiry; separate upload, processing and delivery responsibilities.',
    tradeoff:
      'Processing adds delay; cached private/deleted media needs explicit authorization, expiry and invalidation.',
    counterexample:
      'A CDN is not a business-event consumer, and a post metadata database is not automatically a media origin.',
    dependencies: ['object-authorization'],
    source: {
      title: 'Amazon CloudFront Developer Guide',
      url: 'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Introduction.html',
      section: 'Origins, edge caches and viewer delivery',
    },
  },
  {
    id: 'object-authorization',
    title: 'Object-level authorization at read and mutation boundaries',
    tags: [
      'security',
      'authorization',
      'visibility',
      'private',
      'auth',
      'tenant',
    ],
    scale: 'any',
    conditions:
      'Authenticated callers can reference resources owned by other users or tenants.',
    mechanism:
      'Validate identity and check permission for the specific resource and operation. Apply visibility/block/tenant restrictions before hydration or delivery.',
    flow: 'Authenticated request -> resource-owning service -> object permission check -> scoped store/cache access.',
    failure:
      'A valid token does not imply access to every object identified by an ID.',
    intervention:
      'Enforce authorization consistently on direct reads, derived views, uploads and mutations.',
    tradeoff:
      'Caching authorization decisions requires careful scope, expiry and revocation semantics.',
    counterexample:
      'A gateway JWT check alone does not protect private posts served by a downstream timeline or CDN.',
    dependencies: [],
    source: {
      title: 'OWASP API Security: Broken Object Level Authorization',
      url: 'https://owasp.org/API-Security/editions/2023/en/0xa1-broken-object-level-authorization/',
      section: 'Prevention and object authorization',
    },
  },
  {
    id: 'projection-hydration',
    title: 'Disposable query projections and authoritative hydration',
    tags: [
      'projection',
      'hydration',
      'materialized',
      'derived',
      'search',
      'ids',
    ],
    scale: 'any',
    conditions:
      'A read model stores derived IDs or denormalized results rather than the complete authoritative record.',
    mechanism:
      'Maintain projections from committed changes. Read bounded candidates, then fetch current authoritative records and apply current access/deletion rules before returning them.',
    flow: 'Committed source changes -> projection maintainer -> derived read model; query service -> projection (IDs); query service -> owning service/store (hydrate and filter).',
    failure:
      'An ID-only projection cannot return complete records; stale projections can retain removed or no-longer-visible candidates.',
    intervention:
      'Make query-to-authority hydration explicit, rebuild projections from durable sources, and define invalidation and lag behavior.',
    tradeoff:
      'Faster candidate selection adds update/rebuild work and eventual consistency; hydration adds a bounded authoritative read.',
    counterexample:
      'A cache/index node and a hydration claim in prose do not implement a missing read edge.',
    dependencies: ['object-authorization'],
    source: {
      title: 'Azure Architecture Center: Materialized View',
      url: 'https://learn.microsoft.com/en-us/azure/architecture/patterns/materialized-view',
      section:
        'Disposable read models, maintenance and source-store consistency',
    },
  },
  {
    id: 'query-shaped-indexes',
    title: 'Indexes designed for actual predicates and ordering',
    tags: ['index', 'indexes', 'sql', 'postgresql', 'predicate', 'btree'],
    scale: 'any',
    conditions:
      'A relational read path repeatedly filters and orders data by multiple keys.',
    mechanism:
      'Choose a multicolumn index whose leading keys match selective equality predicates and whose following keys support the required range/order. Validate the actual plan and write cost.',
    flow: 'Owning read service -> bounded predicate/order query -> matching database index -> requested rows.',
    failure:
      'An index with the wrong leading columns can still scan too much data; adding indexes increases write and storage costs.',
    intervention:
      'Design from access patterns, inspect query plans and realistic data distributions, and retain only justified indexes.',
    tradeoff:
      'One index rarely optimizes every access pattern; reverse lookups may require a separate index.',
    counterexample:
      'Saying use PostgreSQL or add an index does not specify the keys needed for a particular lookup.',
    dependencies: [],
    source: {
      title: 'PostgreSQL 17: Multicolumn Indexes',
      url: 'https://www.postgresql.org/docs/17/indexes-multicolumn.html',
      section: 'Leading-column constraints and index selection',
    },
  },
  {
    id: 'request-coalescing',
    title: 'Keyed in-flight request coalescing for cold misses',
    tags: ['singleflight', 'coalescing', 'stampede', 'cold', 'misses'],
    scale: 'any',
    conditions:
      'Concurrent callers can request the same expensive uncached value.',
    mechanism:
      'Use a key-scoped in-flight operation so concurrent callers share its result. Bound waiters and downstream concurrency; account separately for callers in other processes.',
    flow: 'Concurrent same-key misses -> in-flight coordinator -> one loader -> authoritative store; completed result -> waiting callers and cache.',
    failure:
      'Cache-aside alone permits every cold miss to hit the database; a process-local coordinator does not deduplicate across replicas.',
    intervention:
      'Coalesce same-key work, use deadlines and bounded concurrency, and choose cross-replica coordination only when justified.',
    tradeoff:
      'Callers share loader latency/errors; different keys still require an overall load budget.',
    counterexample:
      'Write-through caching and TTLs alone do not suppress concurrent cold reads.',
    dependencies: ['cache-aside'],
    source: {
      title: 'Go x/sync/singleflight documentation',
      url: 'https://pkg.go.dev/golang.org/x/sync/singleflight',
      section: 'Group.Do keyed duplicate-call suppression',
    },
  },
  {
    id: 'overload-admission',
    title: 'Admission control and graceful degradation under overload',
    tags: ['overload', 'admission', 'shedding', 'saturation', 'degradation'],
    scale: 'any',
    conditions:
      'Incoming work can exceed the capacity of a service or its dependencies.',
    mechanism:
      'Limit admitted work using observed resource pressure and deadlines; reject excess work early or serve a documented cheaper response. Keep queues and retries bounded.',
    flow: 'Incoming request -> admission/deadline check -> bounded execution; excess load -> explicit rejection or controlled degradation.',
    failure:
      'Unbounded waiting and retry amplification consume resources without increasing completed useful work.',
    intervention:
      'Measure saturation and useful throughput, apply load shedding, and test recovery rather than assuming autoscaling is instantaneous.',
    tradeoff:
      'Some callers receive rejection, reduced freshness or reduced quality to protect the remaining service.',
    counterexample:
      'More replicas and a monitoring box alone do not define overload behavior.',
    dependencies: [],
    source: {
      title: 'Google SRE: Handling Overload',
      url: 'https://sre.google/sre-book/handling-overload/',
      section: 'Graceful degradation and load shedding',
    },
  },
  {
    id: 'bounded-recovery',
    title: 'Bounded retries, backpressure and operational evidence',
    tags: [
      'reliability',
      'backpressure',
      'queue',
      'lag',
      'timeout',
      'overload',
      'monitoring',
    ],
    scale: 'any',
    conditions:
      'Slow downstream dependencies can exhaust callers or accumulate unbounded asynchronous work.',
    mechanism:
      'Set per-call deadlines, bounded concurrency and retry budgets. Observe latency/errors, queue age/lag and saturation; define shedding and recovery.',
    flow: 'Caller -> bounded dependency call; failures -> limited jittered retry; sustained overload -> reject/degrade or delay within a bounded queue.',
    failure:
      'Retry multiplication and unbounded queues can turn a partial failure into a wider overload.',
    intervention:
      'Retry only appropriate transient failures with jitter and idempotency; cap outstanding work and expose operational signals.',
    tradeoff:
      'Shedding/degradation reduces availability or freshness; tune limits against observed workload rather than invented SLAs.',
    counterexample:
      'An extra monitoring box or unlimited retries is not a recovery strategy.',
    dependencies: ['idempotent-consumers'],
    source: retries,
  },
];
