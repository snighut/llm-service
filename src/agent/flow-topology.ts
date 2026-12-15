interface FlowNode {
  name: string;
  type: string;
  context?: unknown;
}

interface FlowEdge {
  from?: string;
  to?: string;
  label: string;
}

const computeTypes = new Set([
  'microservice',
  'service',
  'backend',
  'lambda',
  'server',
  'container',
]);
const readOperation =
  /read|fetch|retrieve|load|query|lookup|hydrate|select|miss|merge|following|followers|authoritative/i;
const persistentRead =
  /\b(cache[- ]aside|materializ\w*|projection|authoritative|hydrat\w*|catalog|products?|timeline|feeds?|posts?|tweets?|profiles?|documents?|revisions?|orders?|payments?|inventory)\b/i;

export function evaluateFlowTopology(
  query: string,
  nodes: FlowNode[],
  edges: FlowEdge[],
): string[] {
  const issues: string[] = [];
  const names = new Map(nodes.map((node) => [node.name.toLowerCase(), node]));
  const outgoing = (node: FlowNode) =>
    edges.filter(
      (edge) => edge.from?.toLowerCase() === node.name.toLowerCase(),
    );
  const target = (edge: FlowEdge) => names.get(edge.to?.toLowerCase() ?? '');
  const compute = (node: FlowNode) => computeTypes.has(node.type.toLowerCase());
  const reachable = (
    start: FlowNode,
    destination: (node: FlowNode) => boolean,
    readsOnly = false,
  ) => {
    const visited = new Set([start.name.toLowerCase()]);
    const pending = [start];
    while (pending.length) {
      for (const edge of outgoing(pending.shift()!)) {
        if (readsOnly && !readOperation.test(edge.label)) continue;
        const next = target(edge);
        if (!next || visited.has(next.name.toLowerCase())) continue;
        if (destination(next)) return true;
        visited.add(next.name.toLowerCase());
        if (compute(next)) pending.push(next);
      }
    }
    return false;
  };
  for (const node of nodes) {
    if (
      compute(node) &&
      outgoing(node).some((edge) => {
        const cache = target(edge);
        return (
          cache?.type.toLowerCase() === 'cache' &&
          readOperation.test(edge.label) &&
          persistentRead.test(
            `${node.name} ${cache.name} ${edge.label} ${JSON.stringify(node.context ?? {})} ${JSON.stringify(cache.context ?? {})}`,
          )
        );
      }) &&
      !reachable(node, (next) => next.type.toLowerCase() === 'database', true)
    ) {
      issues.push(
        `${node.name} accesses a cache but has no directed read/hydration path to authoritative data through its owning service or database.`,
      );
    }
    if (
      /^(text[ -]?box|button|form)$/i.test(node.name) &&
      edges.some(
        (edge) =>
          edge.from?.toLowerCase() === node.name.toLowerCase() ||
          edge.to?.toLowerCase() === node.name.toLowerCase(),
      )
    ) {
      issues.push(
        `${node.name} is a UI widget, not a deployed architecture responsibility; represent its requests through the actual client.`,
      );
    }
  }
  if (
    !/\b(twitter|instagram|microblog|social.?network|news.?feed|home.?timeline|follower.?feed)\b/i.test(
      query,
    )
  )
    return issues;

  const description = (node: FlowNode) =>
    `${node.name} ${JSON.stringify(node.context ?? {})}`;
  const readers = nodes.filter(
    (node) =>
      compute(node) &&
      /timeline|feed/i.test(node.name) &&
      !/worker|fanout|relay/i.test(node.name),
  );
  const postOwner = (node: FlowNode) =>
    (compute(node) || node.type.toLowerCase() === 'database') &&
    /posts?|tweets?/i.test(description(node));
  const graphOwner = (node: FlowNode) =>
    (compute(node) || node.type.toLowerCase() === 'database') &&
    /follow|social.?graph|relationship/i.test(description(node));
  for (const reader of readers) {
    if (!reachable(reader, postOwner, true)) {
      issues.push(
        `${reader.name} is missing a directed authoritative post-read/hydration path; feed IDs and component descriptions alone cannot return visible posts.`,
      );
    }
    if (!reachable(reader, graphOwner, true)) {
      issues.push(
        `${reader.name} is missing a directed following/relationship lookup for timeline selection and current visibility checks.`,
      );
    }
  }
  const brokers = nodes.filter((node) =>
    ['queue', 'message-queue'].includes(node.type.toLowerCase()),
  );
  if (
    brokers.length &&
    /fanout|fan-out|materializ/i.test(nodes.map(description).join(' '))
  ) {
    const consumers = brokers.flatMap((broker) =>
      outgoing(broker)
        .map(target)
        .filter((node): node is FlowNode => !!node && compute(node)),
    );
    if (
      !consumers.some(
        (consumer) =>
          reachable(consumer, graphOwner, true) &&
          reachable(consumer, (node) => node.type.toLowerCase() === 'cache'),
      )
    ) {
      issues.push(
        'Materialized follower feeds lack a broker consumer that enumerates followers and writes bounded feed state; a queue-to-service edge alone is not fanout.',
      );
    }
  }
  return issues;
}
