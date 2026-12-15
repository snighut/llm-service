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
    id: 'conditional-inventory',
    title: 'Atomic conditional stock changes under concurrent checkout',
    tags: ['inventory', 'stock', 'checkout', 'reservation', 'overselling'],
    scale: 'any',
    conditions: 'Several buyers can compete for the same remaining inventory.',
    mechanism:
      'Make availability checking and reservation one atomic conditional write or locked transaction. Require sufficient stock and check affected rows; retain reservation identity and state.',
    flow: 'Checkout owner -> inventory owner -> conditional stock/reservation transaction; success -> durable reservation; failed condition -> explicit rejection.',
    failure:
      'Reading stock and later decrementing it independently permits concurrent buyers to oversell.',
    intervention:
      'Enforce the stock invariant in the authoritative transaction. Define reservation expiry/release transitions and retry whole transactions after serialization failures.',
    tradeoff:
      'Hot inventory rows contend; serializable execution can abort and require bounded retries.',
    counterexample:
      'A database transaction does not atomically include an external payment provider, and a cache counter is not automatically inventory authority.',
    dependencies: [],
    source: {
      title: 'PostgreSQL 17: Transaction Isolation',
      url: 'https://www.postgresql.org/docs/17/transaction-iso.html',
      section:
        'Concurrent conditional updates; serializable transaction retries',
    },
  },
  {
    id: 'provider-idempotency',
    title: 'Stable provider operation keys across uncertain retries',
    tags: ['payment', 'payments', 'charge', 'refund', 'checkout', 'billing'],
    scale: 'any',
    conditions:
      'A payment/refund request can succeed remotely while its response is lost.',
    mechanism:
      'Persist a stable operation ID and unchanged parameters before the provider call. Reuse its idempotency key on uncertain retries; distinguish separate intended operations.',
    flow: 'Payment owner -> durable pending operation; payment owner -> provider (stable key and parameters); uncertain response -> retry/reconcile the same operation.',
    failure: 'A new key after a timeout can create another charge or refund.',
    intervention:
      'Track provider IDs and local operation state durably. Account for provider key retention and reconcile before retrying an old unknown operation as new.',
    tradeoff:
      'Provider idempotency has endpoint/version and retention limits; it is not a permanent application-wide exactly-once guarantee.',
    counterexample:
      'Stripe API v1 can replay a saved 500 response, and a pruned key may be treated as a new request.',
    dependencies: ['payment-reconciliation'],
    source: {
      title: 'Stripe API: Idempotent requests',
      url: 'https://docs.stripe.com/api/idempotent_requests',
      section: 'Stable parameters, saved responses and key retention limits',
    },
  },
  {
    id: 'payment-reconciliation',
    title: 'Verified unordered payment events and durable reconciliation',
    tags: ['payment', 'payments', 'webhook', 'callbacks', 'refund', 'checkout'],
    scale: 'any',
    conditions:
      'Provider callbacks can be delayed, duplicated, reordered or temporarily undeliverable.',
    mechanism:
      'Verify signatures on the raw request, durably record event identities, and apply legal idempotent state transitions. Retrieve provider objects to reconcile unknown or missing outcomes.',
    flow: 'Provider -> verified webhook intake -> durable inbox; processor -> local payment state; reconciler -> provider status -> guarded local transition.',
    failure:
      'Arrival order and client redirects do not establish final payment state; a timeout is not proof of no charge.',
    intervention:
      'Expose authoritative pending/final status. Serialize payment/cancellation/refund decisions, retain audit state and reconcile stuck operations.',
    tradeoff:
      'Final resolution can be asynchronous and may need operational triage; reconciliation policies are application responsibilities.',
    counterexample:
      'Provider event timestamps alone are not duplicate detection or a total ordering, and acknowledging before durable acceptance can lose work.',
    dependencies: ['idempotent-consumers'],
    source: {
      title: 'Stripe: Receive events in your webhook endpoint',
      url: 'https://docs.stripe.com/webhooks',
      section: 'Signature verification; event ordering; duplicate deliveries',
    },
  },
  {
    id: 'payment-lifecycle',
    title: 'State-dependent cancellation versus compensating refunds',
    tags: [
      'payment',
      'checkout',
      'cancel',
      'cancellation',
      'pending',
      'refund',
    ],
    scale: 'any',
    conditions:
      'Cancellation can race an asynchronous payment whose provider outcome is still unknown.',
    mechanism:
      'Persist cancel_requested separately from provider-confirmed canceled. Serialize local decisions by operation/order ID and version; reconcile the provider object before choosing a legal cancellation or a separately keyed refund.',
    flow: 'Owner -> guarded cancel request; payment owner -> provider cancel/status; confirmed success -> fulfillment or durable refund intent; unknown outcome -> pending status and reconciliation.',
    failure:
      'A local timeout or cancel click cannot prove no money moved. A succeeded payment cannot simply be relabeled canceled.',
    intervention:
      'Define legal local/provider state transitions. Preserve unresolved intent and reservation policy; apply release or compensation once, with an explicit late-success outcome.',
    tradeoff:
      'Cancellation windows depend on provider and payment method; some processing payments cannot be canceled. Refund completion can itself be asynchronous.',
    counterexample:
      'Returning canceled immediately, releasing stock on every confirmation, or retrying a refund with a new operation key does not resolve the race.',
    dependencies: ['provider-idempotency', 'payment-reconciliation'],
    source: {
      title: 'Stripe: PaymentIntent lifecycle',
      url: 'https://docs.stripe.com/payments/paymentintents/lifecycle',
      section:
        'Processing; succeeded; canceled and payment-method-specific limits',
    },
  },
  {
    id: 'versioned-saves',
    title: 'Revision-checked saves instead of silent lost updates',
    tags: ['autosave', 'revision', 'version', 'conflict', 'tabs', 'editor'],
    scale: 'any',
    conditions:
      'Concurrent clients can edit the same document from stale versions.',
    mechanism:
      'Send an expected revision with each save and compare it atomically at the authority. Commit a new revision only on a match; otherwise return a conflict rather than overwriting.',
    flow: 'Client -> document owner (operations plus base revision); owner -> conditional revision write; conflict -> fetch/rebase or explicit user resolution.',
    failure:
      'Two individually valid saves can silently erase one another with unconditional last-write-wins.',
    intervention:
      'Persist operation IDs and acknowledged revisions for reconnect recovery. Bind export work to an immutable committed revision and its referenced assets.',
    tradeoff:
      'Conflicts need a defined merge/rebase policy; version checks alone do not provide collaborative merging or durable undo history.',
    counterexample:
      'A version checked outside the write transaction does not prevent races. Revision checks do not require separate version/undo microservices or provide collaborative merging.',
    dependencies: ['object-authorization'],
    source: {
      title: 'AWS DynamoDB: Optimistic locking with version numbers',
      url: 'https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBMapper.OptimisticLocking.html',
      section:
        'Conditional version checks; mismatches; global-table limitation',
    },
  },
  {
    id: 'resumable-assets',
    title: 'Resumable object uploads with explicit completion and cleanup',
    tags: ['multipart', 'resumable', 'upload', 'uploads', 'assets', 'large'],
    scale: 'any',
    conditions:
      'Large image/file uploads can be interrupted or resumed across connections.',
    mechanism:
      'Track an upload ID, part numbers, checksums and completion manifest. Retry failed parts independently, verify final completion, and publish the asset reference only after validation.',
    flow: 'Authorized client -> scoped multipart session -> object storage parts; completion -> validated object; document owner -> committed asset reference.',
    failure:
      'Restarting whole files wastes work; abandoned parts consume storage, and multipart ETags are not necessarily full-file MD5 hashes.',
    intervention:
      'Persist resumable session metadata, enforce ownership and quotas, reconcile uncertain completion, and abort abandoned uploads safely.',
    tradeoff:
      'Part/session bookkeeping and lifecycle cleanup are required; private storage needs explicit scoped delivery grants.',
    counterexample:
      'A signed upload URL alone is not resumability, and initiating an upload does not make an application asset complete.',
    dependencies: ['object-authorization'],
    source: {
      title: 'Amazon S3: Multipart upload overview',
      url: 'https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html',
      section: 'Upload IDs, part retries, checksums, completion and abort',
    },
  },
  {
    id: 'revision-pinned-jobs',
    title: 'Durable revision-pinned exports with guarded completion',
    tags: ['editor', 'export', 'worker', 'crash', 'revision', 'jobs'],
    scale: 'any',
    conditions:
      'An export or other long-running job can be retried after worker failure while its source document continues changing.',
    mechanism:
      'Persist jobId, immutable input revision/asset versions and pending state before dispatch. Claim a bounded lease/attempt token; only the current attempt may conditionally commit the winning result pointer.',
    flow: 'Job owner -> durable pinned job; dispatcher -> queue -> worker; worker -> pinned document/assets -> attempt-specific output; guarded job completion -> authorized status/result read.',
    failure:
      'Workers can overlap after a lease expires or crash after writing output but before acknowledgment. A visibility timeout is not exclusive execution or exactly-once completion.',
    intervention:
      'Renew bounded leases, retry the same job/input, commit completion before acknowledging, and reconcile or clean orphan attempt outputs. Define retry limits, cancellation races and dead-letter triage.',
    tradeoff:
      'Immutable inputs consume retention space and stale attempts may waste compute. Queue visibility controls redelivery, not database fencing or private-result authorization.',
    counterexample:
      'An export worker reading the latest document on retry, or writing to one shared output key without a guarded winner, can return the wrong revision or overwrite a newer result.',
    dependencies: [
      'versioned-saves',
      'idempotent-consumers',
      'object-authorization',
    ],
    source: {
      title: 'Amazon SQS: Visibility timeout',
      url: 'https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html',
      section:
        'Redelivery; duplicate processing; bounded lease extensions and failure handling',
    },
  },
  {
    id: 'worker-rendering',
    title: 'Off-main-thread rendering with explicit image resource budgets',
    tags: [
      'editor',
      'canvas',
      'offscreen',
      'bitmap',
      'rendering',
      'layers',
      'undo',
    ],
    scale: 'any',
    conditions:
      'Heavy browser image rendering competes with interactive editing.',
    mechanism:
      'Use an in-browser rendering worker with OffscreenCanvas where supported, transfer rather than clone unnecessarily, and bound decoded surfaces/work in flight. Dispose unused ImageBitmap resources.',
    flow: 'UI edit operations -> in-browser rendering worker -> bounded render surface -> displayed frame; completed/superseded bitmap -> release resources.',
    failure:
      'Moving work to a worker alone does not bound memory, make image decoding free or provide an undo model.',
    intervention:
      'Use a bounded working set with tiles/previews where appropriate. Store reversible operations plus controlled checkpoints rather than a full-image copy per edit.',
    tradeoff:
      'Worker messaging, GPU/surface limits, feature support and context-loss recovery still need explicit handling.',
    counterexample:
      'A browser worker is not automatically a deployed backend service. A server export needs a stated renderer/runtime; OffscreenCanvas alone supplies neither durable jobs nor crash recovery.',
    dependencies: [],
    source: {
      title: 'MDN: OffscreenCanvas',
      url: 'https://developer.mozilla.org/en-US/docs/Web/API/OffscreenCanvas',
      section:
        'Worker rendering; transferable frames; ImageBitmap resource management',
    },
  },
  {
    id: 'client-reconciliation',
    title: 'Authoritative simulation with prediction and input reconciliation',
    tags: [
      'game',
      'gaming',
      'multiplayer',
      'prediction',
      'reconciliation',
      'arena',
    ],
    scale: 'any',
    conditions:
      'Interactive multiplayer controls must feel responsive without trusting client outcomes.',
    mechanism:
      'Clients sequence inputs and predict local movement; the server validates inputs and owns simulation state. Snapshots acknowledge processed inputs, allowing replay of only unacknowledged inputs.',
    flow: 'Client -> authoritative match server (sequenced input); server -> client (state plus acknowledged sequence); client -> reconcile and replay pending inputs.',
    failure:
      'Blindly replacing predicted state with delayed snapshots produces jumps; accepting client-declared outcomes enables cheating.',
    intervention:
      'Bound pending input history and simulation work, handle corrections, and define reconnect/crash outcomes separately from normal reconciliation.',
    tradeoff:
      'Prediction can diverge and needs correction; it does not prove deterministic rollback or seamless server failover.',
    counterexample:
      'A database-backed CRUD API for every frame does not implement a responsive authoritative game loop.',
    dependencies: [],
    source: {
      title:
        'Gabriel Gambetta: Client-side prediction and server reconciliation',
      url: 'https://www.gabrielgambetta.com/client-side-prediction-server-reconciliation.html',
      section: 'Sequenced inputs; acknowledged state; replay and limitations',
    },
  },
  {
    id: 'entity-interpolation',
    title:
      'Independent simulation ticks and buffered remote-entity interpolation',
    tags: [
      'game',
      'gaming',
      'multiplayer',
      'snapshots',
      'interpolation',
      'tick',
    ],
    scale: 'any',
    conditions:
      'Remote entities must move smoothly despite sparse or delayed server updates.',
    mechanism:
      'Run authoritative simulation on an explicit tick budget independent of input arrival. Render remote entities between buffered authoritative states while predicting the local player separately.',
    flow: 'Received inputs -> bounded tick processing -> authoritative snapshots; snapshot buffer -> remote-entity interpolation; local controls -> prediction/reconciliation.',
    failure:
      'Waiting for every client or rendering only on snapshot arrival causes stalls or visibly discontinuous motion.',
    intervention:
      'Bound per-client input/output queues, prefer fresh replaceable snapshots over obsolete backlog, and measure tick/network delay.',
    tradeoff:
      'Interpolation adds deliberate visual delay; extrapolation can be wrong and lag compensation is a separate design decision.',
    counterexample:
      'An illustrative tick rate is not a universal capacity claim, and buffering does not itself recover a crashed match server.',
    dependencies: ['client-reconciliation'],
    source: {
      title: 'Gabriel Gambetta: Entity interpolation',
      url: 'https://www.gabrielgambetta.com/entity-interpolation.html',
      section: 'Server time step; dead reckoning; buffered interpolation',
    },
  },
  {
    id: 'atomic-effect-ledger',
    title: 'Atomic result deduplication and durable reward effects',
    tags: ['game', 'gaming', 'multiplayer', 'result', 'progression', 'rewards'],
    scale: 'any',
    conditions:
      'A trusted result can be replayed and must update durable balances or progression without applying its effect twice.',
    mechanism:
      'Use a non-null unique effect key such as (matchId, playerId, rewardKind). Insert the effect ledger row and update progression in the SAME database transaction; only a newly inserted effect may change the balance.',
    flow: 'Trusted result producer -> durable result publication -> reward consumer -> unique ledger insert plus progression update transaction; commit -> acknowledgment or status projection.',
    failure:
      'Recording processed before the reward can lose the reward on crash; recording it afterward can award twice. Nullable uniqueness keys may admit duplicates.',
    intervention:
      'Keep result identity and authority durable, make replay return the existing outcome, and reconcile unpublished/unapplied results. Define what happens when a match crashes before a trustworthy final result exists.',
    tradeoff:
      'Cross-store ledger and progression writes are not one local transaction. External rewards need their own operation keys or compensation; retention must cover replay.',
    counterexample:
      'An idempotent worker label or a check-then-increment outside one transaction does not prevent duplicate rewards, and clients cannot declare authoritative wins.',
    dependencies: ['durable-publication', 'idempotent-consumers'],
    source: {
      title: 'PostgreSQL 17: Unique and not-null constraints',
      url: 'https://www.postgresql.org/docs/17/ddl-constraints.html',
      section:
        'Composite uniqueness; null behavior; application pattern combined with transactional effects',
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
