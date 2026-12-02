import { prepareChatHistory } from './chat-history';

describe('chat history budgeting', () => {
  it('keeps recent complete exchanges without modifying the supplied thread', () => {
    const history = [
      { role: 'user' as const, content: 'a'.repeat(1250) },
      { role: 'assistant' as const, content: 'b'.repeat(1250) },
      { role: 'user' as const, content: 'Recent question' },
      { role: 'assistant' as const, content: 'Recent answer' },
    ];
    const result = prepareChatHistory('Follow-up question', history, true);
    expect(result.history).toEqual(history.slice(2));
    expect(result.droppedMessages).toBe(2);
    expect(history).toHaveLength(4);
  });

  it('counts UTF-8 bytes and rejects an oversized current question rather than truncating it', () => {
    expect(() => prepareChatHistory('文'.repeat(1000), [], true)).toThrow(
      'Please shorten it',
    );
    expect(() =>
      prepareChatHistory('Question', [
        { role: 'assistant', content: 'Unpaired' },
      ]),
    ).toThrow('complete user');
  });

  it('never carries context between separate requests', () => {
    const privateHistory = [
      { role: 'user' as const, content: 'My project code is ALPHA_PRIVATE' },
      { role: 'assistant' as const, content: 'Understood' },
    ];
    expect(
      prepareChatHistory('My follow-up', privateHistory).history,
    ).toHaveLength(2);
    expect(prepareChatHistory('Anonymous question', []).history).toEqual([]);
    expect(
      prepareChatHistory('My next follow-up', privateHistory).history,
    ).toEqual(privateHistory);
  });
});
