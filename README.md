# LLM Service

AI-powered backend service for the collaboration platform. Provides chat capabilities using local Mistral LLM (via Ollama) and **autonomous design generation** through an AI agent with tool calling.

## Features

- ✅ **Chat Interface**: Stream responses from Mistral LLM
- ✅ **RAG Support**: Retrieval Augmented Generation with Qdrant vector store
- 🤖 **AI Agent**: Autonomous system design generation with tool calling
- ✅ **Design Automation**: Automatically creates architecture diagrams from natural language
- ✅ **NestJS Framework**: Built with TypeScript and modern best practices
- ✅ **Swagger API Documentation**: Auto-generated API docs at `/api`

## 🤖 NEW: Agent Module

The agent module enables **automated design generation** using AI reasoning and tool calling:

- **Natural Language Input**: "Design a microservices e-commerce platform"
- **Intelligent Reasoning**: Agent searches templates, learns patterns, plans architecture
- **Tool Calling**: Interacts with design-service APIs to create complete designs
- **Review Drafts**: Generates editable components, connections, and graph-aware layouts

### Conversation-aware draft workflow

The authenticated app uses `POST /api/v1/agent/generate-design/stream` for
progress, confirmed saved-draft IDs, and a final result. The original blocking
endpoint remains available. Optional `history` accepts up to 12 user/assistant
messages, 4,000 characters each and 16,000 total. Optional `designId` identifies
a source to refine **as a new draft**, never an overwrite target.

Generation defaults to the local Qwen chat adapter through
`DESIGN_LLM_PROVIDER=qwen`, independently of `LLM_PROVIDER` and the existing
embedding collection. Configure `QWEN_BASE_URL`, `QWEN_MODEL` and the approved
`QWEN_API_KEY` secret reference; missing local configuration fails explicitly,
without cloud fallback. Retrieval defaults off and rejects a provider mismatch.

Defaults are one refinement retry, four designer iterations per attempt, and an
85-point acceptance threshold. `status: validated` requires both passing checks
and the threshold; disabled or unsuccessful checks leave `status: draft`.
Neither status establishes production readiness, and all generated records stay
owner-only.

Planning includes bounded critical flows with authority, enforcement, directed
operations and recovery; the designer must implement them in the saved graph.
Refinement sends a complete corrected graph to the owned draft by default.
`DESIGN_TARGETED_REPAIR_ENABLED=true` opts into experimental patch-only
refinement with one pre-write correction. Keep it off until real-model tests
establish reliable patch application; smaller responses alone are not a speedup.

Progress includes a `runId`. To stop, send an authenticated
`POST /api/v1/agent/generate-design/runs/:runId/cancel` and keep reading the
original stream until its terminal event. This preserves the confirmed draft ID
when cancellation races a database commit. Run coordination is process-local:
the current deployment uses one API replica; shared coordination is required
before scaling it out.

`GET /api/v1/agent/health` reports the configured provider/model and
`inferenceVerified: false`; it is not a live inference probe.

### Quick Agent Example

```bash
curl -X POST http://localhost:3001/agent/generate-design \
  -H "Content-Type: application/json" \
  -d '{
    "query": "Design a microservices architecture for an e-commerce platform",
    "options": { "useTemplates": true }
  }'
```

**Result**: Complete design with 8 services, 12 connections, ready to render on canvas!

📚 **Agent Documentation**:

- [AGENT_ARCHITECTURE.md](./AGENT_ARCHITECTURE.md) - Full architecture and design decisions
- [AGENT_QUICKSTART.md](./AGENT_QUICKSTART.md) - Quick start guide and troubleshooting

---

## Architecture

