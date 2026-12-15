import { z } from 'zod';
import { isDeepStrictEqual } from 'node:util';
import {
  generationGraphSchema,
  generationRepairSchema,
} from './generation.schemas';

type Graph = z.infer<ReturnType<typeof generationGraphSchema>>;
type Repair = z.infer<ReturnType<typeof generationRepairSchema>>;

type RepairIssueCode =
  | 'no_change'
  | 'conflicting_components'
  | 'unknown_component_removal'
  | 'unknown_connection_removal'
  | 'duplicate_connection'
  | 'dangling_connection'
  | 'component_limit'
  | 'connection_limit';

export class GenerationRepairError extends Error {
  readonly issueCodes: RepairIssueCode[];

  constructor(issues: Array<{ code: RepairIssueCode; message: string }>) {
    const grouped = new Map<RepairIssueCode, string>();
    for (const issue of issues) {
      if (!grouped.has(issue.code)) grouped.set(issue.code, issue.message);
    }
    super([...grouped.values()].join('\n'));
    this.name = 'GenerationRepairError';
    this.issueCodes = [...grouped.keys()];
  }
}

export function projectRepairBase(
  value: unknown,
  maxComponents: number,
): Graph {
  const saved = z
    .object({
      name: z.string(),
      description: z.string().optional(),
      items: z.array(
        z
          .object({
            name: z.string(),
            type: z.string().optional(),
            uidata: z.object({ type: z.string() }).optional(),
            context: z.unknown(),
          })
          .transform(({ uidata, type, ...item }) => ({
            ...item,
            type: type ?? uidata?.type,
          })),
      ),
      connections: z.array(
        z
          .object({
            from: z.object({ name: z.string() }),
            to: z.object({ name: z.string() }),
            name: z.string().optional(),
            label: z.string().optional(),
          })
          .transform((edge) => ({
            from: edge.from.name,
            to: edge.to.name,
            label: edge.label ?? edge.name,
          })),
      ),
    })
    .parse(value);
  return generationGraphSchema(maxComponents).parse(saved);
}

export function applyGenerationRepair(
  base: Graph,
  repair: Repair,
  maxComponents: number,
): Graph {
  const items = new Map(base.items.map((item) => [item.name, item]));
  if (items.size !== base.items.length)
    throw new Error('Ambiguous component names in repair base');
  if (
    !repair.upsertItems.length &&
    !repair.removeItems.length &&
    !repair.addConnections.length &&
    !repair.removeConnections.length
  ) {
    throw new GenerationRepairError([
      {
        code: 'no_change',
        message: 'A repair must contain an explicit change',
      },
    ]);
  }
  const issues: Array<{ code: RepairIssueCode; message: string }> = [];
  const removals = new Set(repair.removeItems);
  const upserts = new Set(repair.upsertItems.map((item) => item.name));
  if (
    removals.size !== repair.removeItems.length ||
    upserts.size !== repair.upsertItems.length ||
    [...upserts].some((name) => removals.has(name))
  ) {
    issues.push({
      code: 'conflicting_components',
      message: 'Repair contains duplicate or conflicting component changes',
    });
  }
  for (const name of removals) {
    if (!items.delete(name))
      issues.push({
        code: 'unknown_component_removal',
        message: `Repair removes an unknown component: ${name}`,
      });
  }
  for (const item of repair.upsertItems) items.set(item.name, item);
  const key = (edge: Graph['connections'][number]) =>
    JSON.stringify([edge.from, edge.to, edge.label]);
  const edges = new Map(base.connections.map((edge) => [key(edge), edge]));
  for (const edge of repair.removeConnections) {
    if (!edges.delete(key(edge)))
      issues.push({
        code: 'unknown_connection_removal',
        message: `Repair removes an unknown connection: ${key(edge)}. Copy an exact existing labeled connection.`,
      });
  }
  for (const [id, edge] of edges) {
    if (removals.has(edge.from) || removals.has(edge.to)) edges.delete(id);
  }
  for (const edge of repair.addConnections) {
    if (edges.has(key(edge)))
      issues.push({
        code: 'duplicate_connection',
        message: `Repair adds a duplicate connection: ${key(edge)}. Omit existing connections; to relabel one, remove its exact old label first.`,
      });
    edges.set(key(edge), edge);
  }
  for (const edge of edges.values()) {
    if (!items.has(edge.from) || !items.has(edge.to)) {
      issues.push({
        code: 'dangling_connection',
        message: `Repair references an unknown component: ${key(edge)}`,
      });
    }
  }
  if (items.size < 1 || items.size > maxComponents)
    issues.push({
      code: 'component_limit',
      message: `Repair would leave ${items.size} components; the allowed range is 1-${maxComponents}. Explicitly remove an unnecessary component when adding one at capacity.`,
    });
  if (edges.size > maxComponents * 3)
    issues.push({
      code: 'connection_limit',
      message: `Repair would leave ${edges.size} connections; the limit is ${maxComponents * 3}.`,
    });
  if (issues.length) throw new GenerationRepairError(issues);
  const graph = generationGraphSchema(maxComponents).parse({
    ...base,
    items: [...items.values()],
    connections: [...edges.values()],
  });
  if (
    isDeepStrictEqual(graph.items, base.items) &&
    isDeepStrictEqual(graph.connections, base.connections)
  ) {
    throw new GenerationRepairError([
      {
        code: 'no_change',
        message: 'The repair does not change the saved graph',
      },
    ]);
  }
  return graph;
}
