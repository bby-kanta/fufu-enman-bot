export function randomId(prefix: string): string {
  return `${prefix}_${base64UrlRandom(18)}`;
}

export function randomToken(prefix: string): string {
  return `${prefix}_${base64UrlRandom(32)}`;
}

export function base64UrlRandom(bytes: number): string {
  const data = new Uint8Array(bytes);
  crypto.getRandomValues(data);
  return base64UrlEncode(data);
}

export function base64UrlEncode(data: Uint8Array): string {
  let binary = "";
  for (const byte of data) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const aa = new TextEncoder().encode(a);
  const bb = new TextEncoder().encode(b);
  const length = Math.max(aa.length, bb.length);
  let diff = aa.length ^ bb.length;
  for (let i = 0; i < length; i++) {
    diff |= (aa[i % Math.max(aa.length, 1)] ?? 0) ^ (bb[i % Math.max(bb.length, 1)] ?? 0);
  }
  return diff === 0;
}

export async function canonicalContentHash(parts: {
  title: string;
  situation: string;
  feelings_or_impact: string;
  request: string;
  desired_outcome: string;
}): Promise<string> {
  return sha256Hex(JSON.stringify(parts));
}