```
┌─────────────────────────────────────────────┐
│         Collaboration App (Next.js)         │
└──────────────┬──────────────────────────────┘
               │
               ├─── /llm/stream (chat)
               └─── /agent/generate-design (NEW!)
                     ↓
               ┌─────────────────┐
               │   LLM Service   │
               │   (NestJS)      │
               └─────────┬───────┘
                         │
         ┌───────────────┼───────────────┐
         │               │               │
    ┌────▼────┐    ┌────▼─────┐   ┌────▼────┐
    │ Ollama  │    │  Agent   │   │ Qdrant  │
    │ (LLM)   │    │  Tools   │   │ (RAG)   │
    └─────────┘    └────┬─────┘   └─────────┘
                        │
                        ▼
                ┌───────────────┐
                │ Design Service│ (CRUD APIs)
                └───────────────┘
```

## Installation

### Standard Setup

```bash
$ npm install
```

### Agent Module Setup (Additional Dependencies)

To enable the AI agent for design generation:

```bash
# Quick setup script
$ bash setup-agent.sh

# Or manually
$ npm install langchain zod
```

Testing

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

### Testing Agent Locally

```bash
# 1. Ensure design-service is running
curl http://localhost:3000/designs

# 2. Test agent endpoint
curl -X POST http://localhost:3001/agent/generate-design \
  -H "Content-Type: application/json" \
  -d '{"query":"Design a REST API with PostgreSQL database"}'

# 3. Verify design was created (use designId from response)
curl http://localhost:3000/designs/{designId}
```

## Project Structure

```
src/
├── agent/                    # 🤖 NEW: AI Agent Module
│   ├── agent.module.ts       # Module definition
│   ├── agent.controller.ts   # HTTP endpoints
│   ├── agent.service.ts      # Agent orchestration
│   ├── dto/                  # Request/response DTOs
│   └── tools/                # LangChain tools
│       └── design-tools.service.ts  # Design-service API tools
├── llm/                      # Chat/LLM endpoints
│   ├── llm.controller.ts
│   ├── llm.service.ts
│   └── rag.service.ts        # RAG with Qdrant
├── logs/                     # Logging service
└── types/                    # TypeScript types
```

## Tech Stack

- **Framework**: NestJS (Node.js)
- **Language**: TypeScript
- **LLM**: Mistral (via Ollama)
- **Agent Framework**: LangChain
- **Vector Store**: Qdrant (for RAG)
- **HTTP Client**: Axios
- **API Docs**: Swagger/OpenAPI

## Key Dependencies

- `@langchain/ollama` - Ollama LLM integration
- `@langchain/core` - LangChain core functionality
- `langchain` - Agent framework and tools
- `@nestjs/axios` - HTTP client for tool calling
- `zod` - Schema validation for tools
- `@qdrant/js-client-rest` - Vector database client

## Environment Variables Reference

| Variable                                       | Description                                                | Example                                    |
| ---------------------------------------------- | ---------------------------------------------------------- | ------------------------------------------ |
| `DESIGN_SERVICE_URL`                           | Design service API URL                                     | `http://localhost:3000`                    |
| `OLLAMA_HOST`                                  | Ollama server URL                                          | `http://ubuntu-server:11434`               |
| `OLLAMA_MODEL`                                 | LLM model name                                             | `mistral-nemo:latest`                      |
| `QDRANT_URL`                                   | Qdrant vector store URL                                    | `http://localhost:6333`                    |
| `SUPABASE_JWT_AUDIENCE`                        | Supabase JWT audience claim                                | `authenticated`                            |
| `SUPABASE_JWT_ISSUER`                          | Supabase JWT issuer URL                                    | `https://your-project.supabase.co/auth/v1` |
| `INGESTION_EMBEDDING_PROVIDER`                 | Embedding backend for PDF ingestion (`ollama` or `openai`) | `openai`                                   |
| `INGESTION_OPENAI_EMBEDDING_MODEL`             | OpenAI embedding model used when provider is `openai`      | `text-embedding-3-large`                   |
| `INGESTION_OLLAMA_EMBEDDING_MODEL`             | Ollama embedding model used when provider is `ollama`      | `mxbai-embed-large`                        |
| `INGESTION_EMBEDDING_TIMEOUT_MS`               | Batch embedding timeout (ms)                               | `900000`                                   |
| `INGESTION_CHUNK_EMBEDDING_TIMEOUT_MS`         | Per-chunk embedding timeout (ms)                           | `330000`                                   |
| `INGESTION_MAX_CONSECUTIVE_EMBEDDING_FAILURES` | Abort threshold for sequential chunk failures              | `2`                                        |

