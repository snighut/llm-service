require('reflect-metadata');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { of } = require('rxjs');

test('experimental OpenAI provider handles chat and embeddings', async (t) => {
  const calls = [];
  const bodies = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    bodies.push(body);
    calls.push({ path: req.url, authorization: req.headers.authorization, model: body.model });
    if (req.url === '/v1/embeddings') {
      res.setHeader('content-type', 'application/json');
      const embedding = body.encoding_format === 'base64'
        ? Buffer.from(new Float32Array([0.5, 0.25]).buffer).toString('base64')
        : [0.5, 0.25];
      res.end(JSON.stringify({ data: [{ object: 'embedding', index: 0, embedding }], model: body.model, usage: { prompt_tokens: 1, total_tokens: 1 } }));
    } else if (req.url === '/v1/chat/completions') {
      if (body.stream) {
        res.setHeader('content-type', 'text/event-stream');
        res.end(`data: ${JSON.stringify({ id: 'test', object: 'chat.completion.chunk', created: 1, model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'hello' }, finish_reason: null }] })}\n\ndata: [DONE]\n\n`);
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ id: 'test', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: 'hello' }, finish_reason: 'stop' }] }));
      }
    } else {
      res.statusCode = 404;
      res.end('{}');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  process.env.LLM_PROVIDER = 'openai';
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.OPENAI_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  const { createTextModel, createEmbeddings, llmProvider } = require('../dist/src/llm/provider');
  const { LlmService } = require('../dist/src/llm/llm.service');
  const { IngestionProcessor } = require('../dist/src/ingestion/ingestion.processor');
  assert.deepEqual(await createEmbeddings().embedQuery('sample'), [0.5, 0.25]);
  assert.equal((await createTextModel().invoke('sample')).content, 'hello');
  const stream = await new LlmService({}).streamTokens('sample');
  let output = '';
  for await (const chunk of stream) output += chunk;
  assert.equal(output, 'data: hello\n\ndata: [DONE]\n\n');
  assert.deepEqual(calls, [
    { path: '/v1/embeddings', authorization: 'Bearer test-key', model: 'text-embedding-3-small' },
    { path: '/v1/chat/completions', authorization: 'Bearer test-key', model: 'gpt-4o-mini' },
    { path: '/v1/chat/completions', authorization: 'Bearer test-key', model: 'gpt-4o-mini' },
  ]);
  process.env.OPENAI_EMBEDDING_MODEL = 'text-embedding-3-small';
  delete process.env.INGESTION_EMBEDDING_PROVIDER;
  const defaultIngestion = new IngestionProcessor({}, {});
  await defaultIngestion.embeddings.embedQuery('sample');
  assert.equal(bodies.at(-1).model, 'text-embedding-3-small');
  assert.equal(bodies.at(-1).dimensions, undefined);

  process.env.INGESTION_EMBEDDING_PROVIDER = 'openai';
  const overriddenIngestion = new IngestionProcessor({}, {});
  await overriddenIngestion.embeddings.embedQuery('sample');
  assert.equal(bodies.at(-1).model, 'text-embedding-3-large');
  assert.equal(bodies.at(-1).dimensions, 1024);
  delete process.env.INGESTION_EMBEDDING_PROVIDER;
  delete process.env.OPENAI_API_KEY;
  assert.throws(() => llmProvider(), /OPENAI_API_KEY/);
  process.env.LLM_PROVIDER = 'unknown';
  assert.throws(() => llmProvider(), /Unsupported LLM provider/);
});

