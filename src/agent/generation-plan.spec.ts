import {
  compileBlueprint,
  compiledBlueprintSchema,
  compiledFlowRepair,
  generationPlanIssueRule,
} from './generation-plan';

const compiledPlanFixture = {
  name: 'Revision-safe notes',
  actors: ['Writer'],
  functionalRequirements: ['Save and read private notes'],
  nonFunctionalRequirements: [],
  scalabilityDecisions: [],
  entities: [],
  apis: [],
  asyncWorkflows: [],
  recommendedDesignTypes: ['Single-store application'],
  components: [
    { name: 'Client', type: 'web-app' as const },
    { name: 'Notes API', type: 'microservice' as const },
    { name: 'Notes Database', type: 'database' as const },
  ].map((item) => ({
    ...item,
    context: {
      purpose: 'Save and read private notes',
      mechanisms: ['Owner-scoped expected-revision writes'],
      limitations: 'Concurrent stale saves return conflicts',
      alternatives: 'Explicit collaborative merging',
      scalingPlan: 'Measure load before adding replicas',
    },
  })),
  criticalFlows: [
    {
      name: 'Save note',
      invariant: 'A stale save cannot overwrite a newer revision',
      authority: 'Notes Database',
      enforcement:
        'Compare ownerId and expectedRevision in the write transaction',
      recovery:
        'Read committed revision after reconnect; resolve conflicts explicitly',
      steps: [
        {
          from: 'Client',
          to: 'Client',
          action: 'Keep bounded unacknowledged edits',
        },
        {
          from: 'Client',
          to: 'Notes API',
          action: 'Save with expected revision',
        },
        {
          from: 'Notes API',
          to: 'Notes Database',
          action: 'Commit owner-scoped revision CAS',
        },
      ],
    },
    {
      name: 'Read note',
      invariant: 'Only the owner reads committed notes',
      authority: 'Notes Database',
      enforcement: 'Filter by noteId and ownerId',
      recovery: 'Retry bounded reads from the authority',
      steps: [
        { from: 'Client', to: 'Notes API', action: 'Read note' },
        {
          from: 'Notes API',
          to: 'Notes Database',
          action: 'Read by noteId and ownerId',
        },
        {
          from: 'Notes API',
          to: 'Client',
          action: 'Return committed revision',
        },
      ],
    },
  ],
};

function referenceCorrection(plan: {
  criticalFlows: typeof compiledPlanFixture.criticalFlows;
}) {
  const flows: Record<
    string,
    {
      authority: string;
      steps: Record<
        string,
        { from: string; to: string } | { component: string }
      >;
      extraSteps: Array<{
        from: string;
        to: string;
        action: string;
        insertBefore: number;
      }>;
    }
  > = {};
  plan.criticalFlows.forEach((flow, index) => {
    const steps: Record<
      string,
      { from: string; to: string } | { component: string }
    > = {};
    flow.steps.forEach(({ from, to }, stepIndex) => {
      steps[`step${stepIndex}`] =
        from === to ? { component: from } : { from, to };
    });
    flows[`flow${index}`] = {
      authority: flow.authority,
      steps,
      extraSteps: [],
    };
  });
  return { flows };
}

