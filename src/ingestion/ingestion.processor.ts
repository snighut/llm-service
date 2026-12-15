import { Processor, WorkerHost, OnWorkerEvent } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { QdrantClient } from '@qdrant/js-client-rest';
import { OllamaEmbeddings } from '@langchain/ollama';
import { OpenAIEmbeddings } from '@langchain/openai';
import { createEmbeddings, llmProvider } from '../llm/provider';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { PDFLoader } from '@langchain/community/document_loaders/fs/pdf';
import { StorageService } from '../storage/storage.service';
import { IngestionService } from './ingestion.service';
import { v4 as uuidv4 } from 'uuid';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { structureAwareChunks } from './structure-chunks';

interface PdfJobData {
  objectKey: string;
  fileHash: string;
  fileName: string;
}

interface DocChunk {
  pageContent: string;
  metadata: Record<string, any>;
}

interface EmbeddingClient {
  embedQuery(text: string): Promise<number[]>;
  embedDocuments(texts: string[]): Promise<number[][]>;
}

interface QdrantPoint {
  id: string;
  vector: number[];
  payload: Record<string, unknown>;
}

@Processor('pdf-ingestion', {
  stalledInterval: 300000, // 5 minutes before considering stalled
  maxStalledCount: 2, // Max times to retry stalled jobs
})
@Injectable()
export class IngestionProcessor extends WorkerHost {
  private readonly logger = new Logger(IngestionProcessor.name);
  private readonly qdrantClient: QdrantClient;
  private readonly embeddings: EmbeddingClient;
  private readonly embeddingProvider: string;
  private readonly embeddingTimeoutMs: number;
  private readonly chunkEmbeddingTimeoutMs: number;
  private readonly maxConsecutiveEmbeddingFailures: number;
  private readonly qdrantUpsertBatchSize: number;

  constructor(
    private readonly storageService: StorageService,
    private readonly ingestionService: IngestionService,
  ) {
    super();
    this.qdrantClient = new QdrantClient({
      url: process.env.QDRANT_URL || 'http://localhost:6333',
      apiKey: process.env.QDRANT_API_KEY,
    });
    const requestedProvider =
      process.env.INGESTION_EMBEDDING_PROVIDER?.toLowerCase();

    if (!requestedProvider) {
      this.embeddings = createEmbeddings();
      this.embeddingProvider = llmProvider();
    } else if (requestedProvider === 'openai' && process.env.OPENAI_API_KEY) {
      const configuredOpenAiDimensions = Number(
        process.env.INGESTION_OPENAI_EMBEDDING_DIMENSIONS || 1024,
      );
      const openAiDimensions =
        Number.isFinite(configuredOpenAiDimensions) &&
        configuredOpenAiDimensions > 0
          ? Math.floor(configuredOpenAiDimensions)
          : undefined;

      this.embeddings = new OpenAIEmbeddings({
        model:
          process.env.INGESTION_OPENAI_EMBEDDING_MODEL ||
          'text-embedding-3-large',
        apiKey: process.env.OPENAI_API_KEY,
        ...(openAiDimensions ? { dimensions: openAiDimensions } : {}),
      });
      this.embeddingProvider = 'openai';
    } else {
      if (requestedProvider === 'openai' && !process.env.OPENAI_API_KEY) {
        this.logger.warn(
          'INGESTION_EMBEDDING_PROVIDER=openai requested but OPENAI_API_KEY is missing; falling back to ollama embeddings',
        );
      } else if (requestedProvider !== 'ollama') {
        this.logger.warn(
          `Unknown INGESTION_EMBEDDING_PROVIDER='${requestedProvider}', falling back to ollama embeddings`,
        );
      }

      this.embeddings = new OllamaEmbeddings({
        model:
          process.env.INGESTION_OLLAMA_EMBEDDING_MODEL || 'mxbai-embed-large',
        baseUrl: process.env.OLLAMA_HOST || 'http://localhost:11434',
      });
      this.embeddingProvider = 'ollama';
    }
    this.embeddingTimeoutMs = Number(
      process.env.INGESTION_EMBEDDING_TIMEOUT_MS || 900000,
    );
    this.chunkEmbeddingTimeoutMs = Number(
      process.env.INGESTION_CHUNK_EMBEDDING_TIMEOUT_MS || 330000,
    );
    this.maxConsecutiveEmbeddingFailures = Number(
      process.env.INGESTION_MAX_CONSECUTIVE_EMBEDDING_FAILURES || 2,
    );
    this.qdrantUpsertBatchSize = Math.max(
      1,
      Number(process.env.INGESTION_QDRANT_UPSERT_BATCH_SIZE || 200),
    );

    this.logger.log(
      `Ingestion processor initialized (embedding provider: ${this.embeddingProvider})`,
    );
  }

