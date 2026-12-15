import { z } from 'zod';
import { blueprintSchema, generationGraphSchema } from './generation.schemas';

export function compiledBlueprintSchema(maxComponents: number) {
  const graph = generationGraphSchema(maxComponents);
  const component = graph.shape.items.element;
  return blueprintSchema
    .extend({
      name: graph.shape.name,
      description: graph.shape.description,
      components: z
        .array(
          component.extend({
            context: component.shape.context.omit({
              flowContracts: true,
              localOperations: true,
            }),
          }),
        )
        .min(1)
        .max(maxComponents),
    })
    .superRefine((plan, ctx) => {
      const names = new Set<string>();
      plan.components.forEach((item, index) => {
        if (names.has(item.name)) {
          ctx.addIssue({
            code: 'custom',
            path: ['components', index, 'name'],
            message: 'Component names must be unique.',
          });
        }
        names.add(item.name);
      });
      const connected = new Set<string>();
      const edges = new Set<string>();
      plan.criticalFlows.forEach((flow, index) => {
        if (
          !names.has(flow.authority) ||
          !flow.steps.some(
            (step) =>
              step.from === flow.authority || step.to === flow.authority,
          )
        ) {
          ctx.addIssue({
            code: 'custom',
            path: ['criticalFlows', index, 'authority'],
            message:
              'Authority must name a component participating in this flow.',
          });
        }
        flow.steps.forEach((step, stepIndex) => {
          for (const endpoint of ['from', 'to'] as const) {
            if (!names.has(step[endpoint])) {
              ctx.addIssue({
                code: 'custom',
                path: ['criticalFlows', index, 'steps', stepIndex, endpoint],
                message:
                  'Endpoint must exactly match a declared component name.',
              });
            }
          }
          if (step.from !== step.to) {
            connected.add(step.from);
            connected.add(step.to);
            edges.add(JSON.stringify([step.from, step.to, step.action]));
          }
        });
      });
      if (edges.size > maxComponents * 3) {
        ctx.addIssue({
          code: 'custom',
          path: ['criticalFlows'],
          message: 'Distinct interactions exceed the graph connection limit.',
        });
      }
      if (plan.components.length > 1) {
        plan.components.forEach((item, index) => {
          if (!connected.has(item.name)) {
            ctx.addIssue({
              code: 'custom',
              path: ['components', index, 'name'],
              message:
                'Each component must participate in an interaction; keep local algorithms inside their owning component.',
            });
          }
        });
      }
    });
}

export type CompiledBlueprint = z.infer<
  ReturnType<typeof compiledBlueprintSchema>
>;

export function compileBlueprint(
  input: unknown,
  maxComponents: number,
): z.infer<ReturnType<typeof generationGraphSchema>> {
  const plan = compiledBlueprintSchema(maxComponents).parse(input);
  const edges = new Map<string, { from: string; to: string; label: string }>();
  const local = new Map<string, Set<string>>();
  for (const flow of plan.criticalFlows) {
    for (const step of flow.steps) {
      if (step.from === step.to) {
        const actions = local.get(step.from) ?? new Set<string>();
        actions.add(step.action);
        local.set(step.from, actions);
      } else {
        const edge = { from: step.from, to: step.to, label: step.action };
        edges.set(JSON.stringify([edge.from, edge.to, edge.label]), edge);
      }
    }
  }
  return generationGraphSchema(maxComponents).parse({
    name: plan.name,
    description: plan.description,
    items: plan.components.map((item) => ({
      ...item,
      context: {
        ...item.context,
        flowContracts: plan.criticalFlows
          .filter((flow) => flow.authority === item.name)
          .map(({ name, invariant, enforcement, recovery }) => ({
            name,
            invariant,
            enforcement,
            recovery,
          })),
        localOperations: [...(local.get(item.name) ?? [])],
      },
    })),
    connections: [...edges.values()],
  });
}