### Toggle ingestion embedding provider

You can switch **PDF ingestion embeddings only** without changing chat model behavior.

Use OpenAI embeddings:

```bash
INGESTION_EMBEDDING_PROVIDER=openai
INGESTION_OPENAI_EMBEDDING_MODEL=text-embedding-3-large
OPENAI_API_KEY=your_key_here
```

Use Ollama embeddings:

```bash
INGESTION_EMBEDDING_PROVIDER=ollama
INGESTION_OLLAMA_EMBEDDING_MODEL=mxbai-embed-large
OLLAMA_HOST=http://ubuntu-server:11434
```

Kubernetes quick toggle (worker only):

```bash
# Switch to OpenAI embeddings
kubectl -n production set env deploy/llm-service-worker \
  INGESTION_EMBEDDING_PROVIDER=openai \
  INGESTION_OPENAI_EMBEDDING_MODEL=text-embedding-3-large

# Switch back to Ollama embeddings
kubectl -n production set env deploy/llm-service-worker \
  INGESTION_EMBEDDING_PROVIDER=ollama \
  INGESTION_OLLAMA_EMBEDDING_MODEL=mxbai-embed-large

kubectl -n production rollout restart deploy/llm-service-worker
```

> ⚠️ If you switch embedding provider/model, vector dimensions may change. Recreate/reindex the `documents` collection (or use a new collection) before ingesting new PDFs to avoid Qdrant dimension mismatch errors.

## Authentication

Protected endpoints require a valid Supabase JWT token in the `Authorization` header:

Load `ACCESS_TOKEN` privately from an approved session or secret store. Never
paste it into a command, shell history, or source file. These examples pass the
header through private stdin instead of command-line arguments.

```bash
: "${ACCESS_TOKEN:?Load an access token privately first}"
curl -X POST http://localhost:3002/api/v1/agent/generate-design \
  --config - \
  -H "Content-Type: application/json" \
  -d '{"query":"Design a microservices platform"}' <<AUTH_CONFIG
header = "Authorization: Bearer $ACCESS_TOKEN"
AUTH_CONFIG
```

### Protected Endpoints

- `POST /agent/generate-design` - Generate system design (requires authentication)

### Setting Up Supabase Authentication

1. Get your Supabase project URL from your Supabase dashboard
2. Set environment variables:
   ```bash
   SUPABASE_JWT_AUDIENCE=authenticated
   SUPABASE_JWT_ISSUER=https://your-project-id.supabase.co/auth/v1
   ```
3. Obtain a JWT token from your Supabase authentication flow
4. Include the token in the `Authorization: Bearer <token>` header

## Troubleshooting

### Ingestion Stale-Active Recovery

Use this when job status shows `stale_active` (`queueStatus=active` with missing lock TTL).

```bash
# 1) Recover stale-active job back to waiting
: "${ACCESS_TOKEN:?Load an access token privately first}"
curl -X POST http://localhost:3002/api/v1/ingestion/recover/29 \
  --config - <<AUTH_CONFIG
header = "Authorization: Bearer $ACCESS_TOKEN"
AUTH_CONFIG

# 2) Check status
curl http://localhost:3002/api/v1/ingestion/status/29

# 3) If needed, force retry (creates new job for failed/completed)
curl -X POST http://localhost:3002/api/v1/ingestion/retry/29 \
  --config - <<AUTH_CONFIG
header = "Authorization: Bearer $ACCESS_TOKEN"
AUTH_CONFIG

# 4) Last-resort reset (optionally include ?deleteObject=true&deleteVectors=true)
curl -X DELETE "http://localhost:3002/api/v1/ingestion/reset/29" \
  --config - <<AUTH_CONFIG
header = "Authorization: Bearer $ACCESS_TOKEN"
AUTH_CONFIG
```

