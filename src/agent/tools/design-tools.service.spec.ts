import { HttpService } from '@nestjs/axios';
import { Observable, of, Subject, throwError } from 'rxjs';
import { DesignToolsService } from './design-tools.service';
import { DesignToolRuntime } from '../generation.types';

const ID = 'design-one';
interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}
interface GraphPayload {
  name: string;
  items: Array<{ name: string; uidata: Box & { zIndex: number } }>;
  connections: Array<{
    from: { name: string };
    to: { name: string };
    fromPoint: string;
    toPoint: string;
    connectionType?: string;
  }>;
  designGroups: Array<{
    name: string;
    uidata: Box;
    designs: Array<{ name: string }>;
    context?: unknown;
  }>;
  context: { generation?: Record<string, unknown> };
}
interface Response {
  data: unknown;
}
interface RequestOptions {
  signal?: AbortSignal;
  timeout?: number;
}
function result(value: unknown): { success?: boolean; reused?: boolean } {
  return JSON.parse(value as string) as { success?: boolean; reused?: boolean };
}
const fixture = {
  name: 'Branching system',
  items: [
    { name: 'Web', type: 'web-app', x: -999, y: -999 },
    { name: 'Gateway', type: 'api-gateway' },
    { name: 'Orders', type: 'microservice' },
    { name: 'Billing', type: 'lambda' },
    { name: 'SQL', type: 'database' },
    { name: 'Redis', type: 'cache' },
  ],
  connections: [
    { from: 'Web', to: 'Gateway' },
    {
      from: 'Gateway',
      to: 'Orders',
      label: 'REST API',
      connectionType: 'restApi',
    },
    { from: 'Gateway', to: 'Billing' },
    { from: 'Orders', to: 'SQL' },
    { from: 'Billing', to: 'Redis' },
  ],
  designGroups: [
    {
      name: 'Client Layer',
      context: { purpose: 'Entry points' },
      designs: [{ name: 'Web' }],
    },
    { name: 'Gateway Layer' },
    { name: 'Service Layer' },
    { name: 'Data Layer' },
    { name: 'Cache Layer' },
    { name: 'Empty Group' },
  ],
};

const compactFixture = {
  name: fixture.name,
  items: fixture.items.map(({ name, type }) => ({
    name,
    type,
    context: {
      purpose: 'Handle the assigned responsibility',
      mechanisms: ['Route requests to the assigned downstream component'],
      limitations: 'Requires capacity planning',
      alternatives: 'Managed equivalent',
      scalingPlan: 'Scale the relevant workload independently',
    },
  })),
  connections: fixture.connections.map(({ from, to, label }) => ({
    from,
    to,
    label: label ?? 'Request or data flow',
  })),
};

function harness() {
  const http = {
    get: jest.fn<Observable<Response>, [string, RequestOptions]>(),
    post: jest.fn<
      Observable<Response>,
      [string, GraphPayload, RequestOptions]
    >(),
    put: jest.fn<
      Observable<Response>,
      [string, GraphPayload, RequestOptions]
    >(),
  };
  const service = new DesignToolsService(http as unknown as HttpService);
  http.post.mockImplementation((_url, payload) =>
    of({ data: { id: ID, ...payload } }),
  );
  http.put.mockImplementation((_url, payload) =>
    of({ data: { id: ID, ...payload } }),
  );
  return { http, service };
}

function intersects(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width &&
    a.x + a.width > b.x &&
    a.y < b.y + b.height &&
    a.y + a.height > b.y
  );
}

