import { BadRequestException } from '@nestjs/common';
import { AIMessage, HumanMessage } from '@langchain/core/messages';

export interface ChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export const MAX_CHAT_HISTORY_MESSAGES = 12;

export function prepareChatHistory(
  prompt: string,
  history: readonly ChatHistoryMessage[] = [],
  hasAttachment = false,
) {
  const budget = hasAttachment ? 2500 : 6000;
  let bytes = Buffer.byteLength(prompt, 'utf8');
  if (bytes > budget) {
    throw new BadRequestException(
      'The question is too large for the available context. Please shorten it.',
    );
  }
  if (
    history.length % 2 ||
    history.some(
      (message, index) => message.role !== (index % 2 ? 'assistant' : 'user'),
    )
  ) {
    throw new BadRequestException(
      'History must contain complete user and assistant exchanges.',
    );
  }
  let start = history.length;
  while (start >= 2 && history.length - start < MAX_CHAT_HISTORY_MESSAGES) {
    const pairBytes =
      Buffer.byteLength(history[start - 2].content, 'utf8') +
      Buffer.byteLength(history[start - 1].content, 'utf8');
    if (bytes + pairBytes > budget) break;
    bytes += pairBytes;
    start -= 2;
  }
  return { history: history.slice(start), droppedMessages: start };
}

export function historyMessages(history: readonly ChatHistoryMessage[]) {
  return history.map((message) =>
    message.role === 'user'
      ? new HumanMessage(message.content)
      : new AIMessage(message.content),
  );
}
