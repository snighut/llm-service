import { evaluateFlowTopology } from './flow-topology';

describe('saved graph flow topology', () => {
  const nodes = [
    { name: 'Timeline Service', type: 'microservice' },
    { name: 'Post Service', type: 'microservice' },
    { name: 'Post Database', type: 'database' },
    { name: 'Follow Database', type: 'database' },
    { name: 'Feed Cache', type: 'cache' },
  ];

  it('does not credit hydration and relationship claims without actual read paths', () => {
    const issues = evaluateFlowTopology(
      'Design a microblog',
      nodes.map((node) => ({
        ...node,
        context: { mechanisms: ['Hydrate posts; look up following'] },
      })),
      [
        { from: 'Timeline Service', to: 'Feed Cache', label: 'Read IDs' },
        { from: 'Post Service', to: 'Post Database', label: 'Write posts' },
      ],
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('authoritative post-read/hydration path'),
        expect.stringContaining('following/relationship lookup'),
      ]),
    );
  });

  it('accepts reads through an owning service and a shared synchronous store', () => {
    expect(
      evaluateFlowTopology('Design a microblog', nodes, [
        { from: 'Timeline Service', to: 'Feed Cache', label: 'Read IDs' },
        {
          from: 'Timeline Service',
          to: 'Post Service',
          label: 'Hydrate visible posts',
        },
        { from: 'Post Service', to: 'Post Database', label: 'Read posts' },
        {
          from: 'Timeline Service',
          to: 'Follow Database',
          label: 'Lookup following',
        },
      ]),
    ).toEqual([]);
    expect(
      evaluateFlowTopology(
        'Design a small microblog',
        [
          { name: 'Feed API', type: 'microservice' },
          {
            name: 'Database',
            type: 'database',
            context: { purpose: 'Persist posts and following edges' },
          },
        ],
        [
          {
            from: 'Feed API',
            to: 'Database',
            label: 'Read following and visible posts',
          },
        ],
      ),
    ).toEqual([]);
  });

  it('does not let another reader or a write-only worker supply a missing cache miss path', () => {
    const graph = [
      { name: 'Catalog API', type: 'microservice' },
      { name: 'Order API', type: 'microservice' },
      { name: 'Projection Worker', type: 'microservice' },
      { name: 'Database', type: 'database' },
      { name: 'Cache', type: 'cache' },
    ];
    const issues = evaluateFlowTopology('Design a shop', graph, [
      { from: 'Catalog API', to: 'Cache', label: 'Read catalog' },
      { from: 'Order API', to: 'Database', label: 'Read orders' },
      { from: 'Projection Worker', to: 'Cache', label: 'Populate projection' },
    ]);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toContain('Catalog API');
  });

  it('requires the actual fanout consumer to enumerate followers and write derived feeds', () => {
    const fanoutNodes = [
      { name: 'Events', type: 'message-queue' },
      {
        name: 'Fanout Worker',
        type: 'microservice',
        context: { purpose: 'Materialize bounded follower feeds' },
      },
      {
        name: 'Graph Database',
        type: 'database',
        context: { purpose: 'Following and followers' },
      },
      { name: 'Feed Cache', type: 'cache' },
    ];
    const delivery = [
      { from: 'Events', to: 'Fanout Worker', label: 'Committed event' },
      { from: 'Fanout Worker', to: 'Feed Cache', label: 'Write bounded IDs' },
    ];
    expect(
      evaluateFlowTopology('Design a microblog', fanoutNodes, delivery),
    ).toEqual([expect.stringContaining('enumerates followers')]);
    expect(
      evaluateFlowTopology('Design a microblog', fanoutNodes, [
        ...delivery,
        {
          from: 'Fanout Worker',
          to: 'Graph Database',
          label: 'Read paginated followers',
        },
      ]),
    ).toEqual([]);
  });

  it('does not require durable database hydration for transient game routing or rate-limit counters', () => {
    expect(
      evaluateFlowTopology(
        'Design a multiplayer arena',
        [
          { name: 'Match Router', type: 'microservice' },
          { name: 'Live Sessions', type: 'cache' },
          { name: 'Rate Limiter', type: 'microservice' },
          { name: 'Token Buckets', type: 'cache' },
        ],
        [
          {
            from: 'Match Router',
            to: 'Live Sessions',
            label: 'Lookup transient match routing',
          },
          {
            from: 'Rate Limiter',
            to: 'Token Buckets',
            label: 'Read expiring token bucket',
          },
        ],
      ),
    ).toEqual([]);
  });
});
