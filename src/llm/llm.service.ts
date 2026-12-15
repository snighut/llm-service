import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { Readable, Transform } from 'stream';
import { StringOutputParser } from '@langchain/core/output_parsers';
import {
  createTextModel,
  llmProvider,
  resolveTextProvider,
  TextProvider,
} from './provider';
import { HumanMessage, SystemMessage } from '@langchain/core/messages';
import { ChatHistoryMessage, historyMessages } from './chat-history';
import type { ArchitectureEvidence } from './knowledge/architecture-knowledge';
import {
  CHAT_EVIDENCE_POLICY,
  chatReferenceMessages,
  chatReferenceFooter,
} from './chat-grounding';

@Injectable()
export class LlmService {
  constructor(private readonly httpService: HttpService) {}

  async completion(prompt: string, provider?: TextProvider): Promise<any> {
    const selectedProvider = provider
      ? resolveTextProvider(provider)
      : llmProvider();
    if (selectedProvider !== 'ollama') {
      const response = await createTextModel(selectedProvider, {
        maxTokens: 1024,
        timeout: 120_000,
        maxRetries: 0,
      })
        .pipe(new StringOutputParser())
        .invoke(prompt);
      return { response };
    }
    const url = process.env.OLLAMA_HOST;
    try {
      const response = await firstValueFrom(
        this.httpService.post(
          `${url}/api/generate`,
          {
            model: 'mistral-nemo:latest',
            prompt: prompt,
            stream: false,
          },
          { timeout: 60000 },
        ),
      );
      return response.data;
    } catch {
      console.error('LLM completion upstream request failed');
      throw new InternalServerErrorException(
        'Failed to get completion from LLM node',
      );
    }
  }

  async streamTokens(
    prompt: string,
    provider?: TextProvider,
    history: ChatHistoryMessage[] = [],
    options: {
      evidence?: ArchitectureEvidence;
      signal?: AbortSignal;
      reportStatus?: boolean;
    } = {},
  ): Promise<Readable> {
    const selectedProvider = provider
      ? resolveTextProvider(provider)
      : llmProvider();
    if (selectedProvider !== 'ollama' || history.length || options.evidence) {
      const stream = await createTextModel(selectedProvider, {
        maxTokens: 1024,
        timeout: 120_000,
        maxRetries: 0,
      })
        .pipe(new StringOutputParser())
        .stream(
          [
            new SystemMessage(
              'You are a conversational assistant. You have no tools, shell, filesystem or infrastructure access. Respond with text only; never claim to execute actions. ' +
                CHAT_EVIDENCE_POLICY,
            ),
            ...historyMessages(history),
            ...chatReferenceMessages(options.evidence),
            new HumanMessage(prompt),
          ],
          { signal: options.signal },
        );
      const footer = chatReferenceFooter(options.evidence);
      return Readable.from(
        (async function* () {
          let responding = false;
          let hasContent = false;
          for await (const chunk of stream) {
            if (chunk.trim()) hasContent = true;
            if (hasContent && !responding && options.reportStatus) {
              yield 'event: status\ndata: {"phase":"responding"}\n\n';
              responding = true;
            }
            if (chunk) yield `data: ${chunk.replace(/\n/g, '\ndata: ')}\n\n`;
          }
          if (!hasContent) throw new Error('Model returned an empty answer');
          if (footer) yield `data: ${footer.replace(/\n/g, '\ndata: ')}\n\n`;
          yield 'data: [DONE]\n\n';
        })(),
      );
    }
    const url = process.env.OLLAMA_HOST;
    try {
      const response = await firstValueFrom(
        this.httpService.post<Readable>(
          `${url}/api/generate`,
          {
            model: 'mistral-nemo:latest',
            prompt: prompt,
            stream: true,
            options: {
              num_predict: 100,
              stop: [],
              num_ctx: 4096,
              temperature: 0.7,
            },
          },
          {
            responseType: 'stream',
            timeout: 60000,
          },
        ),
      );
      const tokenExtractor = new Transform({
        transform(chunk: Buffer, encoding, callback) {
          try {
            const raw = chunk.toString();
            const lines = raw.split('\n').filter((l) => l.trim());
            for (const line of lines) {
              const json: { response?: string; done?: boolean } = JSON.parse(
                line,
              ) as { response?: string; done?: boolean };
              if (json.response) {
                this.push(`data: ${json.response}\n\n`);
              }
              if (json.done) {
                this.push('data: [DONE]\n\n');
                this.push(null);
              }
            }
          } catch {
            console.warn('Could not parse an upstream response chunk');
          }
          callback();
        },
      });
      const outputStream = response.data.pipe(tokenExtractor);
      outputStream.push(`: ${' '.repeat(4096)}\n\n`);
      const heartbeat = setInterval(() => {
        if (!outputStream.destroyed) {
          outputStream.push(': heartbeat\n\n');
        }
      }, 15000);
      outputStream.on('close', () => clearInterval(heartbeat));
      outputStream.on('end', () => clearInterval(heartbeat));
      return outputStream;
    } catch {
      console.error('LLM connection upstream request failed');
      throw new InternalServerErrorException('Failed to connect to LLM node');
    }
  }
}
