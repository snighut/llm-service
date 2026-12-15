import type { Response } from 'express';

export type ChatPhase =
  | 'processing_attachment'
  | 'retrieving'
  | 'sending'
  | 'waiting'
  | 'responding';
export type ChatErrorCode =
  | 'retrieval_unavailable'
  | 'inference_failed'
  | 'attachment_failed';

export function startChatProgress(res: Response, reportStatus = true) {
  const cancellation = new AbortController();
  const send = (event: string, value: unknown) => {
    if (!res.destroyed && !res.writableEnded)
      res.write(`event: ${event}\ndata: ${JSON.stringify(value)}\n\n`);
  };
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const heartbeat = setInterval(() => {
    if (!res.destroyed && !res.writableEnded) res.write(': heartbeat\n\n');
  }, 15_000);
  res.once('close', () => {
    clearInterval(heartbeat);
    cancellation.abort();
  });
  return {
    signal: cancellation.signal,
    status: (phase: ChatPhase) => {
      if (reportStatus) send('status', { phase });
    },
    fail: (code: ChatErrorCode) => {
      if (!reportStatus) {
        res.destroy();
        return;
      }
      send('error', { code });
      if (!res.destroyed && !res.writableEnded) res.end();
    },
    complete: (text: string) => {
      if (res.destroyed || res.writableEnded) return;
      res.write(`data: ${text.replace(/\n/g, '\ndata: ')}\n\n`);
      res.end('data: [DONE]\n\n');
    },
  };
}