  async process(job: Job<PdfJobData>): Promise<{
    status: string;
    totalChunks: number;
    processedChunks: number;
    fileHash: string;
  }> {
    const { objectKey, fileHash, fileName } = job.data;
    this.logger.log(`Processing job ${job.id}: ${fileName}`);
    this.logger.log(`File hash: ${fileHash}, Object key: ${objectKey}`);

    let tempPath: string | null = null;

    try {
      // 1. Download from R2
      await job.updateProgress(10);
      this.logger.log(`Downloading from R2: ${objectKey}`);
      const pdfBuffer = await this.storageService.downloadFile(objectKey);
      this.logger.log(`Downloaded ${pdfBuffer.length} bytes`);

      // 2. Save to temp file (PDFLoader needs file path)
      tempPath = path.join(os.tmpdir(), `${uuidv4()}.pdf`);
      await fs.writeFile(tempPath, pdfBuffer);
      this.logger.log(`Saved to temp file: ${tempPath}`);

      // 3. Load and chunk PDF
      await job.updateProgress(30);
      this.logger.log(`Loading PDF: ${fileName}`);
      const loader = new PDFLoader(tempPath);
      const docs: DocChunk[] = (await loader.load()) as DocChunk[];
      this.logger.log(`Loaded ${docs.length} pages from PDF`);

      this.logger.log(`Chunking PDF: ${docs.length} pages`);
      const chunks: DocChunk[] = structureAwareChunks(docs, fileHash);
      this.logger.log(`Created ${chunks.length} initial chunks`);

      // Clean up temp file
      await fs.unlink(tempPath);
      tempPath = null;
      this.logger.log('Temp file cleaned up');

      // Validate and further split oversized chunks
      // mxbai-embed-large has 512 token limit (~2048 chars), so stay well under
      this.logger.log('Validating and splitting oversized chunks...');
      const validChunks: DocChunk[] = [];
      let oversizedCount = 0;
      for (const chunk of chunks) {
        const content = chunk.pageContent.trim();
        if (content.length < 10) continue;

        if (content.length > 1500) {
          // Split oversized chunks further
          oversizedCount++;
          this.logger.log(
            `Splitting oversized chunk ${oversizedCount}: ${content.length} chars`,
          );
          const subChunks = await this.splitOversizedChunk(
            {
              pageContent: content,
              metadata: chunk.metadata,
            },
            1500,
          );
          validChunks.push(...subChunks);
        } else {
          validChunks.push({
            pageContent: content,
            metadata: chunk.metadata,
          });
        }
      }

      this.logger.log(
        `Processed ${chunks.length} chunks, found ${oversizedCount} oversized`,
      );

      if (validChunks.length === 0) {
        throw new Error('No valid chunks found in PDF');
      }

      this.logger.log(`Valid chunks: ${validChunks.length} / ${chunks.length}`);

      // 4. Batch embed with fallback (Strategy 3)
      await job.updateProgress(50);
      let embeddings: (number[] | null)[];

      try {
        // Try batch embedding first
        this.logger.log('Attempting batch embedding...');
        embeddings = await this.runBatchEmbeddingWithProgress(
          job,
          validChunks.map((c: DocChunk) => c.pageContent),
        );
        this.logger.log('Batch embedding successful');
      } catch (batchError) {
        this.logger.warn(
          'Batch embedding failed, trying individually',
          batchError,
        );
        embeddings = await this.embedChunksIndividually(validChunks, job);
      }

      // 5. Store in Qdrant
      await job.updateProgress(80);
      this.logger.log('Storing chunks in Qdrant...');

      const processedChunks = await this.upsertPointsInBatches(
        validChunks,
        embeddings,
        fileHash,
        fileName,
        objectKey,
        job,
      );

      this.logger.log(`Stored ${processedChunks} chunks in Qdrant`);

      // 6. Update database metadata
      await this.ingestionService.updateStatus(
        fileHash,
        'completed',
        processedChunks,
      );

      // 7. Delete from R2 (cleanup)
      await job.updateProgress(95);
      await this.storageService.deleteFile(objectKey);

      await job.updateProgress(100);

      this.logger.log(
        `Job ${job.id} completed: ${processedChunks} chunks stored`,
      );

      return {
        status: 'success',
        totalChunks: chunks.length,
        processedChunks,
        fileHash,
      };
    } catch (error) {
      this.logger.error(`Job ${job.id} failed:`, error);

      // Clean up temp file if it exists
      if (tempPath) {
        try {
          await fs.unlink(tempPath);
        } catch (unlinkError) {
          this.logger.warn('Failed to clean up temp file', unlinkError);
        }
      }

      // Update database with failure
      await this.ingestionService.updateStatus(
        fileHash,
        'failed',
        0,
        (error as Error).message,
      );

      throw error;
    }
  }