function assertGeometry(payload: GraphPayload): void {
  const nodes = payload.items;
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      expect(intersects(nodes[i].uidata, nodes[j].uidata)).toBe(false);
    }
  }
  for (let i = 0; i < payload.designGroups.length; i++) {
    const group = payload.designGroups[i];
    for (const other of payload.designGroups.slice(i + 1)) {
      expect(intersects(group.uidata, other.uidata)).toBe(false);
    }
    for (const node of nodes) {
      const member = group.designs.some((ref) => ref.name === node.name);
      if (!member) expect(intersects(group.uidata, node.uidata)).toBe(false);
      else {
        expect(node.uidata.x).toBeGreaterThanOrEqual(group.uidata.x);
        expect(node.uidata.y).toBeGreaterThanOrEqual(group.uidata.y);
        expect(node.uidata.x + node.uidata.width).toBeLessThanOrEqual(
          group.uidata.x + group.uidata.width,
        );
        expect(node.uidata.y + node.uidata.height).toBeLessThanOrEqual(
          group.uidata.y + group.uidata.height,
        );
      }
    }
  }
  for (const edge of payload.connections) {
    for (const end of ['from', 'to'] as const) {
      const node = nodes.find((item) => item.name === edge[end].name)!;
      expect(node).toBeDefined();
      const box = node.uidata;
      const point = edge[`${end}Point`];
      expect(['left', 'right', 'top', 'bottom']).toContain(point);
      const x =
        point === 'left'
          ? box.x
          : point === 'right'
            ? box.x + box.width
            : box.x + box.width / 2;
      const y =
        point === 'top'
          ? box.y
          : point === 'bottom'
            ? box.y + box.height
            : box.y + box.height / 2;
      expect(x).toBeGreaterThanOrEqual(box.x);
      expect(x).toBeLessThanOrEqual(box.x + box.width);
      expect(y).toBeGreaterThanOrEqual(box.y);
      expect(y).toBeLessThanOrEqual(box.y + box.height);
    }
  }
}

describe('generated graph geometry', () => {
  it('uses rendered bounds, directional anchors and identical deterministic layout for create/update', async () => {
    const { http, service } = harness();
    await service.getCreateSystemDesignTool('synthetic-token').invoke(fixture);
    const payload = http.post.mock.calls[0][1];
    assertGeometry(payload);
    const node = (name: string) =>
      payload.items.find((item) => item.name === name)!.uidata;
    expect(node('Web').x).toBeLessThan(node('Gateway').x);
    expect(node('Gateway').x).toBeLessThan(node('Orders').x);
    expect(node('Orders').x).toBeLessThan(node('SQL').x);
    expect(node('SQL').height).toBe(100);
    expect(payload.connections[1].connectionType).toBe('restApi');
    expect(payload.connections[1].fromPoint).not.toBe(
      payload.connections[1].toPoint,
    );
    http.get.mockReturnValue(of({ data: { id: ID, ...payload } }));
    await service
      .getUpdateSystemDesignTool('synthetic-token')
      .invoke({ ...fixture, designId: ID, designGroups: undefined });
    const updated = http.put.mock.calls[0][1];
    expect(updated.items.map((item) => item.uidata)).toEqual(
      payload.items.map((item) => item.uidata),
    );
    expect(updated.designGroups).toEqual(payload.designGroups);
    expect(updated.designGroups[0].context).toEqual({
      purpose: 'Entry points',
    });
  });

  it('lays out cycles, self-loops and disconnected nodes deterministically without overlap', async () => {
    const { http, service } = harness();
    const input = {
      name: 'Cycle',
      items: [...fixture.items, { name: 'Isolated', type: 'monitor' }],
      connections: [
        ...fixture.connections,
        { from: 'SQL', to: 'Orders' },
        { from: 'Redis', to: 'Redis' },
      ],
    };
    await service.getCreateSystemDesignTool('synthetic-token').invoke(input);
    await service.getCreateSystemDesignTool('synthetic-token').invoke({
      ...input,
      items: [...input.items].reverse(),
      connections: [...input.connections].reverse(),
    });
    const first = http.post.mock.calls[0][1];
    const second = http.post.mock.calls[1][1];
    assertGeometry(first);
    expect(first.designGroups).toEqual([]);
    expect(
      first.items.find((item) => item.name === 'Orders')!.uidata.x,
    ).toBeLessThan(first.items.find((item) => item.name === 'SQL')!.uidata.x);
    const positions = (
      payload: GraphPayload,
    ): Record<string, Box & { zIndex: number }> =>
      Object.fromEntries(payload.items.map((item) => [item.name, item.uidata]));
    // zIndex follows the caller's ordering, but geometry does not.
    for (const name of Object.keys(positions(first))) {
      expect(positions(first)[name]).toEqual({
        ...positions(second)[name],
        zIndex: positions(first)[name].zIndex,
      });
    }
  });
});

