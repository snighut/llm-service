export interface GraphLayoutNode {
  name: string;
  type: string;
  width: number;
  height: number;
  lane?: number;
}

export interface GraphLayoutEdge {
  from: string;
  to: string;
}

function role(type: string): number {
  if (['user', 'web-app', 'mobile-app', 'frontend', 'cdn'].includes(type))
    return 0;
  if (['api-gateway', 'gateway', 'load-balancer', 'firewall'].includes(type))
    return 1;
  if (['database', 'storage', 'cache'].includes(type)) return 3;
  return 2;
}

/** SCC condensation keeps feedback cycles finite; ranks follow the resulting DAG. */
export function graphLayout(
  input: GraphLayoutNode[],
  edges: GraphLayoutEdge[],
): Map<string, { x: number; y: number }> {
  const nodes = [...input].sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const byName = new Map(nodes.map((node, index) => [node.name, index]));
  const outgoing = nodes.map(() => new Set<number>());
  const incoming = nodes.map(() => new Set<number>());
  for (const edge of edges) {
    const from = byName.get(edge.from);
    const to = byName.get(edge.to);
    if (from === undefined || to === undefined) continue;
    outgoing[from].add(to);
    incoming[to].add(from);
  }

  const indices = nodes.map(() => -1);
  const low = nodes.map(() => 0);
  const active = new Set<number>();
  const stack: number[] = [];
  const components: number[][] = [];
  let next = 0;
  const visit = (v: number): void => {
    indices[v] = low[v] = next++;
    stack.push(v);
    active.add(v);
    for (const w of [...outgoing[v]].sort((a, b) => a - b)) {
      if (indices[w] === -1) {
        visit(w);
        low[v] = Math.min(low[v], low[w]);
      } else if (active.has(w)) low[v] = Math.min(low[v], indices[w]);
    }
    if (low[v] !== indices[v]) return;
    const component: number[] = [];
    let w: number;
    do {
      w = stack.pop()!;
      active.delete(w);
      component.push(w);
    } while (w !== v);
    components.push(component);
  };
  nodes.forEach((_, v) => {
    if (indices[v] === -1) visit(v);
  });

  const componentOf = nodes.map(() => 0);
  components.forEach((members, c) =>
    members.forEach((v) => {
      componentOf[v] = c;
    }),
  );
  const predecessors = components.map(() => new Set<number>());
  outgoing.forEach((targets, v) =>
    targets.forEach((w) => {
      if (componentOf[v] !== componentOf[w])
        predecessors[componentOf[w]].add(componentOf[v]);
    }),
  );
  const ranks = components.map(() => -1);
  const firstRole = components.map((members) =>
    Math.min(...members.map((v) => role(nodes[v].type))),
  );
  const span = components.map(
    (members, c) =>
      Math.max(...members.map((v) => role(nodes[v].type))) - firstRole[c],
  );
  const rank = (c: number): number => {
    if (ranks[c] >= 0) return ranks[c];
    ranks[c] = Math.max(
      ...components[c].map((v) => role(nodes[v].type)),
      ...[...predecessors[c]].map((p) => rank(p) + span[p] + 1),
    );
    return ranks[c];
  };
  components.forEach((_, c) => rank(c));
  const layers: number[][] = [];
  nodes.forEach((_, v) => {
    const c = componentOf[v];
    const r = ranks[c] + role(nodes[v].type) - firstRole[c];
    (layers[r] ||= []).push(v);
  });
  const order = nodes.map((_, v) => v);
  for (let pass = 0; pass < 6; pass++) {
    const sweep = pass % 2 ? [...layers].reverse() : layers;
    for (const layer of sweep) {
      if (!layer) continue;
      const barycenter = (v: number): number => {
        const neighbours = [...(pass % 2 ? outgoing[v] : incoming[v])];
        return neighbours.length
          ? neighbours.reduce((sum, w) => sum + order[w], 0) / neighbours.length
          : order[v];
      };
      layer.sort((a, b) => barycenter(a) - barycenter(b) || a - b);
      layer.forEach((v, index) => {
        order[v] = index;
      });
    }
  }

  const x = new Map<number, number>();
  let left = 100;
  layers.forEach((layer, r) => {
    if (!layer?.length) return;
    x.set(r, left);
    left += Math.max(...layer.map((v) => nodes[v].width)) + 160;
  });
  const lanes = [...new Set(nodes.map((node) => node.lane ?? 0))].sort(
    (a, b) => a - b,
  );
  const result = new Map<string, { x: number; y: number }>();
  let top = 100;
  for (const lane of lanes) {
    let bottom = top;
    layers.forEach((layer, r) => {
      let y = top;
      for (const v of layer || []) {
        if ((nodes[v].lane ?? 0) !== lane) continue;
        result.set(nodes[v].name, { x: x.get(r)!, y });
        y += nodes[v].height + 64;
      }
      bottom = Math.max(bottom, y - 64);
    });
    top = Math.max(top + 140, bottom + 144);
  }
  return result;
}

export function connectionAnchors(
  from: { x: number; y: number; width: number; height: number },
  to: { x: number; y: number; width: number; height: number },
): { fromPoint: string; toPoint: string } {
  const dx = to.x + to.width / 2 - from.x - from.width / 2;
  const dy = to.y + to.height / 2 - from.y - from.height / 2;
  if (from === to) return { fromPoint: 'right', toPoint: 'top' };
  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { fromPoint: 'right', toPoint: 'left' }
      : { fromPoint: 'left', toPoint: 'right' };
  }
  return dy >= 0
    ? { fromPoint: 'bottom', toPoint: 'top' }
    : { fromPoint: 'top', toPoint: 'bottom' };
}
