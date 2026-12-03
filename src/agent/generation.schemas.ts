import { z } from 'zod';

const text = z.string().trim().min(1).max(1000);
const strings = z.array(text).max(40);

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