describe('faithful architecture plan compilation', () => {
  it('preserves every interaction, local operation and authority-bound guarantee without a second model pass', () => {
    const graph = compileBlueprint(compiledPlanFixture, 14);
    expect(graph.items).toHaveLength(3);
    expect(graph.connections).toEqual([
      { from: 'Client', to: 'Notes API', label: 'Save with expected revision' },
      {
        from: 'Notes API',
        to: 'Notes Database',
        label: 'Commit owner-scoped revision CAS',
      },
      { from: 'Client', to: 'Notes API', label: 'Read note' },
      {
        from: 'Notes API',
        to: 'Notes Database',
        label: 'Read by noteId and ownerId',
      },
      { from: 'Notes API', to: 'Client', label: 'Return committed revision' },
    ]);
    expect(graph.items[0].context.localOperations).toEqual([
      'Keep bounded unacknowledged edits',
    ]);
    expect(graph.items[2].context.flowContracts).toEqual(
      compiledPlanFixture.criticalFlows.map(
        ({ name, invariant, enforcement, recovery }) => ({
          name,
          invariant,
          enforcement,
          recovery,
        }),
      ),
    );
    expect(graph.connections.some((edge) => edge.from === edge.to)).toBe(false);
  });

  it.each([
    'unknown-endpoint',
    'duplicate-component',
    'unrelated-authority',
    'orphan',
    'component-limit',
  ])(
    'rejects an invalid plan before it can become a mutation: %s',
    (failure) => {
      const plan = structuredClone(compiledPlanFixture);
      if (failure === 'unknown-endpoint')
        plan.criticalFlows[0].steps[0].to = 'Missing';
      if (failure === 'duplicate-component') plan.components[1].name = 'Client';
      if (failure === 'unrelated-authority')
        plan.criticalFlows[0].authority = 'Missing';
      if (failure === 'orphan')
        plan.components.push({ ...plan.components[0], name: 'Unused Worker' });
      const result = compiledBlueprintSchema(
        failure === 'component-limit' ? 2 : 14,
      ).safeParse(plan);
      expect(result.success).toBe(false);
      if (!result.success && failure === 'unknown-endpoint') {
        expect(result.error.issues.map(generationPlanIssueRule)).toContain(
          'unknown_endpoint',
        );
      }
    },
  );

  it('constrains flow correction to the retained canonical inventory and rejects undeclared endpoints or component changes', () => {
    const plan = structuredClone(compiledPlanFixture);
    plan.criticalFlows[0].steps[1].to = 'Missing';
    const repair = compiledFlowRepair(plan, 14);
    const corrected = referenceCorrection(compiledPlanFixture);
    expect(repair?.plan).toEqual(plan);
    const invalid = structuredClone(corrected);
    invalid.flows.flow0.steps.step1 = { from: 'Client', to: 'Missing' };
    expect(repair?.schema.safeParse(invalid).success).toBe(false);
    expect(repair?.apply(corrected)).toEqual(compiledPlanFixture);
    expect(
      repair?.schema.safeParse({
        flows: {
          ...corrected.flows,
          flow0: {
            ...corrected.flows.flow0,
            steps: {
              ...corrected.flows.flow0.steps,
              step0: { from: 'Client', to: 'Notes API' },
            },
          },
        },
      }).success,
    ).toBe(false);
    expect(
      repair?.schema.safeParse({
        ...corrected,
        components: [],
      }).success,
    ).toBe(false);
    expect(
      repair?.schema.safeParse({
        flows: { flow0: corrected.flows.flow0 },
      }).success,
    ).toBe(false);
    expect(
      repair?.schema.safeParse({
        flows: {
          ...corrected.flows,
          flow0: { ...corrected.flows.flow0, steps: {} },
        },
      }).success,
    ).toBe(false);
    plan.components[1].name = plan.components[0].name;
    expect(compiledFlowRepair(plan, 14)).toBeUndefined();
  });

  it('adds a justified missing component interaction without erasing original operations or contracts', () => {
    const plan = {
      ...structuredClone(compiledPlanFixture),
      components: [
        ...compiledPlanFixture.components,
        {
          ...compiledPlanFixture.components[0],
          name: 'Revision Metrics',
          type: 'monitor' as const,
          context: {
            ...compiledPlanFixture.components[0].context,
            purpose: 'Observe stale revision conflicts',
          },
        },
      ],
    };
    const repair = compiledFlowRepair(plan, 14);
    expect(repair?.missingComponents).toEqual([
      {
        index: 3,
        name: 'Revision Metrics',
        type: 'monitor',
        purpose: 'Observe stale revision conflicts',
      },
    ]);
    const corrected = referenceCorrection(plan);
    const extra = {
      from: 'Notes API',
      to: 'Revision Metrics',
      action: 'Record stale-save conflict counters',
      insertBefore: 3,
    };
    corrected.flows.flow0.extraSteps.push(extra);
    const complete = repair?.apply(corrected);
    expect(complete?.components).toEqual(plan.components);
    expect(complete?.criticalFlows[0].steps.slice(0, 3)).toEqual(
      plan.criticalFlows[0].steps,
    );
    expect(complete?.criticalFlows[0]).toMatchObject({
      invariant: plan.criticalFlows[0].invariant,
      enforcement: plan.criticalFlows[0].enforcement,
      recovery: plan.criticalFlows[0].recovery,
    });
    expect(compileBlueprint(complete, 14).connections).toContainEqual({
      from: extra.from,
      to: extra.to,
      label: extra.action,
    });
    corrected.flows.flow0.extraSteps = Array.from({ length: 6 }, () => extra);
    expect(repair?.schema.safeParse(corrected).success).toBe(false);
  });

  it('shares an interaction across flows without duplicating its saved edge or losing either contract', () => {
    const plan = structuredClone(compiledPlanFixture);
    plan.criticalFlows[1].steps.push(plan.criticalFlows[0].steps[1]);
    const graph = compileBlueprint(plan, 14);
    expect(graph.connections).toHaveLength(5);
    expect(graph.items[2].context.flowContracts).toHaveLength(2);
  });
});