describe('automatic generated responsibility groups', () => {
  it('creates neat editable groups and recomputes membership when refinement adds a worker', async () => {
    const { http, service } = harness();
    const runtime: DesignToolRuntime = { maxComponents: 10 };
    await service
      .getCreateSystemDesignTool('synthetic-token', undefined, runtime)
      .invoke(compactFixture);
    const created = http.post.mock.calls[0][1];
    assertGeometry(created);
    expect(created.designGroups.map((group) => group.name)).toEqual([
      'Clients',
      'Ingress and delivery',
      'Application services',
      'Data and assets',
    ]);
    expect(
      created.designGroups
        .flatMap((group) => group.designs.map((ref) => ref.name))
        .sort(),
    ).toEqual(created.items.map((item) => item.name).sort());

    http.get.mockReturnValue(of({ data: { id: ID, ...created } }));
    await service
      .getUpdateSystemDesignTool('synthetic-token', undefined, {
        ...runtime,
        targetDesignId: ID,
      })
      .invoke({
        ...compactFixture,
        designId: ID,
        items: [
          ...compactFixture.items,
          { ...compactFixture.items[2], name: 'Export Worker', type: 'lambda' },
          { ...compactFixture.items[2], name: 'Jobs', type: 'message-queue' },
        ],
        connections: [
          ...compactFixture.connections,
          { from: 'Orders', to: 'Jobs', label: 'Publish export' },
          { from: 'Jobs', to: 'Export Worker', label: 'Consume export' },
          { from: 'Export Worker', to: 'SQL', label: 'Read revision' },
        ],
      });
    const updated = http.put.mock.calls[0][1];
    assertGeometry(updated);
    const members = updated.designGroups.flatMap((group) =>
      group.designs.map((ref) => ref.name),
    );
    expect(members.sort()).toEqual(
      updated.items.map((item) => item.name).sort(),
    );
    expect(new Set(members).size).toBe(updated.items.length);
    expect(
      updated.designGroups
        .find((group) => group.name === 'Asynchronous processing')
        ?.designs.map((ref) => ref.name),
    ).toEqual(['Export Worker', 'Jobs']);
  });

  it('preserves explicit group names, context and memberships rather than replacing them', async () => {
    const { http, service } = harness();
    await service
      .getCreateSystemDesignTool('synthetic-token', undefined, {
        maxComponents: 10,
      })
      .invoke(fixture);
    const payload = http.post.mock.calls[0][1];
    expect(payload.designGroups.map((group) => group.name)).toEqual(
      fixture.designGroups.map((group) => group.name),
    );
    expect(payload.designGroups[0].context).toEqual({
      purpose: 'Entry points',
    });
    assertGeometry(payload);
  });
});

