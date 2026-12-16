import { Test } from '@nestjs/testing';
import { Logger } from '@nestjs/common';
import { AgentService } from './agent.service';
import { AgentTraceService } from './agent-trace.service';
import { DesignToolsService } from './tools/design-tools.service';
import { RagService } from '../llm/rag.service';
import { blueprintSchema } from './generation.schemas';
import type { DesignToolRuntime, GenerationProgress } from './generation.types';
import { GenerationError } from './generation.error';
import { GenerationRepairError } from './generation-repair';
import { createChatModel, llmProvider } from '../llm/provider';
import { plainToInstance } from 'class-transformer';
import { GenerateDesignDto } from './dto/generate-design.dto';
import { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';

const mockModelInvoke = jest.fn<
  Promise<{ content: string }>,
  [string, { signal?: AbortSignal }?]
>();
const mockDesignerInvoke = jest.fn<
  Promise<{ output: string; intermediateSteps: unknown[] }>,
  [{ input: string; chat_history: unknown[] }, { signal?: AbortSignal }?]
>();

jest.mock('../llm/provider', () => ({
  createChatModel: jest.fn(() => ({
    invoke: mockModelInvoke,
    bindTools: jest.fn(() => ({ invoke: mockModelInvoke })),
  })),
  resolveTextProvider: jest.fn((provider: string) => provider),
  llmProvider: jest.fn(() => 'openai'),
}));
jest.mock('@langchain/classic/agents', () => ({
  createToolCallingAgent: jest.fn(),
  AgentExecutor: jest
    .fn()
    .mockImplementation(() => ({ invoke: mockDesignerInvoke })),
}));

const userId = 'synthetic-user';
const designId = '45dbe659-62db-491c-b3be-b92fe25cb22b';
const sourceId = '6b9a2c6e-ece5-4c3f-8bf6-46ce65f6a0fa';
const blueprint = {
  actors: ['User'],
  functionalRequirements: ['Manage todos'],
  nonFunctionalRequirements: [],
  scalabilityDecisions: [],
  entities: [],
  apis: [],
  asyncWorkflows: [],
  criticalFlows: [
    {
      name: 'Save todo',
      invariant: 'Only the owner can change a todo',
      authority: 'Todo Database',
      enforcement: 'Update by todoId and ownerId in one transaction',
      steps: [
        { from: 'User', to: 'Todo API', action: 'Save authenticated todo' },
        {
          from: 'Todo API',
          to: 'Todo Database',
          action: 'Commit owner-scoped todo',
        },
      ],
      recovery: 'Read committed todo after reconnecting',
    },
  ],
  recommendedDesignTypes: ['monolith'],
};
const design = {
  id: designId,
  name: 'Todo draft',
  items: [{ name: 'Todo API', type: 'microservice' }],
  connections: [],
};
const draft = {
  designId,
  name: design.name,
  componentsCount: 1,
  connectionsCount: 0,
};
const validation = {
  score: 90,
  passed: true,
  missingRequirements: [],
  gaps: [],
  recommendations: [],
};

describe('design generation orchestration', () => {
  let service: AgentService;
  let trace: AgentTraceService;
  let toolRuntime: DesignToolRuntime;
  const tools = {
    getAllTools: jest.fn((_token, _mode, runtime: DesignToolRuntime) => {
      toolRuntime = runtime;
      return [];
    }),
    fetchDesignById: jest.fn(),
    attachDesignContext: jest.fn<
      Promise<void>,
      [string, string, Record<string, unknown>, DesignToolRuntime?]
    >(),
  };
  const rag = {
    getRelevantDocuments: jest.fn(),
    getArchitectureEvidence: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    delete process.env.DESIGN_LLM_PROVIDER;
    delete process.env.DESIGN_TARGETED_REPAIR_ENABLED;
    delete process.env.DESIGN_COMPILE_FLOWS;
    mockModelInvoke
      .mockReset()
      .mockResolvedValue({ content: JSON.stringify(blueprint) });
    tools.fetchDesignById.mockResolvedValue(design);
    tools.attachDesignContext.mockResolvedValue(undefined);
    mockDesignerInvoke.mockReset().mockImplementation(() => {
      toolRuntime.onMutation?.({
        ...draft,
        operation: toolRuntime.targetDesignId ? 'update' : 'create',
      });

      return Promise.resolve({
        output: 'A model-supplied ID is not authoritative',
        intermediateSteps: [],
      });
    });
    const module = await Test.createTestingModule({
      providers: [
        AgentService,
        AgentTraceService,
        { provide: DesignToolsService, useValue: tools },
        { provide: RagService, useValue: rag },
      ],
    }).compile();
    service = module.get(AgentService);
    trace = module.get(AgentTraceService);
    service['validateDesignAgainstRequirements'] = jest
      .fn()
      .mockResolvedValue(validation);
  });

  it('corrects one invalid targeted repair before writing using the actual rejection diagnostics', async () => {
    process.env.DESIGN_TARGETED_REPAIR_ENABLED = 'true';
    service['validateDesignAgainstRequirements'] = jest
      .fn()
      .mockResolvedValueOnce({
        ...validation,
        passed: false,
        score: 0,
        recommendations: ['Fix the missing storage path'],
      })
      .mockResolvedValue(validation);
    let calls = 0;
    mockDesignerInvoke.mockImplementation(() => {
      calls++;
      if (calls === 2)
        return Promise.reject(
          new GenerationRepairError([
            {
              code: 'duplicate_connection',
              message: 'Omit the existing labeled connection',
            },
            {
              code: 'component_limit',
              message: 'Adding at capacity requires an explicit removal',
            },
          ]),
        );
      toolRuntime.onMutation?.({
        ...draft,
        operation: calls === 1 ? 'create' : 'update',
      });
      return Promise.resolve({ output: 'Saved', intermediateSteps: [] });
    });
    const result = await service.generateDesign(
      { query: 'Design a todo app', options: { maxRefinementCycles: 1 } },
      'synthetic-nonworking-token',
      userId,
    );
    expect(result.status).toBe('validated');
    expect(mockDesignerInvoke).toHaveBeenCalledTimes(3);
    expect(mockDesignerInvoke.mock.calls[2][0].input).toContain(
      'The preceding repair was rejected BEFORE writing',
    );
    expect(mockDesignerInvoke.mock.calls[2][0].input).toContain(
      'Adding at capacity requires an explicit removal',
    );
    expect(result.metadata.refinementCyclesUsed).toBe(1);
  });

  it.each([
    'second-rejection',
    'transport-error',
    'already-committed',
  ] as const)(
    'does not retry indefinitely, retry transport failures, or retry a committed repair: %s',
    async (failure) => {
      process.env.DESIGN_TARGETED_REPAIR_ENABLED = 'true';
      service['validateDesignAgainstRequirements'] = jest
        .fn()
        .mockResolvedValue({ ...validation, passed: false, score: 0 });
      let calls = 0;
      mockDesignerInvoke.mockImplementation(() => {
        calls++;
        if (calls === 1 || failure === 'already-committed') {
          toolRuntime.onMutation?.({
            ...draft,
            operation: calls === 1 ? 'create' : 'update',
          });
        }
        if (calls > 1) {
          if (failure === 'transport-error')
            return Promise.reject(Error('Synthetic transport failure'));
          return Promise.reject(
            new GenerationRepairError([
              {
                code: 'component_limit',
                message: 'Repair exceeds the component limit',
              },
            ]),
          );
        }
        return Promise.resolve({ output: 'Saved', intermediateSteps: [] });
      });
      await expect(
        service.generateDesign(
          { query: 'Design a todo app', options: { maxRefinementCycles: 1 } },
          'synthetic-nonworking-token',
          userId,
        ),
      ).rejects.toBeInstanceOf(GenerationError);
      expect(mockDesignerInvoke).toHaveBeenCalledTimes(
        failure === 'second-rejection' ? 3 : 2,
      );
    },
  );

  it.each([
    'unknown-endpoint',
    'unrelated-authority',
    'orphan',
    'invalid-correction',
  ])(
    'uses one constrained flow-only correction, preserves the blueprint and rejects unresolved plans: %s',
    async (failure) => {
      const plan = {
        ...blueprint,
        name: 'Owned todo plan',
        components: ['User', 'Todo API', 'Todo Database'].map(
          (name, index) => ({
            name,
            type:
              index === 0
                ? 'web-app'
                : index === 1
                  ? 'microservice'
                  : 'database',
            context: {
              purpose: 'Manage owner-scoped todos',
              mechanisms: ['Check ownerId and revision on writes'],
              limitations: 'Single-store transactions',
              alternatives: 'Explicit collaborative merging',
              scalingPlan: 'Measure load before scaling',
            },
          }),
        ),
      };
      const invalid = structuredClone(plan);
      if (failure === 'orphan') invalid.criticalFlows[0].steps.shift();
      else if (failure === 'unrelated-authority')
        invalid.criticalFlows[0].authority = 'Undeclared Authority';
      else invalid.criticalFlows[0].steps[0].to = 'Undeclared Endpoint';
      const correctedFlow = (
        failure === 'invalid-correction' || failure === 'orphan'
          ? invalid
          : plan
      ).criticalFlows[0];
      const corrected = {
        flows: {
          flow0: {
            authority: correctedFlow.authority,
            steps: Object.fromEntries(
              correctedFlow.steps.map(
                (
                  { from, to },
                  index,
                ): [string, { from: string; to: string }] => [
                  `step${index}`,
                  { from, to },
                ],
              ),
            ),
            extraSteps:
              failure === 'orphan'
                ? [{ ...plan.criticalFlows[0].steps[0], insertBefore: 0 }]
                : [],
          },
        },
      };
      mockModelInvoke
        .mockReset()
        .mockResolvedValueOnce({ content: JSON.stringify(invalid) })
        .mockResolvedValueOnce({ content: JSON.stringify(corrected) });
      const result = service['generateBlueprint'](
        'Design owner-scoped todos',
        '',
        service['buildContextDossier']('Design owner-scoped todos', ''),
        {},
        { maxComponents: 14 },
      );
      if (failure === 'invalid-correction')
        await expect(result).rejects.toThrow('invalid structured output');
      else await expect(result).resolves.toEqual(plan);
      expect(mockModelInvoke).toHaveBeenCalledTimes(2);
      const correctionPrompt = mockModelInvoke.mock.calls[1][0];
      expect(correctionPrompt).toContain(
        'Return each original flow exactly once',
      );
      expect(correctionPrompt).toContain('"previousFlows"');
      expect(correctionPrompt).not.toContain('"previousResponse"');
      expect(tools.getAllTools).not.toHaveBeenCalled();
    },
  );

  it('uses local public evidence across generation providers without making references into requirements', async () => {
    const evidence = {
      corpusVersion: 'synthetic-version',
      embeddingFingerprint: 'qwen:synthetic-embedding',
      strategy: 'dense-sparse-rrf-constraint-diversity',
      context:
        '[K:media-origin] Social media feed fanout counterexample; not a todo requirement.',
      citations: [
        {
          id: 'K:media-origin',
          patternId: 'media-origin',
          title: 'Media origin',
          url: 'https://example.com/media',
          section: 'Origins',
        },
      ],
      gaps: ['Scale unspecified'],
    };
    rag.getArchitectureEvidence.mockResolvedValue(evidence);
    const result = await service.generateDesign(
      {
        query: 'Design a todo app',
        options: { enableRagContext: true, maxRefinementCycles: 0 },
      },
      'synthetic-nonworking-token',
      userId,
    );
    expect(rag.getRelevantDocuments).not.toHaveBeenCalled();
    expect(rag.getArchitectureEvidence).toHaveBeenCalledWith(
      'Design a todo app',
      expect.any(AbortSignal),
    );
    expect(result.metadata.retrieval?.citations).toEqual(evidence.citations);
    const context = tools.attachDesignContext.mock.calls[0][2];
    expect(context.retrievalEvidence).toEqual(evidence);
    expect(context.contextDossier).toMatchObject({
      domainSignals: [],
    });
    expect(mockDesignerInvoke.mock.calls[0][0].input).toContain(
      'REFERENCE DATA ONLY',
    );
  });

  it('fails before mutation if requested architecture retrieval is unavailable', async () => {
    rag.getArchitectureEvidence.mockRejectedValue(
      new Error('Architecture retrieval is unavailable'),
    );
    await expect(
      service.generateDesign(
        { query: 'Design a todo app', options: { enableRagContext: true } },
        'synthetic-nonworking-token',
        userId,
      ),
    ).rejects.toThrow('Design generation failed');
    expect(mockDesignerInvoke).not.toHaveBeenCalled();
  });

  it.each([
    [90, false, 'draft'],
    [84, true, 'draft'],
    [90, true, 'validated'],
  ])(
    'requires both passing checks and the score threshold (%s, %s)',
    async (score, passed, status) => {
      service['validateDesignAgainstRequirements'] = jest
        .fn()
        .mockResolvedValue({ ...validation, score, passed });
      const result = await service.generateDesign(
        { query: 'Design a todo app', options: { maxRefinementCycles: 0 } },
        'synthetic-nonworking-token',
        userId,
      );
      expect(result.status).toBe(status);
      expect(result.metadata.thresholdMet).toBe(status === 'validated');
      expect(createChatModel).toHaveBeenLastCalledWith(
        'qwen',
        expect.objectContaining({ maxRetries: 0 }),
      );
      expect(rag.getRelevantDocuments).not.toHaveBeenCalled();
      expect(llmProvider).not.toHaveBeenCalled();
    },
  );

  it('does not present skipped validation as a passing score', async () => {
    const result = await service.generateDesign(
      { query: 'Design a todo app', options: { enableValidationLoop: false } },
      'synthetic-nonworking-token',
      userId,
    );
    expect(result).toMatchObject({
      status: 'draft',
      validationDetails: { score: 0, passed: false },
    });
    expect(service['validateDesignAgainstRequirements']).not.toHaveBeenCalled();
  });

  it.each([
    { source: undefined, limit: undefined, expected: 14 },
    { source: sourceId, limit: undefined, expected: 20 },
    { source: undefined, limit: 9, expected: 9 },
  ])(
    'honors effective component limits after real DTO transformation: $expected',
    async ({ source, limit, expected }) => {
      const dto = plainToInstance(GenerateDesignDto, {
        query: 'Design a todo app',
        designId: source,
        options: {
          enableValidationLoop: false,
          ...(limit === undefined ? {} : { maxComponents: limit }),
        },
      });
      await service.generateDesign(dto, 'synthetic-nonworking-token', userId);
      expect(toolRuntime.maxComponents).toBe(expected);
    },
  );

  it('validates architecture evidence without sending canvas metadata to the model', async () => {
    mockModelInvoke.mockResolvedValueOnce({
      content: JSON.stringify(validation),
    });
    await AgentService.prototype['validateDesignAgainstRequirements'].call(
      service,
      'Design a todo app',
      blueprint,
      {
        ...design,
        uidata: { canvas: 'PRIVATE_CANVAS_CANARY' },
        thumbnail: 'PRIVATE_THUMBNAIL_CANARY',
        items: [
          {
            name: 'Client',
            type: 'web-app',
            context: {
              purpose: 'Read owner-scoped todos',
              limitations: 'Requires authenticated API access',
              alternatives: 'Mobile client',
              scalingPlan: 'Serve static assets',
            },
          },
          {
            ...design.items[0],
            uidata: { canvas: 'PRIVATE_ITEM_CANARY' },
            context: {
              purpose: 'Persist todos transactionally',
              limitations: 'Single-region baseline',
              alternatives: 'Managed relational database',
              scalingPlan: 'Index owner and creation time',
            },
          },
          {
            name: 'Todo Database',
            type: 'database',
            context: {
              purpose: 'Durable owner-scoped todos',
              limitations: 'Single-region baseline',
              alternatives: 'Managed relational database',
              scalingPlan: 'Index owner and creation time',
            },
          },
        ],
        connections: [
          { from: 'Client', to: 'Todo API', label: 'Read todos' },
          { from: 'Todo API', to: 'Todo Database', label: 'Read todos' },
        ],
      },
      service['buildContextDossier']('Design a todo app', ''),
    );
    const prompt = mockModelInvoke.mock.calls[0][0];
    expect(prompt).toContain('Persist todos transactionally');
    expect(prompt).toContain('Read todos');
    expect(prompt).not.toContain('PRIVATE_');
  });

  it('preserves async triggers, consumers, outcomes and data keys in the designer brief', () => {
    const planned = {
      ...blueprint,
      entities: [
        {
          name: 'Post',
          purpose: 'Durable posts',
          keyFields: ['authorId', 'createdAt'],
        },
      ],
      asyncWorkflows: [
        {
          name: 'Feed delivery',
          trigger: 'Post committed',
          queueOrStream: 'Event stream',
          consumers: ['Fanout Workers'],
          outcome: 'Update bounded follower timelines',
        },
      ],
    };
    const summary = service['buildPlanningSummary'](
      planned,
      service['buildContextDossier']('Design a microblog', ''),
    );
    for (const evidence of [
      'authorId',
      'createdAt',
      'Post committed',
      'Fanout Workers',
      'Update bounded follower timelines',
    ]) {
      expect(summary).toContain(evidence);
    }
  });

  it('carries planned flow invariants, enforcement, directed operations and recovery into the designer brief', async () => {
    await service.generateDesign(
      { query: 'Design a todo app' },
      'synthetic-nonworking-token',
      userId,
    );

    const brief = mockDesignerInvoke.mock.calls[0][0].input;
    for (const evidence of [
      'Only the owner can change a todo',
      'Authority: Todo Database',
      'Update by todoId and ownerId in one transaction',
      'User -> Todo API: Save authenticated todo',
      'Todo API -> Todo Database: Commit owner-scoped todo',
      'Read committed todo after reconnecting',
    ]) {
      expect(brief).toContain(evidence);
    }
  });

  it.each([
    { refine: false, regress: false },
    { refine: true, regress: false },
    { refine: true, regress: true },
  ])(
    'compiles and persists without a designer model, refinement=$refine, restoration=$regress',
    async ({ refine, regress }) => {
      process.env.DESIGN_COMPILE_FLOWS = 'true';
      const plan = {
        ...blueprint,
        name: 'Owned todo plan',
        criticalFlows: blueprint.criticalFlows.map((flow) => ({
          ...flow,
          steps: [
            {
              from: 'User',
              to: 'User',
              action: 'Keep bounded unacknowledged edits',
            },
            ...flow.steps,
          ],
        })),
        components: [
          { name: 'User', type: 'web-app' },
          { name: 'Todo API', type: 'microservice' },
          { name: 'Todo Database', type: 'database' },
        ].map((item) => ({
          ...item,
          context: {
            purpose: 'Manage owner-scoped todos',
            mechanisms: ['Check ownerId and revision on writes'],
            limitations: 'Single-store transactions',
            alternatives: 'Explicit collaborative merging',
            scalingPlan: 'Measure load before scaling',
          },
        })),
      };
      const refined = {
        ...plan,
        criticalFlows: plan.criticalFlows.map((flow) => ({
          ...flow,
          recovery:
            'Reconcile committed revision and replay unacknowledged operation IDs',
        })),
      };
      mockModelInvoke
        .mockReset()
        .mockResolvedValueOnce({ content: JSON.stringify(plan) })
        .mockResolvedValueOnce({ content: JSON.stringify(refined) });
      let saved: Record<string, unknown> = {};
      const http = {
        post: jest.fn((_url: string, payload: Record<string, unknown>) => {
          saved = { ...payload, id: designId };
          return of({ data: saved });
        }),
        get: jest.fn(() => of({ data: saved })),
        put: jest.fn((_url: string, payload: Record<string, unknown>) => {
          saved = { ...payload, id: designId };
          return of({ data: saved });
        }),
      };
      const module = await Test.createTestingModule({
        providers: [
          AgentService,
          AgentTraceService,
          DesignToolsService,
          { provide: HttpService, useValue: http },
          { provide: RagService, useValue: rag },
        ],
      }).compile();
      const compiledService = module.get(AgentService);
      compiledService['validateDesignAgainstRequirements'] = jest
        .fn()
        .mockResolvedValueOnce(
          refine ? { ...validation, passed: false, score: 60 } : validation,
        )
        .mockResolvedValue(
          regress ? { ...validation, passed: false, score: 50 } : validation,
        );
      const result = await compiledService.generateDesign(
        {
          query: 'Design owner-scoped todos',
          options: { maxRefinementCycles: refine ? 1 : 0 },
        },
        'synthetic-nonworking-token',
        userId,
      );
      expect(result.status).toBe(regress ? 'draft' : 'validated');
      expect(result.designId).toBe(designId);
      expect(mockDesignerInvoke).not.toHaveBeenCalled();
      expect(mockModelInvoke).toHaveBeenCalledTimes(refine ? 2 : 1);
      expect(http.post).toHaveBeenCalledTimes(1);
      for (const [url] of http.put.mock.calls) {
        expect(url.endsWith(`/api/v1/designs/${designId}`)).toBe(true);
      }
      if (refine) {
        const replanningPrompt = String(mockModelInvoke.mock.calls[1][0]);
        expect(replanningPrompt).toContain('Design owner-scoped todos');
        expect(replanningPrompt).toContain('"score":60');
        expect(replanningPrompt).toContain('Commit owner-scoped todo');
      }
      const persisted = await module
        .get(DesignToolsService)
        .fetchDesignById('synthetic-nonworking-token', designId);
      const items = compiledService['readDesignItems'](persisted);
      expect(items.find((item) => item.name === 'User')?.context).toMatchObject(
        {
          localOperations: ['Keep bounded unacknowledged edits'],
        },
      );
      expect(
        items.find((item) => item.name === 'Todo Database')?.context,
      ).toMatchObject({
        flowContracts: [
          {
            recovery:
              refine && !regress
                ? refined.criticalFlows[0].recovery
                : plan.criticalFlows[0].recovery,
          },
        ],
      });
      expect(persisted.context).toMatchObject({
        architectureBlueprint: {
          criticalFlows: [
            {
              recovery:
                refine && !regress
                  ? refined.criticalFlows[0].recovery
                  : plan.criticalFlows[0].recovery,
            },
          ],
        },
      });
      expect(compiledService['readDesignConnections'](persisted)).toEqual([
        { from: 'User', to: 'Todo API', label: 'Save authenticated todo' },
        {
          from: 'Todo API',
          to: 'Todo Database',
          label: 'Commit owner-scoped todo',
        },
      ]);
    },
  );

  it('rejects invalid compiled plans after one corrective response without creating any mutation tools', async () => {
    process.env.DESIGN_COMPILE_FLOWS = 'true';
    const invalid = {
      ...blueprint,
      name: 'Unresolved plan',
      components: [],
    };
    mockModelInvoke.mockResolvedValue({ content: JSON.stringify(invalid) });
    await expect(
      service.generateDesign(
        { query: 'Design owner-scoped todos' },
        'synthetic-nonworking-token',
        userId,
      ),
    ).rejects.toMatchObject({
      name: 'GenerationError',
      cancelled: false,
      designId: undefined,
    });
    expect(mockModelInvoke).toHaveBeenCalledTimes(2);
    expect(mockDesignerInvoke).not.toHaveBeenCalled();
    expect(tools.getAllTools).not.toHaveBeenCalled();
    expect(tools.attachDesignContext).not.toHaveBeenCalled();
  });

  it('does not create a draft when the planner omits concrete critical flows', async () => {
    mockModelInvoke.mockResolvedValue({
      content: JSON.stringify({ ...blueprint, criticalFlows: [] }),
    });

    await expect(
      service.generateDesign(
        { query: 'Design a todo app' },
        'synthetic-nonworking-token',
        userId,
      ),
    ).rejects.toThrow('Design generation failed');
    expect(mockDesignerInvoke).not.toHaveBeenCalled();
  });

  it('rejects a social-feed design missing core read and fanout mechanisms despite a perfect model score', () => {
    const query = 'Design a microblog';
    const report = service['applyDeterministicSemanticValidation'](
      query,
      blueprint,
      design,
      service['buildContextDossier'](query, ''),
      { ...validation, score: 100 },
    );
    expect(report.passed).toBe(false);
    expect(report.missingRequirements).toEqual(
      expect.arrayContaining([
        expect.stringContaining('Home-timeline assembly'),
        expect.stringContaining('Bounded timeline fanout'),
        expect.stringContaining('Stable cursor pagination'),
      ]),
    );
  });

  it.each(['microservice', 'container', 'server', 'lambda'])(
    'accepts a direct client-to-%s API without inventing a required gateway',
    (type) => {
      const context = (purpose: string) => ({
        purpose,
        mechanisms: ['Owner-scoped todo writes'],
        limitations: 'Single-store transaction boundary',
        alternatives: 'Managed relational storage',
        scalingPlan: 'Measure load before scaling',
      });
      const report = service['evaluateDesignSemantics'](
        'Design a todo app',
        {
          ...blueprint,
          apis: [
            {
              name: 'Save todo',
              method: 'PUT',
              path: '/todos/:id',
              purpose: 'Manage todos',
            },
          ],
        },
        {
          items: [
            {
              name: 'User',
              type: 'web-app',
              context: context('Manage todos'),
            },
            { name: 'Todo API', type, context: context('Manage todos') },
            {
              name: 'Todo Database',
              type: 'database',
              context: context('Persist todos'),
            },
          ],
          connections: [
            { from: 'User', to: 'Todo API', label: 'Manage todos' },
            {
              from: 'Todo API',
              to: 'Todo Database',
              label: 'Commit owner-scoped todos',
            },
          ],
        },
        service['buildContextDossier']('Design a todo app', ''),
      );
      expect(report.missingRequirements).toEqual([]);
      expect(report.criticalIssueCount).toBe(0);
      expect(report.recommendations.join(' ')).not.toContain(
        'Add an API Gateway',
      );
    },
  );

  it('repairs critical structural failures before spending a model validation call', async () => {
    service['validateDesignAgainstRequirements'] =
      AgentService.prototype['validateDesignAgainstRequirements'];
    const report = await service['validateDesignAgainstRequirements'](
      'Design a microblog',
      blueprint,
      design,
      service['buildContextDossier']('Design a microblog', ''),
    );
    expect(report.passed).toBe(false);
    expect(report.score).toBe(0);
    expect(report.recommendations.join(' ')).toContain(
      'Model review was not run',
    );
    expect(mockModelInvoke).not.toHaveBeenCalled();
  });

  it.each(['purpose', 'mechanisms'])(
    'reads %s evidence for a justified synchronous pull-only microblog',
    (evidenceLocation) => {
      const query = 'Design a small microblog prototype';
      const context = (purpose: string) => ({
        purpose,
        limitations: 'Small single-region workload',
        alternatives: 'Materialized feeds when traffic grows',
        scalingPlan: 'Index author and follower lookups',
      });
      const graph = {
        items: [
          {
            name: 'Client',
            type: 'web-app',
            context: context('Publish and read posts'),
          },
          {
            name: 'Gateway',
            type: 'api-gateway',
            context: context('Authenticate requests'),
          },
          {
            name: 'Feed API',
            type: 'microservice',
            context: {
              ...context('Publish posts; follow users; read home timeline'),
              ...(evidenceLocation === 'purpose'
                ? {
                    purpose:
                      'Publish posts; follow users; read home timeline using pull-only queries and cursor pagination',
                  }
                : {
                    mechanisms: [
                      'Use pull-only timeline queries and stable (createdAt, postId) cursor pagination',
                    ],
                  }),
            },
          },
          {
            name: 'Post Database',
            type: 'database',
            context: context(
              'Persist posts and following edges transactionally',
            ),
          },
        ],
        connections: [
          { from: 'Client', to: 'Gateway', label: 'API requests' },
          { from: 'Gateway', to: 'Feed API', label: 'Authorized requests' },
          {
            from: 'Feed API',
            to: 'Post Database',
            label: 'Publish posts; read timeline; follow users by cursor',
          },
        ],
      };
      const report = service['applyDeterministicSemanticValidation'](
        query,
        {
          ...blueprint,
          functionalRequirements: [
            'Publish posts',
            'Follow users',
            'Read timeline',
          ],
        },
        graph,
        service['buildContextDossier'](query, ''),
        { ...validation, score: 100 },
      );
      expect(report.missingRequirements).toEqual([]);
      expect(report.gaps).toEqual([]);
      expect(report.passed).toBe(true);
    },
  );

  it('retains the confirmed expanded repair snapshot rather than replaying a partial patch as a full design', () => {
    const expanded = {
      designId,
      name: 'Repaired draft',
      items: [{ name: 'Audit API', type: 'microservice' }],
      connections: [],
    };
    expect(
      service['extractLatestMutationToolInput']([
        {
          action: {
            tool: 'update_system_design',
            toolInput: {
              designId,
              upsertItems: [],
              removeItems: [],
              addConnections: [],
              removeConnections: [],
            },
          },
          observation: JSON.stringify({
            success: true,
            appliedGraph: expanded,
          }),
        },
      ]),
    ).toEqual(expanded);
  });

  it('refines the graph against the original blueprint without another planner call', async () => {
    tools.fetchDesignById.mockResolvedValue({
      ...design,
      items: [
        {
          ...design.items[0],
          context: {
            purpose: 'SAVED_DRAFT_ARCHITECTURE_EVIDENCE',
            mechanisms: ['Write audit outbox in the same transaction'],
          },
          uidata: { canvas: 'PRIVATE_REFINEMENT_CANVAS_CANARY' },
        },
      ],
      context: { ownerId: 'PRIVATE_REFINEMENT_OWNER_CANARY' },
    });

    mockModelInvoke.mockResolvedValueOnce({
      content: JSON.stringify(blueprint),
    });
    service['validateDesignAgainstRequirements'] = jest
      .fn()
      .mockResolvedValueOnce({
        ...validation,
        score: 60,
        passed: false,
        gaps: ['Audit delivery is incomplete'],
        recommendations: ['Persist audit events reliably'],
      })
      .mockResolvedValueOnce(validation);
    const result = await service.generateDesign(
      { query: 'Design a todo app' },
      'synthetic-nonworking-token',
      userId,
    );
    expect(result.status).toBe('validated');
    expect(mockModelInvoke).toHaveBeenCalledTimes(1);
    expect(mockDesignerInvoke).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(mockDesignerInvoke.mock.calls[1])).toContain(
      'Persist audit events reliably',
    );
    const refinementInput = JSON.stringify(mockDesignerInvoke.mock.calls[1]);
    expect(refinementInput).toContain('SAVED_DRAFT_ARCHITECTURE_EVIDENCE');
    expect(refinementInput).toContain('Audit delivery is incomplete');
    expect(refinementInput).toContain('Write audit outbox');
    expect(refinementInput).toContain('Send the complete corrected graph');
    expect(refinementInput).not.toContain(
      'Send only targeted repair operations',
    );
    expect(toolRuntime.repairOnly).not.toBe(true);
    expect(refinementInput).not.toContain('PRIVATE_REFINEMENT_');
    expect(JSON.stringify(mockDesignerInvoke.mock.calls[0])).not.toContain(
      'SAVED_DRAFT_ARCHITECTURE_EVIDENCE',
    );
    expect(tools.attachDesignContext.mock.calls[0][2]).toMatchObject({
      architectureBlueprint: blueprint,
    });
  });

  it('checkpoints retrieval provenance before validation can fail', async () => {
    const evidence = {
      corpusVersion: 'checkpoint-test',
      context: 'Conditional guidance',
      citations: [],
      gaps: [],
    };
    rag.getArchitectureEvidence.mockResolvedValue(evidence);
    service['validateDesignAgainstRequirements'] = jest
      .fn()
      .mockRejectedValue(new Error('Synthetic validation interruption'));
    await expect(
      service.generateDesign(
        { query: 'Design a todo app', options: { enableRagContext: true } },
        'synthetic-nonworking-token',
        userId,
      ),
    ).rejects.toThrow('Design generation failed');
    expect(tools.attachDesignContext.mock.calls[0][2]).toMatchObject({
      architectureBlueprint: blueprint,
      retrievalEvidence: evidence,
      generation: { status: 'draft', attempt: 1 },
    });
    expect(tools.attachDesignContext.mock.calls.at(-1)?.[2]).toMatchObject({
      generation: { status: 'failed' },
    });
    expect(tools.attachDesignContext.mock.invocationCallOrder[0]).toBeLessThan(
      (service['validateDesignAgainstRequirements'] as jest.Mock).mock
        .invocationCallOrder[0],
    );
  });

  it('retains evidence when cancellation wins immediately after the draft commit', async () => {
    const cancellation = new AbortController();
    const evidence = {
      corpusVersion: 'commit-boundary-test',
      context: 'Conditional guidance',
      citations: [],
      gaps: [],
    };
    rag.getArchitectureEvidence.mockResolvedValue(evidence);
    mockDesignerInvoke.mockImplementationOnce(() => {
      toolRuntime.onMutation?.({ ...draft, operation: 'create' });
      cancellation.abort();
      return Promise.resolve({ output: '', intermediateSteps: [] });
    });
    await expect(
      service.generateDesign(
        { query: 'Design a todo app', options: { enableRagContext: true } },
        'synthetic-nonworking-token',
        userId,
        { signal: cancellation.signal },
      ),
    ).rejects.toThrow('Design generation was cancelled');
    expect(tools.attachDesignContext.mock.calls[0][2]).toMatchObject({
      architectureBlueprint: blueprint,
      retrievalEvidence: evidence,
      generation: { status: 'cancelled' },
    });
  });

  it('repairs invalid planner fields using the prior response and targeted schema issues', async () => {
    const invalidBlueprint = { ...blueprint, actors: [] };
    mockModelInvoke.mockResolvedValueOnce({
      content: JSON.stringify(invalidBlueprint),
    });
    const result = await service.generateDesign(
      { query: 'Design a todo app', options: { maxRefinementCycles: 0 } },
      'synthetic-nonworking-token',
      userId,
    );
    expect(result.designId).toBe(designId);
    expect(mockModelInvoke).toHaveBeenCalledTimes(2);
    const repairPrompt = mockModelInvoke.mock.calls[1][0];
    expect(repairPrompt).toContain(
      JSON.stringify({
        previousResponse: JSON.stringify(invalidBlueprint),
        issues: [{ code: 'too_small', path: ['actors'] }],
      }),
    );
  });

  it('bounds invalid structured responses without writing a draft or logging model content', async () => {
    const privateResponse = 'SYNTHETIC_PRIVATE_RESPONSE_NOT_JSON';
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    mockModelInvoke.mockResolvedValue({ content: privateResponse });
    try {
      await expect(
        service.generateDesign(
          { query: 'Design a synthetic system' },
          'synthetic-nonworking-token',
          userId,
        ),
      ).rejects.toBeInstanceOf(GenerationError);
      expect(mockModelInvoke).toHaveBeenCalledTimes(2);
      expect(mockDesignerInvoke).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain(privateResponse);
      expect(JSON.stringify(warn.mock.calls)).toContain('invalid_type');
    } finally {
      warn.mockRestore();
    }
  });

  it('validates the persisted graph and derives component types from stored canvas data', async () => {
    const saved = {
      ...design,
      items: [{ name: 'Stored database', uidata: { type: 'database' } }],
    };
    tools.fetchDesignById.mockResolvedValue(saved);
    service['validateDesignAgainstRequirements'] = jest.fn(
      (
        _query: string,
        _blueprint: unknown,
        actual: Record<string, unknown>,
      ) => {
        expect(actual).toEqual(saved);
        return Promise.resolve(validation);
      },
    );
    mockDesignerInvoke.mockImplementationOnce(() => {
      toolRuntime.onMutation?.({ ...draft, operation: 'create' });
      return Promise.resolve({
        output: 'Created',
        intermediateSteps: [
          {
            action: {
              tool: 'create_system_design',
              toolInput: {
                name: 'Model proposal',
                items: [{ name: 'Unsaved component', type: 'database' }],
              },
            },
            observation: JSON.stringify({ success: true, designId }),
          },
        ],
      });
    });
    const result = await service.generateDesign(
      {
        query: 'Create a todo architecture',
        options: { maxRefinementCycles: 0 },
      },
      'synthetic-nonworking-token',
      userId,
    );
    expect(result.metadata.databaseNames).toEqual(['Stored database']);
    expect(result.metadata.componentsCount).toBe(1);
  });

  it('uses conversation and source requirements but updates only the newly confirmed draft', async () => {
    const source = { ...design, id: sourceId, name: 'Original architecture' };
    tools.fetchDesignById
      .mockResolvedValueOnce(source)
      .mockResolvedValue(design);
    const result = await service.generateDesign(
      {
        query: 'Add an audit trail',
        history: [
          {
            role: 'user',
            content: 'Keep PostgreSQL and support offline clients',
          },
        ],
        designId: sourceId,
        options: { maxRefinementCycles: 0 },
      },
      'synthetic-nonworking-token',
      userId,
    );
    expect(mockModelInvoke.mock.calls[0][0]).toContain(
      'support offline clients',
    );
    expect(mockModelInvoke.mock.calls[0][0]).toContain('Original architecture');
    expect(result.designId).toBe(designId);
    expect(toolRuntime.targetDesignId).toBe(designId);
    expect(tools.attachDesignContext.mock.calls[0][1]).toBe(designId);
    expect(tools.attachDesignContext.mock.calls[0][2]).toMatchObject({
      generation: { sourceDesignId: sourceId },
    });
    expect(tools.attachDesignContext.mock.calls[0][3]).toMatchObject({
      targetDesignId: designId,
    });
  });

  it('rejects excessive history and forged mutation IDs without fetching them', async () => {
    await expect(
      service.generateDesign(
        {
          query: 'Generate it',
          history: Array.from({ length: 5 }, () => ({
            role: 'user',
            content: 'x'.repeat(4000),
          })),
        },
        'synthetic-nonworking-token',
        userId,
      ),
    ).rejects.toThrow('Conversation context');
    expect(mockModelInvoke).not.toHaveBeenCalled();
    mockDesignerInvoke.mockResolvedValueOnce({
      output: `Design created with ID: ${sourceId}`,
      intermediateSteps: [],
    });
    await expect(
      service.generateDesign(
        { query: 'Generate it' },
        'synthetic-nonworking-token',
        userId,
      ),
    ).rejects.toBeInstanceOf(GenerationError);
    expect(tools.fetchDesignById).not.toHaveBeenCalled();
  });

  it('fails explicitly after bounded JSON repair instead of silently substituting an architecture', async () => {
    mockModelInvoke.mockResolvedValue({ content: '{"actors": 42}' });
    await expect(
      service['invokeJsonPrompt']('Synthetic planning prompt', blueprintSchema),
    ).rejects.toThrow('invalid structured output');
    expect(mockModelInvoke).toHaveBeenCalledTimes(2);
    expect(mockDesignerInvoke).not.toHaveBeenCalled();
  });

  it('does not turn a model validation failure into a pass merely because deterministic checks are clear', () => {
    service['evaluateDesignSemantics'] = jest.fn().mockReturnValue({
      missingRequirements: [],
      gaps: [],
      recommendations: [],
      penalty: 0,
      criticalIssueCount: 0,
    });
    const report = service['applyDeterministicSemanticValidation'](
      'Design a todo app',
      blueprint,
      design,
      {
        explicitQuestions: [],
        domainSignals: [],
        mustHaveCapabilities: [],
        riskHotspots: [],
        ragInsights: [],
        expectations: [],
      },
      { ...validation, passed: false },
    );
    expect(report.passed).toBe(false);
  });

  it('waits for a critical commit on cancellation and retains its draft identity', async () => {
    let releaseWrite!: () => void;
    let notifyStarted!: () => void;
    let runId = '';
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    const committed = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });
    const onDraft = jest.fn();
    mockDesignerInvoke.mockImplementationOnce(() => {
      const criticalWrite = committed.then(() => {
        toolRuntime.onMutation?.({ ...draft, operation: 'create' });
      });
      toolRuntime.trackWrite?.(criticalWrite);
      notifyStarted();
      return new Promise((_resolve, reject) => {
        toolRuntime.signal?.addEventListener(
          'abort',
          () => reject(new Error('synthetic abort')),
          { once: true },
        );
      });
    });
    const generation = service.generateDesign(
      { query: 'Create a todo architecture' },
      'synthetic-nonworking-token',
      userId,
      {
        onDraft,
        onProgress: (event: GenerationProgress) => {
          runId = event.runId ?? '';
        },
      },
    );
    const rejected = expect(generation).rejects.toMatchObject({
      cancelled: true,
      designId,
    });
    await started;
    expect(() => service.cancelGeneration(runId, 'different-user')).toThrow(
      'not found',
    );
    expect(toolRuntime.signal?.aborted).toBe(false);
    expect(service.cancelGeneration(runId, userId)).toEqual({
      cancelled: true,
    });
    releaseWrite();
    await rejected;
    expect(onDraft).toHaveBeenCalledWith(draft);
    expect(tools.attachDesignContext.mock.calls[0][1]).toBe(designId);
    expect(tools.attachDesignContext.mock.calls[0][2]).toMatchObject({
      generation: { status: 'cancelled' },
    });
    expect(tools.attachDesignContext.mock.calls[0][3]).toMatchObject({
      signal: undefined,
      targetDesignId: designId,
    });
    expect(trace.getRun(runId, userId)).toMatchObject({
      status: 'cancelled',
      error: 'Generation cancelled',
      result: { designId },
    });
    expect(() => service.cancelGeneration(runId, userId)).toThrow('not found');
  });

  it('enforces its owned deadline and removes the active run when the model is waiting', async () => {
    jest.useFakeTimers();
    try {
      let runId = '';
      mockDesignerInvoke.mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            toolRuntime.signal?.addEventListener(
              'abort',
              () => reject(new Error('synthetic deadline')),
              { once: true },
            );
          }),
      );
      const generation = service.generateDesign(
        { query: 'Create a synthetic architecture' },
        'synthetic-nonworking-token',
        userId,
        {
          onProgress: (event: GenerationProgress) => {
            runId = event.runId ?? '';
          },
        },
      );
      const rejected = expect(generation).rejects.toMatchObject({
        cancelled: false,
      });
      await jest.advanceTimersByTimeAsync(600_001);
      await rejected;
      expect(mockDesignerInvoke).toHaveBeenCalledTimes(1);
      expect(toolRuntime.signal?.aborted).toBe(true);
      expect(trace.getRun(runId, userId)).toMatchObject({ status: 'failed' });
      expect(() => service.cancelGeneration(runId, userId)).toThrow(
        'not found',
      );
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});