  /**
   * Split oversized chunks that exceed the embedding model's context window
   */
  private async splitOversizedChunk(
    chunk: DocChunk,
    maxSize: number,
  ): Promise<DocChunk[]> {
    try {
      const splitter = new RecursiveCharacterTextSplitter({
        chunkSize: maxSize,
        chunkOverlap: 50,
      });
      const subDocs = await splitter.splitDocuments([chunk]);
      this.logger.log(`Split into ${subDocs.length} sub-chunks`);
      return subDocs as DocChunk[];
    } catch (error) {
      this.logger.error('Error splitting oversized chunk:', error);
      // Fallback: return original chunk if splitting fails
      return [chunk];
    }
  }

  /**
   * Embed chunks individually (fallback for batch failure)
   */
  private async embedChunksIndividually(
    chunks: DocChunk[],
    job: Job<PdfJobData>,
  ): Promise<(number[] | null)[]> {
    const embeddings: (number[] | null)[] = [];
    let consecutiveFailures = 0;

    for (let i = 0; i < chunks.length; i++) {
      try {
        const emb = await this.withTimeout(
          this.embeddings.embedQuery(chunks[i].pageContent),
          this.chunkEmbeddingTimeoutMs,
          `Chunk ${i + 1} embedding timed out after ${this.chunkEmbeddingTimeoutMs}ms`,
        );
        embeddings.push(emb);
        consecutiveFailures = 0;

        // Update progress to prevent stalling (50% -> 80% range)
        const progress = 50 + Math.floor((i / chunks.length) * 30);
        await job.updateProgress(progress);

        if ((i + 1) % 5 === 0 || i === 0) {
          this.logger.log(
            `Embedded ${i + 1}/${chunks.length} chunks (${progress}%)`,
          );
        }
      } catch (err) {
        this.logger.error(`Chunk ${i + 1} embedding failed:`, err);
        this.logger.error(
          `Chunk length: ${chunks[i].pageContent.length} characters`,
        );
        embeddings.push(null);
        consecutiveFailures++;

        if (consecutiveFailures >= this.maxConsecutiveEmbeddingFailures) {
          throw new Error(
            `Aborting fallback embedding after ${consecutiveFailures} consecutive chunk failures`,
          );
        }
      }
    }

    if (embeddings.every((embedding) => embedding === null)) {
      throw new Error('All chunk embeddings failed');
    }

    return embeddings;
  }