describe('generation runtime', () => {
  it('applies targeted repairs through the owned update path and retains a confirmed replay snapshot without resurrecting intentional removals', async () => {
    const { http, service } = harness();
    await service
      .getCreateSystemDesignTool('synthetic-token', undefined, {
        maxComponents: 6,
      })
      .invoke(compactFixture);
    const created = http.post.mock.calls[0][1];
    const designId = '45dbe659-62db-491c-b3be-b92fe25cb22b';
    let persisted = { ...created, id: designId };
    http.get.mockImplementation(() => of({ data: persisted }));
    http.put.mockImplementation((_url, payload) => {
      persisted = { ...payload, id: designId };
      return of({ data: persisted });
    });
    const [repair] = service.getAllTools('synthetic-token', 'update', {
      maxComponents: 6,
      targetDesignId: designId,
      repairOnly: true,
    });
    const patch = {
      designId,
      upsertItems: [],
      removeItems: ['Web', 'Gateway', 'Billing', 'Redis'],
      addConnections: [],
      removeConnections: [],
    };
    const raw: unknown = await repair.invoke(patch);
    expect(typeof raw).toBe('string');
    const outcome = JSON.parse(raw as string) as {
      success: boolean;
      appliedGraph: { items: Array<{ name: string }> };
    };
    expect(outcome.success).toBe(true);
    const updated = http.put.mock.calls[0][1];
    expect(updated.items.map((item) => item.name)).toEqual(['Orders', 'SQL']);
    expect(outcome.appliedGraph.items.map((item) => item.name)).toEqual([
      'Orders',
      'SQL',
    ]);
    assertGeometry(updated);
    const readsBeforeReplay = http.get.mock.calls.length;
    const replay: unknown = await repair.invoke(patch);
    const reused = JSON.parse(replay as string) as {
      reused: boolean;
      appliedGraph: unknown;
    };
    expect(reused.reused).toBe(true);
    expect(reused.appliedGraph).toEqual(outcome.appliedGraph);
    expect(http.get).toHaveBeenCalledTimes(readsBeforeReplay);
    expect(http.put).toHaveBeenCalledTimes(1);
    const requestsBeforeWrongTarget = http.get.mock.calls.length;
    await expect(
      repair.invoke({
        ...patch,
        designId: '6b9a2c6e-ece5-4c3f-8bf6-46ce65f6a0fa',
      }),
    ).rejects.toThrow('owned draft');
    expect(http.get).toHaveBeenCalledTimes(requestsBeforeWrongTarget);
  });

  it('rejects generation-only payload bloat and component-limit violations before writing', async () => {
    const { http, service } = harness();
    const [tool] = service.getAllTools('synthetic-token', 'create', {
      maxComponents: 6,
    });
    for (const input of [
      { ...compactFixture, designGroups: fixture.designGroups },
      {
        ...compactFixture,
        items: [
          ...compactFixture.items,
          { ...compactFixture.items[0], name: 'Extra' },
        ],
      },
      {
        ...compactFixture,
        items: compactFixture.items.map((item, index) =>
          index
            ? item
            : {
                ...item,
                context: { ...item.context, purpose: 'x'.repeat(121) },
              },
        ),
      },
      {
        ...compactFixture,
        items: compactFixture.items.map((item) => ({
          ...item,
          context: { ...item.context, mechanisms: [] },
        })),
      },
    ]) {
      await expect(tool.invoke(input)).rejects.toThrow('schema');
    }
    expect(http.post).not.toHaveBeenCalled();
  });

  it('passes abort signals only to reads; reports a committed draft before honoring cancellation', async () => {
    const { http, service } = harness();
    const abort = new AbortController();
    const onMutation = jest.fn();
    const response = new Subject<Response>();
    const writes: Promise<unknown>[] = [];
    http.post.mockReturnValue(response);
    const tools = service.getAllTools('synthetic-token', 'create', {
      signal: abort.signal,
      runId: 'run-one',
      userId: 'owner-one',
      onMutation,
      trackWrite: (write) => {
        writes.push(write);
      },
    });
    const pending = tools
      .find((tool) => tool.name === 'create_system_design')!
      .invoke(compactFixture);
    // Tool invocation starts asynchronously after schema validation.
    await new Promise((resolve) => setImmediate(resolve));
    expect(http.post).toHaveBeenCalledTimes(1);
    expect(writes).toHaveLength(1);
    expect(http.post.mock.calls[0][2].signal).toBeUndefined();
    expect(http.post.mock.calls[0][2].timeout).toBe(60000);
    expect(http.post.mock.calls[0][1].context.generation).toEqual({
      status: 'draft',
      runId: 'run-one',
      ownerId: 'owner-one',
    });
    abort.abort();
    const cancellation = expect(pending).rejects.toMatchObject({
      name: 'AbortError',
    });
    response.next({
      data: {
        id: ID,
        name: fixture.name,
        items: fixture.items,
        connections: fixture.connections,
      },
    });
    response.complete();
    expect((await Promise.allSettled(writes))[0].status).toBe('fulfilled');
    expect(onMutation).toHaveBeenCalledTimes(1);
    await cancellation;
    expect(onMutation).toHaveBeenCalledWith(
      expect.objectContaining({
        designId: ID,
        componentsCount: 6,
        connectionsCount: 5,
        operation: 'create',
      }),
    );
  });

  it('aborts reads and rejects mismatched updates before network access', async () => {
    const { http, service } = harness();
    const abort = new AbortController();
    http.get.mockReturnValue(of({ data: { id: ID } }));
    await service.fetchDesignById('synthetic-token', ID, {
      signal: abort.signal,
    });
    expect(http.get.mock.calls[0][1].signal).toBe(abort.signal);
    const tool = service.getUpdateSystemDesignTool(
      'synthetic-token',
      undefined,
      { targetDesignId: ID },
    );
    await expect(
      tool.invoke({ ...fixture, designId: 'other-design' }),
    ).rejects.toThrow('Failed to update design');
    expect(http.get).toHaveBeenCalledTimes(1);
    expect(http.put).not.toHaveBeenCalled();
    abort.abort();
    await expect(
      service.fetchDesignById('synthetic-token', ID, { signal: abort.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(http.get).toHaveBeenCalledTimes(1);
  });

  it('does not fabricate successful mutations, leak transport details, or mutate empty graphs', async () => {
    const { http, service } = harness();
    const onMutation = jest.fn();
    const runtime: DesignToolRuntime = { onMutation };
    http.post.mockReturnValue(
      throwError(() => new Error('synthetic-sensitive-transport-body')),
    );
    const tool = service.getCreateSystemDesignTool(
      'synthetic-token',
      undefined,
      runtime,
    );
    await expect(tool.invoke(fixture)).rejects.toThrow(
      /^Failed to create design$/,
    );
    expect(onMutation).not.toHaveBeenCalled();
    await expect(tool.invoke({ name: 'Empty', items: [] })).rejects.toThrow(
      'Failed to create design',
    );
    expect(http.post).toHaveBeenCalledTimes(1);
    http.post.mockReturnValue(of({ data: null }));
    await expect(tool.invoke(fixture)).rejects.toThrow(
      'Failed to create design',
    );
    expect(onMutation).not.toHaveBeenCalled();
  });

  it('guards concurrent and repeated mutation calls within one attempt', async () => {
    const { http, service } = harness();
    const response = new Subject<Response>();
    http.post.mockReturnValue(response);
    const tools = service.getAllTools('synthetic-token');
    const tool = tools.find((item) => item.name === 'create_system_design')!;
    const first = tool.invoke(fixture);
    await new Promise((resolve) => setImmediate(resolve));
    expect(result(await tool.invoke(fixture)).success).toBe(false);
    response.next({ data: { id: ID } });
    response.complete();
    await first;
    expect(result(await tool.invoke(fixture)).reused).toBe(true);
    expect(http.post).toHaveBeenCalledTimes(1);
  });

  it('enforces the runtime component budget before create or update writes', async () => {
    const { http, service } = harness();
    const runtime = { maxComponents: 5, targetDesignId: ID };
    const create = service.getCreateSystemDesignTool(
      'synthetic-token',
      undefined,
      { maxComponents: 5 },
    );
    await expect(create.invoke(fixture)).rejects.toThrow(
      'Failed to create design',
    );
    const update = service.getUpdateSystemDesignTool(
      'synthetic-token',
      undefined,
      runtime,
    );
    await expect(update.invoke({ ...fixture, designId: ID })).rejects.toThrow(
      'Failed to update design',
    );
    expect(http.post).not.toHaveBeenCalled();
    expect(http.put).not.toHaveBeenCalled();
    expect(http.get).not.toHaveBeenCalled();
  });

  it('reports successful update and context persistence, with no callback on an empty update response', async () => {
    const { http, service } = harness();
    const onMutation = jest.fn();
    const runtime = { targetDesignId: ID, onMutation };
    http.get.mockReturnValue(
      of({
        data: {
          id: ID,
          name: fixture.name,
          items: [],
          connections: [],
          context: { generation: { runId: 'run-one', ownerId: 'owner-one' } },
        },
      }),
    );
    await service
      .getUpdateSystemDesignTool('synthetic-token', undefined, runtime)
      .invoke({ ...fixture, designId: ID });
    expect(onMutation).toHaveBeenCalledTimes(1);
    expect(onMutation).toHaveBeenLastCalledWith(
      expect.objectContaining({
        designId: ID,
        operation: 'update',
        componentsCount: 6,
      }),
    );
    http.get.mockReturnValue(
      of({ data: { id: ID, ...http.put.mock.calls[0][1] } }),
    );
    await service.attachDesignContext(
      'synthetic-token',
      ID,
      { generation: { status: 'validated' } },
      runtime,
    );
    expect(onMutation).toHaveBeenCalledTimes(2);
    expect(http.put.mock.calls[1][1].context.generation).toEqual({
      runId: 'run-one',
      ownerId: 'owner-one',
      status: 'validated',
    });
    http.put.mockReturnValue(of({ data: null }));
    await expect(
      service
        .getUpdateSystemDesignTool('synthetic-token', undefined, runtime)
        .invoke({ ...fixture, designId: ID }),
    ).rejects.toThrow('Failed to update design');
    expect(onMutation).toHaveBeenCalledTimes(2);
  });
});
