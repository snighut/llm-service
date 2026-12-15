import {
  applyGenerationRepair,
  GenerationRepairError,
  projectRepairBase,
} from './generation-repair';
import {
  generationGraphSchema,
  generationRepairSchema,
} from './generation.schemas';

const id = '45dbe659-62db-491c-b3be-b92fe25cb22b';
const context = {
  purpose: 'Own durable document revisions',
  mechanisms: ['Conditional revision update'],
  limitations: 'Conflicts require explicit resolution',
  alternatives: 'Operation-based collaboration',
  scalingPlan: 'Partition by document ID when measured contention requires it',
};
const base = {
  name: 'Editor',
  items: [
    { name: 'Document API', type: 'microservice' as const, context },
    { name: 'Revisions', type: 'database' as const, context },
    { name: 'Obsolete Cache', type: 'cache' as const, context },
  ],
  connections: [
    { from: 'Document API', to: 'Revisions', label: 'Save revision' },
    { from: 'Document API', to: 'Obsolete Cache', label: 'Read revision' },
  ],
};
const empty = {
  designId: id,
  upsertItems: [],
  removeItems: [],
  addConnections: [],
  removeConnections: [],
};

describe('bounded generation repairs', () => {
  it('changes only specified components/edges and drops edges of deliberately removed nodes', () => {
    const graph = applyGenerationRepair(
      base,
      {
        ...empty,
        removeItems: ['Obsolete Cache'],
        upsertItems: [{ name: 'Export Worker', type: 'lambda', context }],
        addConnections: [
          {
            from: 'Export Worker',
            to: 'Revisions',
            label: 'Read pinned revision',
          },
        ],
      },
      4,
    );
    expect(graph.items[0]).toEqual(base.items[0]);
    expect(graph.items.find((item) => item.name === 'Revisions')).toEqual(
      base.items[1],
    );
    expect(graph.connections).toEqual([
      base.connections[0],
      { from: 'Export Worker', to: 'Revisions', label: 'Read pinned revision' },
    ]);
    expect(base.items).toHaveLength(3);
    expect(base.connections).toHaveLength(2);
  });

  it('rejects unknown removals, dangling/duplicate edges, ambiguous edits, no-ops and component overflow', () => {
    const invalid = [
      empty,
      { ...empty, removeItems: ['Unknown'] },
      {
        ...empty,
        removeConnections: [
          { from: 'Document API', to: 'Revisions', label: 'Unknown operation' },
        ],
      },
      { ...empty, addConnections: [base.connections[0]] },
      {
        ...empty,
        addConnections: [{ from: 'Unknown', to: 'Revisions', label: 'Read' }],
      },
      { ...empty, removeItems: ['Revisions'], upsertItems: [base.items[1]] },
      { ...empty, upsertItems: [base.items[0], base.items[0]] },
      { ...empty, upsertItems: [base.items[0]] },
      { ...empty, upsertItems: [{ ...base.items[0], name: 'Extra API' }] },
    ];
    for (const patch of invalid) {
      expect(() => applyGenerationRepair(base, patch, 3)).toThrow();
    }
  });

  it('reports duplicate connections and final component overflow together before any mutation', () => {
    let rejected: unknown;
    try {
      applyGenerationRepair(
        base,
        {
          ...empty,
          upsertItems: [
            { ...base.items[0], name: 'Asset Storage', type: 'storage' },
          ],
          addConnections: [base.connections[0]],
        },
        3,
      );
    } catch (error) {
      rejected = error;
    }
    expect(rejected).toBeInstanceOf(GenerationRepairError);
    expect(rejected).toMatchObject({
      issueCodes: ['duplicate_connection', 'component_limit'],
    });
    expect((rejected as GenerationRepairError).message).toContain(
      '4 components',
    );
    expect(base.items).toHaveLength(3);
    expect(base.connections).toHaveLength(2);
  });

  it('removes exact labeled operations without deleting another read/write path between the same endpoints', () => {
    const read = {
      from: 'Document API',
      to: 'Revisions',
      label: 'Read revision',
    };
    const graph = applyGenerationRepair(
      { ...base, connections: [...base.connections, read] },
      {
        ...empty,
        removeConnections: [base.connections[0]],
      },
      3,
    );
    expect(graph.connections).toContainEqual(read);
    expect(graph.connections).not.toContainEqual(base.connections[0]);
  });

  it('projects persisted render types and named connections without copying IDs, geometry or unrelated metadata', () => {
    const graph = projectRepairBase(
      {
        name: base.name,
        ownerId: 'not-part-of-architecture',
        items: base.items.map(({ type, ...item }) => ({
          ...item,
          id: 'opaque-id',
          uidata: { type, x: 123 },
        })),
        connections: base.connections.map((edge) => ({
          from: { name: edge.from },
          to: { name: edge.to },
          name: edge.label,
        })),
      },
      3,
    );
    expect(graph).toEqual(base);
    for (const type of ['gateway', 'service', 'queue', 'other', 'text-box']) {
      expect(
        generationGraphSchema(3).safeParse({
          ...base,
          items: [{ ...base.items[0], type }],
        }).success,
      ).toBe(false);
    }
    expect(
      generationRepairSchema(3).safeParse({
        ...empty,
        designId: '../other-design',
      }).success,
    ).toBe(false);
  });
});
