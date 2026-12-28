const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = (s: string) => encoder.encode(s);
export function utf8ByteLength(s: string) {
  for (let i = 0; i < s.length; i++)
    if (s.charCodeAt(i) > 0x7f) return encoder.encode(s).byteLength;
  return s.length;
}
export function base64(b: ArrayBuffer | Uint8Array) {
  const source = b instanceof Uint8Array ? b : new Uint8Array(b);
  let binary = "";
  for (let offset = 0; offset < source.length; offset += 32768)
    binary += String.fromCharCode(...source.subarray(offset, offset + 32768));
  return btoa(binary);
}
const unbase64 = (s: string) => {
  const binary = atob(s);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
};
export const random = () =>
  base64(crypto.getRandomValues(new Uint8Array(32)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
export async function hash(value: string) {
  return base64(await crypto.subtle.digest("SHA-256", bytes(value)));
}
export async function equal(a: string, b: string) {
  const x = await hash(a),
    y = await hash(b);
  let d = 0;
  for (let i = 0; i < x.length; i++) d |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return d === 0;
}
export interface PasswordHash {
  salt: string;
  digest: string;
  iterations: number;
}
export function validPassword(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 12 &&
    value.length <= 256 &&
    value.trim().length > 0
  );
}
export async function hashPassword(
  password: string,
  salt = random(),
  iterations = 100_000,
): Promise<PasswordHash> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    bytes(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const derived = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: bytes("GradeViewerHosted password v1\0" + salt),
      iterations,
    },
    baseKey,
    256,
  );
  return { salt, digest: base64(derived), iterations };
}
export async function verifyPassword(
  password: string,
  stored: PasswordHash,
): Promise<boolean> {
  if (!password || password.length > 256) return false;
  const candidate = await hashPassword(
    password,
    stored.salt,
    stored.iterations,
  );
  return equal(candidate.digest, stored.digest);
}
export interface Envelope {
  version: 1;
  data: string;
  nonce: string;
  wrapped: string;
  wrapNonce: string;
}
export async function importRootKey(password: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest(
      "SHA-256",
      bytes("GradeViewer vault v1\0" + password),
    ),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}
export async function deriveUserRootKey(
  masterSecret: string,
  userId: string,
  salt: string,
): Promise<CryptoKey> {
  const material = bytes(
    "GradeViewerHosted vault v1\0" + userId + "\0" + salt + "\0" + masterSecret,
  );
  return crypto.subtle.importKey(
    "raw",
    await crypto.subtle.digest("SHA-256", material),
    "AES-GCM",
    false,
    ["encrypt", "decrypt"],
  );
}
function aad(kind: "credentials" | "key", context?: string) {
  return bytes(
    context === undefined
      ? "GradeViewer " + kind + " v1"
      : "GradeViewerHosted " + kind + " v1:" + context,
  );
}
async function resolveRootKey(
  password: string | CryptoKey,
): Promise<CryptoKey> {
  return typeof password === "string" ? importRootKey(password) : password;
}
export async function seal(
  value: unknown,
  password: string | CryptoKey,
  context?: string,
): Promise<Envelope> {
  const dataKey = crypto.getRandomValues(new Uint8Array(32)),
    nonce = crypto.getRandomValues(new Uint8Array(12)),
    wrapNonce = crypto.getRandomValues(new Uint8Array(12));
  const [key, rootKey] = await Promise.all([
    crypto.subtle.importKey("raw", dataKey, "AES-GCM", false, ["encrypt"]),
    resolveRootKey(password),
  ]);
  const [data, wrapped] = await Promise.all([
    crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: nonce,
        additionalData: aad("credentials", context),
      },
      key,
      bytes(JSON.stringify(value)),
    ),
    crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv: wrapNonce,
        additionalData: aad("key", context),
      },
      rootKey,
      dataKey,
    ),
  ]);
  return {
    version: 1,
    data: base64(data),
    nonce: base64(nonce),
    wrapped: base64(wrapped),
    wrapNonce: base64(wrapNonce),
  };
}
export async function unseal<T>(
  e: Envelope,
  password: string | CryptoKey,
  context?: string,
): Promise<T> {
  const rootKey = await resolveRootKey(password);
  const keyBytes = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: unbase64(e.wrapNonce),
      additionalData: aad("key", context),
    },
    rootKey,
    unbase64(e.wrapped),
  );
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, [
    "decrypt",
  ]);
  return JSON.parse(
    decoder.decode(
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: unbase64(e.nonce),
          additionalData: aad("credentials", context),
        },
        key,
        unbase64(e.data),
      ),
    ),
  );
}
export const encode = (v: string) =>
  encodeURIComponent(v).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
export interface Credentials {
  key: string;
  secret: string;
  account: string;
}
const hmacKeys = new WeakMap<
  object,
  { secret: string; key: Promise<CryptoKey> }
>();
function signingKey(
  c: Pick<Credentials, "key" | "secret">,
): Promise<CryptoKey> {
  const cached = hmacKeys.get(c);
  if (cached && cached.secret === c.secret) return cached.key;
  const key = crypto.subtle
    .importKey(
      "raw",
      bytes(encode(c.secret) + "&"),
      { name: "HMAC", hash: "SHA-1" },
      false,
      ["sign"],
    )
    .catch((error) => {
      if (hmacKeys.get(c)?.key === key) hmacKeys.delete(c);
      throw error;
    });
  hmacKeys.set(c, { secret: c.secret, key });
  return key;
}
export async function authorization(
  url: URL,
  c: Pick<Credentials, "key" | "secret">,
  nonce = random(),
  timestamp = String(Math.floor(Date.now() / 1000)),
) {
  const params: Record<string, string> = {
    oauth_consumer_key: c.key,
    oauth_nonce: nonce,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: timestamp,
    oauth_token: "",
    oauth_version: "1.0",
  };
  const pairs = [...url.searchParams.entries(), ...Object.entries(params)].map(
    ([k, v]) => [encode(k), encode(v)],
  );

  pairs.sort((a, b) =>
    a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0,
  );
  const normalized = pairs.map((p) => p.join("=")).join("&"),
    base = ["GET", encode(url.origin + url.pathname), encode(normalized)].join(
      "&",
    );
  const key = await signingKey(c);
  params.oauth_signature = base64(
    await crypto.subtle.sign("HMAC", key, bytes(base)),
  );
  return (
    "OAuth " +
    Object.entries(params)
      .sort()
      .map(([k, v]) => `${encode(k)}="${encode(v)}"`)
      .join(", ")
  );
}