test('real designer executor uses one mutation call and propagates failed writes', async (t) => {
  const graph = {
    name: 'Synthetic draft',
    items: [{
      name: 'Synthetic API', type: 'microservice',
      context: {
        purpose: 'Handle synthetic requests', limitations: 'Single replica',
        mechanisms: ['Authorize requests before processing'],
        alternatives: 'Managed function', scalingPlan: 'Add replicas behind ingress',
      },
    }],
    connections: [],
  };
  let toolName = 'create_system_design';
  let toolArguments = graph;
  let requests = 0;
  const requestBodies = [];
  const server = createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    requestBodies.push(JSON.parse(data));
    requests += 1;
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({
      id: 'synthetic-completion',
      object: 'chat.completion.chunk',
      model: 'synthetic-qwen',
      choices: [{
        index: 0,
        delta: {
          role: 'assistant',
          tool_calls: [{
            index: 0,
            id: 'synthetic-call',
            type: 'function',
            function: {
              name: toolName,
              arguments: JSON.stringify(toolArguments),
            },
          }],
        },
        finish_reason: null,
      }],
    })}\n\n`);
    response.end(`data: ${JSON.stringify({
      id: 'synthetic-completion',
      object: 'chat.completion.chunk',
      model: 'synthetic-qwen',
      choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
    })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  process.env.DESIGN_LLM_PROVIDER = 'qwen';
  process.env.QWEN_API_KEY = 'synthetic-nonworking-token';
  process.env.QWEN_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.QWEN_MODEL = 'synthetic-qwen';
  const { AgentService } = require('../dist/src/agent/agent.service');
  const { AgentTraceService } = require('../dist/src/agent/agent-trace.service');
  const { DesignToolsService } = require('../dist/src/agent/tools/design-tools.service');

  for (const failedWrite of [false, true]) {
    await t.test(failedWrite ? 'a failed write stops without another model call' : 'a committed draft needs no model confirmation pass', async () => {
      const initialRequests = requests;
      let writes = 0;
      let mutations = 0;
      const tools = new DesignToolsService({
        post(_url, payload) {
          writes += 1;
          assert.deepEqual(payload.items[0].context.mechanisms, graph.items[0].context.mechanisms);
          if (failedWrite) throw Error('Synthetic private transport detail');
          return of({ data: {
            ...payload,
            id: '3b4df01e-a701-48bd-8f71-c87f9d73594b',
          } });
        },
      });
      const service = new AgentService(tools, {}, new AgentTraceService());
      const runtime = {
        runId: 'synthetic-run',
        userId: 'synthetic-user',
        onMutation() { mutations += 1; },
      };
      assert.deepEqual(
        tools.getAllTools('synthetic-nonworking-token', 'create', runtime).map(tool => tool.name),
        ['create_system_design'],
      );
      const executor = service.createAgentExecutor(
        'synthetic-nonworking-token', 4, 'create', runtime,
      );
      const pending = executor.invoke({ input: 'Create a synthetic API draft.', chat_history: [] });
      if (failedWrite) {
        await assert.rejects(pending, { message: 'Failed to create design' });
        assert.equal(mutations, 0);
      } else {
        const result = await pending;
        assert.equal(result.intermediateSteps.length, 1);
        assert.equal(mutations, 1);
      }
      assert.equal(writes, 1);
      assert.equal(requests - initialRequests, 1);
      assert.equal(requestBodies.at(-1).max_tokens, 8192);
      const body = requestBodies.at(-1);
      assert.deepEqual(body.tool_choice, {
        type: 'function', function: { name: 'create_system_design' },
      });
      assert.equal(body.parallel_tool_calls, false);
      const parameters = body.tools[0].function.parameters;
      assert.equal(parameters.additionalProperties, false);
      assert.equal(parameters.properties.designGroups, undefined);
      assert.equal(parameters.properties.items.maxItems, 20);
      assert.equal(parameters.properties.items.items.properties.x, undefined);
      assert.equal(parameters.properties.items.items.properties.context.additionalProperties, false);
      assert.equal(parameters.properties.items.items.properties.context.properties.purpose.maxLength, 120);
    });
  }

  await t.test('real repair binding preserves pre-write rejection details and then applies a valid bounded patch once', async () => {
    const { GenerationRepairError } = require('../dist/src/agent/generation-repair');
    const designId = '3b4df01e-a701-48bd-8f71-c87f9d73594b';
    const context = graph.items[0].context;
    let saved = {
      id: designId, name: graph.name,
      items: [
        { name: 'Synthetic API', uidata: { type: 'microservice' }, context },
        { name: 'Records', uidata: { type: 'database' }, context },
        { name: 'Old Cache', uidata: { type: 'cache' }, context },
      ],
      connections: [
        { from: { name: 'Synthetic API' }, to: { name: 'Records' }, name: 'Read records' },
      ],
    };
    let writes = 0;
    const tools = new DesignToolsService({
      get() { return of({ data: saved }); },
      put(_url, payload) {
        writes++;
        saved = { ...payload, id: designId };
        return of({ data: saved });
      },
    });
    const service = new AgentService(tools, {}, new AgentTraceService());
    const executor = service.createAgentExecutor('synthetic-nonworking-token', 4, 'update', {
      runId: 'synthetic-repair-run', userId: 'synthetic-user',
      maxComponents: 3, targetDesignId: designId, repairOnly: true,
    });
    toolName = 'update_system_design';
    toolArguments = {
      designId, upsertItems: [{ name: 'Assets', type: 'storage', context }],
      removeItems: [], removeConnections: [],
      addConnections: [{ from: 'Synthetic API', to: 'Records', label: 'Read records' }],
    };
    await assert.rejects(
      executor.invoke({ input: 'Repair the synthetic draft.', chat_history: [] }),
      error => error instanceof GenerationRepairError &&
        error.issueCodes.includes('duplicate_connection') &&
        error.issueCodes.includes('component_limit'),
    );
    assert.equal(writes, 0);
    toolArguments = {
      ...toolArguments, removeItems: ['Old Cache'],
      addConnections: [{ from: 'Synthetic API', to: 'Assets', label: 'Read authorized assets' }],
    };
    const result = await executor.invoke({ input: 'Correct the rejected repair.', chat_history: [] });
    assert.equal(writes, 1);
    assert.equal(saved.items.length, 3);
    assert.equal(saved.items.some(item => item.name === 'Old Cache'), false);
    assert.equal(JSON.parse(result.intermediateSteps[0].observation).appliedGraph.items.length, 3);
    const body = requestBodies.at(-1);
    assert.equal(body.tool_choice.function.name, 'update_system_design');
    assert.equal(body.parallel_tool_calls, false);
    assert.equal(body.tools[0].function.parameters.properties.items, undefined);
    assert.equal(body.tools[0].function.parameters.properties.upsertItems.maxItems, 3);
  });
});

