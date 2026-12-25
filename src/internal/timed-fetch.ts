export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** Looks up the global fetch when a request is made, and calls it without detaching it from the global object. */
export const globalFetch: FetchLike = (url, init) => fetch(url, init);

export type TransportFailureReason = 'timeout' | 'unreachable' | 'cancelled';

export class TransportFailure extends Error {
  readonly reason: TransportFailureReason;
  /** False only when nothing left this device. */
  readonly wasSent: boolean;

  constructor(reason: TransportFailureReason, wasSent: boolean, cause?: unknown) {
    super(`Request failed: ${reason}`, { cause });
    this.reason = reason;
    this.wasSent = wasSent;
  }
}

export type TextReply = { status: number; isOk: boolean; headers: Headers; text: string };

/**
 * One request whose time limit covers the headers and the whole body. The body read is raced against the abort,
 * because some fetch implementations ignore an abort once the reply has started.
 */
export async function fetchWithTimeLimit(options: {
  fetch: FetchLike;
  url: string;
  init: RequestInit;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}): Promise<TextReply> {
  const { fetch: sendRequest, url, init, timeoutMs, signal } = options;
  if (signal?.aborted) throw new TransportFailure('cancelled', false);

  const controller = new AbortController();
  let abortReason: TransportFailureReason | null = null;
  let rejectOnAbort: (failure: TransportFailure) => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectOnAbort = reject;
  });
  const abort = (reason: TransportFailureReason) => {
    abortReason = reason;
    rejectOnAbort(new TransportFailure(reason, true));
    controller.abort();
  };
  const timer = setTimeout(() => abort('timeout'), timeoutMs);
  const cancel = () => abort('cancelled');
  signal?.addEventListener('abort', cancel);

  const readReply = async (): Promise<TextReply> => {
    const response = await sendRequest(url, { ...init, signal: controller.signal });
    return { status: response.status, isOk: response.ok, headers: response.headers, text: await response.text() };
  };

  try {
    return await Promise.race([readReply(), aborted]);
  } catch (error) {
    throw new TransportFailure(abortReason ?? 'unreachable', true, error);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
