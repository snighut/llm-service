import { z } from 'zod';
import { blueprintSchema, generationGraphSchema } from './generation.schemas';

const planIssueTagSchema = z.object({
  rule: z.enum([
    'duplicate_component_name',
    'unknown_endpoint',
    'unrelated_authority',
    'connection_limit',
    'orphan_component',
  ]),
});

export function generationPlanIssueRule(issue: z.ZodIssue) {
  const parsed = planIssueTagSchema.safeParse(
    issue.code === 'custom' ? issue.params : undefined,
  );
  return parsed.success ? parsed.data.rule : undefined;
}

function compiledBlueprintShape(maxComponents: number) {
  const graph = generationGraphSchema(maxComponents);
  const component = graph.shape.items.element;
  return blueprintSchema.extend({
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
  });
}

export function compiledFlowRepair(input: unknown, maxComponents: number) {
  const parsed = compiledBlueprintShape(maxComponents).safeParse(input);
  if (!parsed.success) return undefined;
  const names = parsed.data.components.map(({ name }) => name);
  const [firstName, ...otherNames] = names;
  if (firstName === undefined || new Set(names).size !== names.length)
    return undefined;
  const endpoint = z.enum([firstName, ...otherNames]);
  const flow = blueprintSchema.shape.criticalFlows.element;
  const reference = z.object({ from: endpoint, to: endpoint }).strict();
  const localReference = z.object({ component: endpoint }).strict();
  const flowCorrection = (original: z.infer<typeof flow>) => {
    const stepShape: Record<string, typeof reference | typeof localReference> =
      {};
    original.steps.forEach((step, index) => {
      stepShape[`step${index}`] =
        step.from === step.to ? localReference : reference;
    });
    return z
      .object({
        authority: endpoint,
        steps: z.object(stepShape).strict(),
        extraSteps: z
          .array(
            flow.shape.steps.element
              .extend({
                from: endpoint,
                to: endpoint,
                insertBefore: z
                  .number()
                  .int()
                  .min(0)
                  .max(original.steps.length),
              })
              .strict(),
          )
          .max(8 - original.steps.length),
      })
      .strict();
  };
  const flowShape: Record<string, ReturnType<typeof flowCorrection>> = {};
  const participating = new Set<string>();
  parsed.data.criticalFlows.forEach((original, index) => {
    flowShape[`flow${index}`] = flowCorrection(original);
    for (const step of original.steps) {
      if (step.from !== step.to) {
        participating.add(step.from);
        participating.add(step.to);
      }
    }
  });
  const schema = z.object({ flows: z.object(flowShape).strict() }).strict();
  return {
    plan: parsed.data,
    schema,
    missingComponents: parsed.data.components.flatMap(
      ({ name, type, context }, index) =>
        participating.has(name)
          ? []
          : [{ index, name, type, purpose: context.purpose }],
    ),
    apply(input: unknown) {
      const correction = schema.parse(input);
      return {
        ...parsed.data,
        criticalFlows: parsed.data.criticalFlows.map((original, flowIndex) => {
          const edit = correction.flows[`flow${flowIndex}`];
          if (!edit) throw new Error('Incomplete canonical flow correction');
          const additions = (position: number) =>
            edit.extraSteps
              .filter(({ insertBefore }) => insertBefore === position)
              .map(({ from, to, action }) => ({ from, to, action }));
          const steps = original.steps.flatMap((step, index) => {
            const corrected = edit.steps[`step${index}`];
            if (!corrected)
              throw new Error('Incomplete canonical step correction');
            const endpoints =
              'component' in corrected
                ? { from: corrected.component, to: corrected.component }
                : corrected;
            return [...additions(index), { ...step, ...endpoints }];
          });
          steps.push(...additions(original.steps.length));
          return { ...original, authority: edit.authority, steps };
        }),
      };
    },
  };
}

export function compiledBlueprintSchema(maxComponents: number) {
  return compiledBlueprintShape(maxComponents).superRefine((plan, ctx) => {
    const names = new Set<string>();
    plan.components.forEach((item, index) => {
      if (names.has(item.name)) {
        ctx.addIssue({
          code: 'custom',
          path: ['components', index, 'name'],
          message: 'Component names must be unique.',
          params: { rule: 'duplicate_component_name' },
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
          (step) => step.from === flow.authority || step.to === flow.authority,
        )
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['criticalFlows', index, 'authority'],
          message:
            'Authority must name a component participating in this flow.',
          params: { rule: 'unrelated_authority' },
        });
      }
      flow.steps.forEach((step, stepIndex) => {
        for (const endpoint of ['from', 'to'] as const) {
          if (!names.has(step[endpoint])) {
            ctx.addIssue({
              code: 'custom',
              path: ['criticalFlows', index, 'steps', stepIndex, endpoint],
              message: 'Endpoint must exactly match a declared component name.',
              params: { rule: 'unknown_endpoint' },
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
        params: { rule: 'connection_limit' },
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
            params: { rule: 'orphan_component' },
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