### Agent Issues

**Problem**: "Failed to connect to design-service"  
**Solution**: Verify design-service is running and URL is correct in `.env`

**Problem**: "Agent taking too long"  
**Solution**: Reduce `maxIterations` in agent.service.ts or use a faster model

**Problem**: "Tool schema validation failed"  
**Solution**: Check tool parameter types match the schema definitions

See [AGENT_QUICKSTART.md](./AGENT_QUICKSTART.md) for detailed troubleshooting.

## Development Roadmap

- [x] Basic chat/streaming
- [x] RAG support with Qdrant
- [x] AI Agent with tool calling
- [x] Automated design generation
- [ ] Streaming agent reasoning to UI
- [ ] Design refinement ("add authentication")
- [ ] Web search tool for architecture patterns
- [ ] Multi-agent collaboration
- [ ] Design validation and best practices checking

## Documentation

- [AGENT_ARCHITECTURE.md](./AGENT_ARCHITECTURE.md) - Complete agent architecture and design decisions
- [AGENT_QUICKSTART.md](./AGENT_QUICKSTART.md) - Quick start guide for the agent module
- [README_API.md](./README_API.md) - API documentation (if exists)
- [STREAMING ARCHITECTURE](./STREAMING%20ARCHITECTURE%20AND%20TOKEN%20MANAGEMENT.md) - Streaming implementation details

## Integration with Other Services

### Design Service

The agent calls design-service APIs to:

- Search for existing design templates
- Fetch complete design structures
- Create new designs with components and connections

### Collaboration App

The frontend can call the agent to:

- Generate designs from user prompts
- Display agent reasoning steps
- Render generated designs on React Konva canvas

## License

ISC

#### Generate System Design

```bash
POST /agent/generate-design
Content-Type: application/json

{
  "query": "Design a microservices architecture for an e-commerce platform",
  "options": {
    "useTemplates": true,
    "maxComponents": 20
  }
}
```

#### Agent Health Check

```bash
GET /agent/health
```

#### Agent Debug Traces

```bash
GET /agent/debug/runs?limit=20
GET /agent/debug/runs/:runId
```

- `GET /agent/debug/runs` returns recent run summaries for the authenticated user.
- `GET /agent/debug/runs/:runId` returns full stage timeline and tool replay payloads.

#### Agent Eval Harness

```bash
EVAL_AUTH_TOKEN=<supabase_jwt> npm run eval:agent
```

- Dataset: `scripts/agent-eval.dataset.json`
- Script: `scripts/agent-eval.ts`
- Optional reference rubrics: `scripts/rubrics/*.json` (e.g. URL shortener rubric seeded from Gemini example)
- Dataset entries can include `rubricPath` and `rubricMinCoverage` for intent-level coverage checks.

### Documentation

- **Swagger UI**: http://localhost:3001/api
- **API JSON**: http://localhost:3001/api-json

## Testing

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

When you're ready to deploy your NestJS application to production, there are some key steps you can take to ensure it runs as efficiently as possible. Check out the [deployment documentation](https://docs.nestjs.com/deployment) for more information.

