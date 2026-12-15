import { z } from 'zod';
import {
  generationGraphSchema,
  generationRepairSchema,
} from './generation.schemas';

type Graph = z.infer<ReturnType<typeof generationGraphSchema>>;
type Repair = z.infer<ReturnType<typeof generationRepairSchema>>;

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
    throw new Error('A repair must contain an explicit change');
  }
  const removals = new Set(repair.removeItems);
  const upserts = new Set(repair.upsertItems.map((item) => item.name));
  if (
    removals.size !== repair.removeItems.length ||
    upserts.size !== repair.upsertItems.length ||
    [...upserts].some((name) => removals.has(name))
  ) {
    throw new Error(
      'Repair contains duplicate or conflicting component changes',
    );
  }
  for (const name of removals) {
    if (!items.delete(name))
      throw new Error('Repair removes an unknown component');
  }
  for (const item of repair.upsertItems) items.set(item.name, item);
  const key = (edge: Graph['connections'][number]) =>
    JSON.stringify([edge.from, edge.to, edge.label]);
  const edges = new Map(base.connections.map((edge) => [key(edge), edge]));
  for (const edge of repair.removeConnections) {
    if (!edges.delete(key(edge)))
      throw new Error('Repair removes an unknown connection');
  }
  for (const [id, edge] of edges) {
    if (removals.has(edge.from) || removals.has(edge.to)) edges.delete(id);
  }
  for (const edge of repair.addConnections) {
    if (edges.has(key(edge)))
      throw new Error('Repair adds a duplicate connection');
    edges.set(key(edge), edge);
  }
  for (const edge of edges.values()) {
    if (!items.has(edge.from) || !items.has(edge.to)) {
      throw new Error('Repair references an unknown component');
    }
  }
  return generationGraphSchema(maxComponents).parse({
    ...base,
    items: [...items.values()],
    connections: [...edges.values()],
  });
}
