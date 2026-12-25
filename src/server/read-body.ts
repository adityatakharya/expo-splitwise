import { parseJsonRecord, type UnknownRecord } from '../internal/values.ts';

const LARGEST_BODY_BYTES = 8_192;

/** Stops reading as soon as the body is too large. Null for a body that is too large or not a JSON object. */
export async function readJsonBody(request: Request): Promise<UnknownRecord | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let byteCount = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return parseJsonRecord(text + decoder.decode());
    byteCount += value.byteLength;
    if (byteCount > LARGEST_BODY_BYTES) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}