If you are looking for a cloud-based platform to deploy your NestJS application, check out [Mau](https://mau.nestjs.com), our official platform for deploying NestJS applications on AWS. Mau makes deployment straightforward and fast, requiring just a few simple steps:

```bash
$ npm install -g @nestjs/mau
$ mau deploy
```

With Mau, you can deploy your application in just a few clicks, allowing you to focus on building features rather than managing infrastructure.

## Resources

Check out a few resources that may come in handy when working with NestJS:

- Visit the [NestJS Documentation](https://docs.nestjs.com) to learn more about the framework.
- For questions and support, please visit our [Discord channel](https://discord.gg/G7Qnnhy).
- To dive deeper and get more hands-on experience, check out our official video [courses](https://courses.nestjs.com/).
- Deploy your application to AWS with the help of [NestJS Mau](https://mau.nestjs.com) in just a few clicks.
- Visualize your application graph and interact with the NestJS application in real-time using [NestJS Devtools](https://devtools.nestjs.com).
- Need help with your project (part-time to full-time)? Check out our official [enterprise support](https://enterprise.nestjs.com).
- To stay in the loop and get updates, follow us on [X](https://x.com/nestframework) and [LinkedIn](https://linkedin.com/company/nestjs).
- Looking for a job, or have a job to offer? Check out our official [Jobs board](https://jobs.nestjs.com).

## Support

Nest is an MIT-licensed open source project. It can grow thanks to the sponsors and support by the amazing backers. If you'd like to join them, please [read more here](https://docs.nestjs.com/support).

## Stay in touch

- Author - Swapnil Nighut
- Website - [https://nighutlabs.dev/mydesigns](https://nighutlabs.dev/mydesigns)

## License

Nest is [MIT licensed](https://github.com/nestjs/nest/blob/master/LICENSE).

---

## Recent Updates (PDF Ingestion + Embedding + RAG)

The sections above remain unchanged from the previous README. The following is appended to document recent additions.

### New Ingestion Endpoints

All paths are now served under global prefix `api/v1`.

- `POST /api/v1/ingestion/upload-url` _(JWT required)_
  - Accepts `fileName`, `fileHash`
  - Returns R2 pre-signed upload URL
  - Handles dedup: returns `duplicate`/`processing` when file already exists
- `POST /api/v1/ingestion/process` _(JWT required)_
  - Enqueues PDF processing job in BullMQ queue `pdf-ingestion`
- `GET /api/v1/ingestion/status/:jobId`
  - Returns queue state/progress/result/failure reason
- `GET /api/v1/ingestion/file/:hash`
  - Returns metadata by content hash
- `GET /api/v1/ingestion/files`
  - Lists recent ingested files
- `POST /api/v1/ingestion/retry/:jobId` _(JWT required)_
  - Requeues completed/failed ingestion jobs

### PDF Processing Pipeline

1. Client uploads PDF to Cloudflare R2 using pre-signed URL
2. Queue job is created via BullMQ (`pdf-ingestion`)
3. Worker downloads file from R2
4. PDF is parsed and split into chunks
5. Chunks are embedded using Ollama embeddings model `mxbai-embed-large`
6. Vectors are upserted into Qdrant collection `documents`
7. Metadata status is updated in Postgres (`file_uploads`)
8. Source object is removed from R2 after successful processing

### Querying Embedded Documents (RAG)

- `GET /api/v1/llm/v2/rag?prompt=...` _(SSE streaming with RAG context)_
- `POST /api/v1/llm/v2/rag-completion` _(non-streaming, Postman-friendly)_

Example:

```bash
curl -X POST http://localhost:3002/api/v1/llm/v2/rag-completion \
  -H "Content-Type: application/json" \
  -d '{"prompt":"Summarize key points from uploaded PDF"}'
```

### Runtime Modes

- API mode (default): `WORKER_ONLY=false` → serves HTTP endpoints
- Worker mode: `WORKER_ONLY=true` → runs queue consumers only (no HTTP server)

### Additional Environment Variables Used by New Flow

```env
# Queue
REDIS_HOST=localhost
REDIS_PORT=6379
REDIS_PASSWORD=

# Storage (Cloudflare R2)
CLOUDFLARE_ACCOUNT_ID=
CLOUDFLARE_R2_ACCESS_KEY_ID=
CLOUDFLARE_R2_SECRET_ACCESS_KEY=
CLOUDFLARE_R2_BUCKET_NAME=

# Database for ingestion metadata
DATABASE_HOST=localhost
DATABASE_PORT=5432
DATABASE_USER=postgres
DATABASE_PASSWORD=postgres
DATABASE_NAME=llm_service

# Vector DB + Ollama
QDRANT_URL=http://localhost:6333
OLLAMA_HOST=http://localhost:11434

# Enable worker-only process
WORKER_ONLY=false
```
