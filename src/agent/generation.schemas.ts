import { z } from 'zod';

const text = z.string().trim().min(1).max(1000);
const strings = z.array(text).max(40);
const criticalFlowSchema = z.object({
  name: z.string().trim().min(1).max(64),
  invariant: z.string().trim().min(1).max(200),
  authority: z.string().trim().min(1).max(80),
  enforcement: z.string().trim().min(1).max(200),
  steps: z
    .array(
      z.object({
        from: z.string().trim().min(1).max(64),
        to: z.string().trim().min(1).max(64),
        action: z.string().trim().min(1).max(80),
      }),
    )
    .min(1)
    .max(8),
  recovery: z.string().trim().min(1).max(200),
});

export const designComponentTypeSchema = z.enum([
  'api-gateway',
  'microservice',
  'database',
  'cache',
  'message-queue',
  'load-balancer',
  'storage',
  'cdn',
  'lambda',
  'container',
  'kubernetes',
  'cloud',
  'server',
  'user',
  'mobile-app',
  'web-app',
  'firewall',
  'monitor',
  'text-box',
  'service',
  'gateway',
  'frontend',
  'backend',
  'queue',
  'other',
]);

export const generationMechanismsSchema = z
  .array(
    z
      .string()
      .trim()
      .min(1)
      .max(160)
      .describe(
        'Concrete algorithm, data key, correctness rule or failure behavior implemented by this component',
      ),
  )
  .min(1)
  .max(2);

export function generationGraphSchema(maxComponents: number) {
  const name = z.string().trim().min(1).max(64);
  const clause = z.string().trim().min(1).max(120);
  return z
    .object({
      name: z.string().trim().min(1).max(100),
      description: z.string().max(280).optional(),
      items: z
        .array(
          z
            .object({
              name,
              type: designComponentTypeSchema.exclude([
                'service',
                'gateway',
                'frontend',
                'backend',
                'queue',
                'other',
                'text-box',
              ]),
              context: z
                .object({
                  purpose: clause,
                  mechanisms: generationMechanismsSchema,
                  limitations: clause.max(80),
                  alternatives: clause.max(80),
                  scalingPlan: clause,
                  flowContracts: z
                    .array(
                      criticalFlowSchema.omit({ authority: true, steps: true }),
                    )
                    .max(4)
                    .optional(),
                  localOperations: z
                    .array(z.string().trim().min(1).max(80))
                    .max(32)
                    .optional(),
                })
                .strict(),
            })
            .strict(),
        )
        .min(1)
        .max(maxComponents),
      connections: z
        .array(
          z
            .object({
              from: name,
              to: name,
              label: z.string().trim().min(1).max(80),
            })
            .strict(),
        )
        .max(maxComponents * 3),
    })
    .strict();
}

export function generationRepairSchema(maxComponents: number) {
  const graph = generationGraphSchema(maxComponents);
  return z
    .object({
      designId: z.string().uuid(),
      upsertItems: z.array(graph.shape.items.element).max(maxComponents),
      removeItems: z.array(z.string().trim().min(1).max(64)).max(maxComponents),
      addConnections: graph.shape.connections,
      removeConnections: graph.shape.connections,
    })
    .strict();
}

export const blueprintSchema = z.object({
  actors: strings.min(1),
  functionalRequirements: strings.min(1),
  nonFunctionalRequirements: strings,
  scalabilityDecisions: strings,
  entities: z
    .array(
      z.object({
        name: text,
        purpose: text,
        keyFields: strings,
      }),
    )
    .max(40),
  apis: z
    .array(
      z.object({
        name: text,
        method: text,
        path: text,
        purpose: text,
        request: z.record(z.string(), z.unknown()).optional(),
        responseMetadata: z.record(z.string(), z.unknown()).optional(),
      }),
    )
    .max(40),
  asyncWorkflows: z
    .array(
      z.object({
        name: text,
        trigger: text,
        queueOrStream: text,
        consumers: strings,
        outcome: text,
      }),
    )
    .max(20),
  criticalFlows: z.array(criticalFlowSchema).min(1).max(4),
  recommendedDesignTypes: strings,
});

export const refinementSchema = z.object({
  directives: z.array(text).min(1).max(8),
});

export const validationSchema = z.object({
  score: z.number().int().min(0).max(100),
  passed: z.boolean(),
  missingRequirements: strings,
  gaps: strings,
  recommendations: strings,
});
