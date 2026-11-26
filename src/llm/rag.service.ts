import { Injectable } from '@nestjs/common';
import { QdrantClient, Schemas } from '@qdrant/js-client-rest';
import { createEmbeddings, createTextModel } from './provider';
import { StringOutputParser } from '@langchain/core/output_parsers';
import {
  RunnableSequence,
  RunnablePassthrough,
} from '@langchain/core/runnables';
import { PromptTemplate } from '@langchain/core/prompts';

type Document = Schemas['ScoredPoint'] & { payload: { page_content: string } };

@Injectable()
export class RagService {
  private readonly qdrantClient: QdrantClient;
  private readonly llm: ReturnType<typeof createTextModel>;
  private readonly embeddings: ReturnType<typeof createEmbeddings>;

  constructor() {
    try {
      this.qdrantClient = new QdrantClient({
        url: process.env.QDRANT_URL,
        apiKey: process.env.QDRANT_API_KEY,
      });
      this.llm = createTextModel();
      this.embeddings = createEmbeddings();
    } catch (err) {
      console.error('Error initializing RagService:', err);
      throw err;
    }
  }

  async getRelevantDocuments(query: string): Promise<Document[]> {
    const queryEmbedding = await this.embeddings.embedQuery(query);
    const searchResult = await this.qdrantClient.search('documents', {
      vector: queryEmbedding,
      limit: 5,
    });
    return searchResult as Document[];
  }

  async getResponse(query: string) {
    const documents = await this.getRelevantDocuments(query);
    const serializedDocs = documents
      .map((doc) => doc.payload.page_content)
      .join('\n\n');

    const template = `Answer the question based only on the following context:
{context}

Question: {question}`;

    const prompt = PromptTemplate.fromTemplate(template);

    const chain = RunnableSequence.from([
      {
        context: () => serializedDocs,
        question: new RunnablePassthrough(),
      },
      prompt,
      this.llm,
      new StringOutputParser(),
    ]);

    return chain.stream(query);
  }

  async getCompletion(query: string): Promise<string> {
    const documents = await this.getRelevantDocuments(query);
    const serializedDocs = documents
      .map((doc) => doc.payload.page_content)
      .join('\n\n');

    const template = `Answer the question based only on the following context:
{context}

Question: {question}`;

    const prompt = PromptTemplate.fromTemplate(template);

    const chain = RunnableSequence.from([
      {
        context: () => serializedDocs,
        question: new RunnablePassthrough(),
      },
      prompt,
      this.llm,
      new StringOutputParser(),
    ]);

    return chain.invoke(query);
  }
}