test('Qwen planner sends a constrained schema and repairs the actual invalid fields', async (t) => {
  const blueprint = {
    name: 'Synthetic records',
    actors: ['Synthetic user'],
    functionalRequirements: ['Manage synthetic records'],
    nonFunctionalRequirements: [],
    scalabilityDecisions: [],
    entities: [],
    apis: [],
    asyncWorkflows: [],
    criticalFlows: [{
      name: 'Save record',
      invariant: 'Only the owner can change a record',
      authority: 'Record Store',
      enforcement: 'Update by recordId and ownerId in one transaction',
      steps: [{ from: 'Record API', to: 'Record Store', action: 'Commit owner-scoped record' }],
      recovery: 'Read committed state after reconnecting',
    }],
    recommendedDesignTypes: ['microservice'],
    components: ['Record API', 'Record Store'].map((name, index) => ({
      name, type: index === 0 ? 'microservice' : 'database',
      context: {
        purpose: 'Save owner-scoped records',
        mechanisms: ['Compare ownerId and record revision atomically'],
        limitations: 'Single-store transactions',
        alternatives: 'Explicit collaborative merging',
        scalingPlan: 'Measure load before scaling',
      },
    })),
  };
  const invalidBlueprint = { ...blueprint, actors: [], criticalFlows: [] };
  const requests = [];
  const responses = [invalidBlueprint, blueprint];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    requests.push(JSON.parse(data));
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({
      id: 'synthetic-planner',
      object: 'chat.completion',
      model: 'synthetic-qwen',
      choices: [{
        index: 0,
        message: { role: 'assistant', content: JSON.stringify(responses[requests.length - 1]) },
        finish_reason: 'stop',
      }],
    }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(resolve);
  }));
  process.env.DESIGN_LLM_PROVIDER = 'qwen';
  process.env.QWEN_API_KEY = 'synthetic-nonworking-token';
  process.env.QWEN_BASE_URL = `http://127.0.0.1:${server.address().port}/v1`;
  process.env.QWEN_MODEL = 'synthetic-qwen';
  const { AgentService } = require('../dist/src/agent/agent.service');
  const { AgentTraceService } = require('../dist/src/agent/agent-trace.service');
  const { DesignToolsService } = require('../dist/src/agent/tools/design-tools.service');
  const { compileBlueprint } = require('../dist/src/agent/generation-plan');
  let saved;
  let writes = 0;
  let mutations = 0;
  let rejectWrite = false;
  const tools = new DesignToolsService({
    post(_url, payload) {
      writes++;
      if (rejectWrite) throw Error('Synthetic private transport detail');
      saved = { ...payload, id: '3b4df01e-a701-48bd-8f71-c87f9d73594b' };
      return of({ data: saved });
    },
  });
  const service = new AgentService(tools, {}, new AgentTraceService());
  const warnings = [];
  service.logger.warn = message => { warnings.push(message); };
  const result = await service.generateBlueprint(
    'Create a synthetic architecture blueprint as JSON.', '',
    { explicitQuestions: [], domainSignals: [], mustHaveCapabilities: [], riskHotspots: [], ragInsights: [], expectations: [] },
    {}, { maxComponents: 14 },
  );
  assert.deepEqual(result, blueprint);
  assert.equal(requests.length, 2);
  for (const request of requests) {
    assert.equal(request.max_tokens, 8192);
    const format = request.response_format;
    assert.equal(format.type, 'json_schema');
    assert.equal(format.json_schema.strict, true);
    assert.equal(format.json_schema.schema.properties.actors.minItems, 1);
    assert.ok(format.json_schema.schema.required.includes('functionalRequirements'));
    assert.ok(format.json_schema.schema.required.includes('criticalFlows'));
    assert.equal(format.json_schema.schema.properties.components.maxItems, 14);
  }
  const repair = requests[1].messages.at(-1).content;
  assert.ok(repair.includes(JSON.stringify({
    previousResponse: JSON.stringify(invalidBlueprint),
    issues: [
      { code: 'too_small', path: ['actors'] },
      { code: 'too_small', path: ['criticalFlows'] },
      { code: 'custom', path: ['components', 0, 'name'], message: 'Each component must participate in an interaction; keep local algorithms inside their owning component.', rule: 'orphan_component' },
      { code: 'custom', path: ['components', 1, 'name'], message: 'Each component must participate in an interaction; keep local algorithms inside their owning component.', rule: 'orphan_component' },
    ],
  })));
  const invalidReference = structuredClone(blueprint);
  invalidReference.criticalFlows[0].steps[0].to = 'Undeclared Store';
  responses.push(invalidReference, {
    flows: {
      flow0: {
        authority: blueprint.criticalFlows[0].authority,
        steps: { step0: { from: 'Record API', to: 'Record Store' } },
        extraSteps: [],
      },
    },
  });
  const corrected = await service.generateBlueprint(
    'Create a synthetic architecture blueprint as JSON.', '',
    { explicitQuestions: [], domainSignals: [], mustHaveCapabilities: [], riskHotspots: [], ragInsights: [], expectations: [] },
    {}, { maxComponents: 14 },
  );
  assert.deepEqual(corrected, blueprint);
  assert.equal(requests.length, 4);
  assert.equal(writes, 0);
  const flowSchema = requests[3].response_format.json_schema.schema;
  assert.deepEqual(flowSchema.required, ['flows']);
  assert.deepEqual(flowSchema.properties.flows.required, ['flow0']);
  const correctedFlowSchema = flowSchema.properties.flows.properties.flow0;
  assert.deepEqual(correctedFlowSchema.required, ['authority', 'steps', 'extraSteps']);
  assert.deepEqual(correctedFlowSchema.properties.steps.required, ['step0']);
  assert.deepEqual(correctedFlowSchema.properties.authority.enum, ['Record API', 'Record Store']);
  assert.equal(correctedFlowSchema.properties.steps.properties.step0.properties.to.$ref,
    '#/properties/flows/properties/flow0/properties/authority');
  assert.ok(requests[3].messages.at(-1).content.includes('Return each original flow exactly once'));
  assert.ok(warnings.some(message => message.includes('"rule":"unknown_endpoint"')));
  assert.ok(warnings.every(message => !message.includes('Undeclared Store')));
  assert.ok(warnings.every(message => !message.includes('Only the owner can change a record')));
  const graph = compileBlueprint(corrected, 14);
  const runtime = {
    runId: 'synthetic-compiled-run', userId: 'synthetic-user',
    onMutation() { mutations++; },
  };
  await service.persistCompiledGraph('synthetic-nonworking-token', graph, runtime);
  assert.equal(writes, 1);
  assert.equal(mutations, 1);
  assert.equal(requests.length, 4);
  assert.equal(saved.items.find(item => item.name === 'Record Store').context.flowContracts[0].enforcement,
    blueprint.criticalFlows[0].enforcement);
  rejectWrite = true;
  await assert.rejects(
    service.persistCompiledGraph('synthetic-nonworking-token', graph, runtime),
    { message: 'Failed to create design' },
  );
  assert.equal(writes, 2);
  assert.equal(mutations, 1);
  assert.equal(requests.length, 4);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(service.persistCompiledGraph(
    'synthetic-nonworking-token', graph, { ...runtime, signal: cancelled.signal },
  ));
  assert.equal(writes, 2);
  assert.equal(mutations, 1);
});
