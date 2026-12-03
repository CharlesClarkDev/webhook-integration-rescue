import { createHmac, timingSafeEqual } from 'node:crypto';

export type SignatureResult = { ok: true } | { ok: false; reason: 'missing' | 'malformed' | 'stale' | 'invalid' };

export function signBody(rawBody: Buffer, timestamp: string, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.`).update(rawBody).digest('hex');
}

export function constantTimeHexEqual(expected: string, supplied: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(expected) || !/^[a-f0-9]{64}$/i.test(supplied)) return false;
  const left = Buffer.from(expected, 'hex');
  const right = Buffer.from(supplied, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

export function verifySignature(input: {
  rawBody: Buffer; timestampHeader?: string | undefined; signatureHeader?: string | undefined; secret: string;
  nowSeconds: number; toleranceSeconds: number;
}): SignatureResult {
  const { rawBody, timestampHeader, signatureHeader, secret, nowSeconds, toleranceSeconds } = input;
  if (!timestampHeader || !signatureHeader) return { ok: false, reason: 'missing' };
  if (!/^\d{10}$/.test(timestampHeader) || !/^[a-f0-9]{64}$/i.test(signatureHeader)) return { ok: false, reason: 'malformed' };
  if (Math.abs(nowSeconds - Number(timestampHeader)) > toleranceSeconds) return { ok: false, reason: 'stale' };
  return constantTimeHexEqual(signBody(rawBody, timestampHeader, secret), signatureHeader)
    ? { ok: true } : { ok: false, reason: 'invalid' };
}