  private async withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    timeoutMessage: string,
  ): Promise<T> {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        setTimeout(() => {
          reject(new Error(timeoutMessage));
        }, timeoutMs);
      }),
    ]);
  }

  private async runBatchEmbeddingWithProgress(
    job: Job<PdfJobData>,
    chunkContents: string[],
  ): Promise<(number[] | null)[]> {
    const startProgress = 50;
    const maxProgress = 75;
    const tickMs = 5000;

    let lastProgress = startProgress;
    await job.updateProgress(lastProgress);

    const interval = setInterval(() => {
      const nextProgress = Math.min(lastProgress + 1, maxProgress);
      if (nextProgress > lastProgress) {
        lastProgress = nextProgress;
        void job.updateProgress(lastProgress).catch((error: unknown) => {
          this.logger.warn('Failed to update batch embedding progress', error);
        });
      }
    }, tickMs);

    try {
      return await this.withTimeout(
        this.embeddings.embedDocuments(chunkContents),
        this.embeddingTimeoutMs,
        `Batch embedding timed out after ${this.embeddingTimeoutMs}ms`,
      );
    } finally {
      clearInterval(interval);
    }
  }

  private async upsertPointsInBatches(
    chunks: DocChunk[],
    embeddings: (number[] | null)[],
    fileHash: string,
    fileName: string,
    objectKey: string,
    job: Job<PdfJobData>,
  ): Promise<number> {
    const embeddableCount = embeddings.filter(
      (embedding) => embedding !== null,
    ).length;

    if (embeddableCount === 0) {
      throw new Error('No embeddings available to store in Qdrant');
    }

    const pointsBatch: QdrantPoint[] = [];
    let storedCount = 0;

    for (let i = 0; i < chunks.length; i++) {
      const embedding = embeddings[i];
      if (!embedding) {
        continue;
      }

      const chunkId: unknown = chunks[i].metadata.chunk_id;
      pointsBatch.push({
        id: typeof chunkId === 'string' ? chunkId : uuidv4(),
        vector: embedding,
        payload: {
          page_content: chunks[i].pageContent,
          content_hash: fileHash,
          source_file: fileName,
          chunk_index: i,
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
          page_number: (chunks[i].metadata?.loc?.pageNumber as number) ?? 0,
          r2_object_key: objectKey,
          ingested_at: new Date().toISOString(),
          parent_id: chunks[i].metadata.parent_id,
          parent_content: chunks[i].metadata.parent_content,
          section_heading: chunks[i].metadata.section_heading,
          chunker_version: chunks[i].metadata.chunker_version,
          embedding_provider: this.embeddingProvider,
        },
      });

      if (pointsBatch.length >= this.qdrantUpsertBatchSize) {
        await this.qdrantClient.upsert('documents', {
          points: pointsBatch,
        });
        storedCount += pointsBatch.length;
        pointsBatch.length = 0;

        const progress = 80 + Math.floor((storedCount / embeddableCount) * 15);
        await job.updateProgress(Math.min(progress, 95));
      }
    }

    if (pointsBatch.length > 0) {
      await this.qdrantClient.upsert('documents', {
        points: pointsBatch,
      });
      storedCount += pointsBatch.length;
      const progress = 80 + Math.floor((storedCount / embeddableCount) * 15);
      await job.updateProgress(Math.min(progress, 95));
    }

    return storedCount;
  }

  @OnWorkerEvent('completed')
  onCompleted(job: Job<PdfJobData>) {
    this.logger.log(`Job ${job.id} completed`);
  }

  @OnWorkerEvent('failed')
  onFailed(job: Job<PdfJobData>, error: Error) {
    this.logger.error(`Job ${job.id} failed:`, error);
  }

  @OnWorkerEvent('active')
  onActive(job: Job<PdfJobData>) {
    this.logger.log(`Job ${job.id} is now active`);
  }
}
