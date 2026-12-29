import type { SavedState } from "./model";

export const HOSTED_APP_URL =
  "https://gradeviewer-hosted.fiukewhfkje.workers.dev";
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export const MIGRATION_BANNER_DISMISSED_KEY =
  "gradeviewer:migration-banner-dismissed";

export interface MigrationPortalCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: "Strict" | "Lax" | "None";
}

export interface MigrationBrowserState {
  cookies: MigrationPortalCookie[];
  origins: {
    origin: string;
    localStorage: { name: string; value: string }[];
  }[];
}

export interface MigrationPortalBackup {
  portal: string;
  account?: string;
  profileAccount?: string;
  subject?: string;
  entry?: string;
  selected: string[];
  state?: MigrationBrowserState;
  jar?: unknown;
}

export interface MigrationAppearance {
  theme?: string;
  motion?: string;
  gradeOrder?: string;
  courseDensity?: string;
  courseLayout?: string;
}

export interface MigrationCredentialsBackup {
  schoology?: {
    key: string;
    secret: string;
    account?: string;
  };
  visibility?: {
    account: string;
    hidden: string[];
  };
  campus?: MigrationPortalBackup;
  carmen?: MigrationPortalBackup;
  errors?: string[];
}

export interface MigrationPayload {
  schema: 1;
  exportedAt: number;
  sourceOrigin?: string;
  local?: {
    saved?: SavedState;
    appearance?: MigrationAppearance;
  };
  credentials?: MigrationCredentialsBackup;
}

export interface MigrationArchive {
  format: "gradeviewer-backup";
  version: 1;
  createdAt: number;
  kdf: {
    name: "PBKDF2-SHA256";
    iterations: number;
    salt: string;
  };
  cipher: {
    name: "AES-256-GCM";
    iv: string;
    aad: "gradeviewer-backup-v1";
    data: string;
  };
}

const DEFAULT_ITERATIONS = 310_000;
const AAD = "gradeviewer-backup-v1";
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(input: Uint8Array | ArrayBuffer): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 32768)
    binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(binary);
}

function fromBase64(input: string): Uint8Array {
  const binary = atob(input);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function deriveBackupKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number,
  usage: "encrypt" | "decrypt",
): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      iterations,
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    [usage],
  );
}

export async function encryptMigrationBackup(
  payload: MigrationPayload,
  passphrase: string,
  iterations = DEFAULT_ITERATIONS,
): Promise<string> {
  if (
    typeof passphrase !== "string" ||
    !passphrase.trim() ||
    passphrase.length > 256
  )
    throw new Error("invalidBackupPassword");
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveBackupKey(passphrase, salt, iterations, "encrypt");
  const plaintext = encoder.encode(JSON.stringify(payload));
  const ciphertext = await crypto.subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: encoder.encode(AAD),
    },
    key,
    plaintext,
  );
  const archive: MigrationArchive = {
    format: "gradeviewer-backup",
    version: 1,
    createdAt: Date.now(),
    kdf: {
      name: "PBKDF2-SHA256",
      iterations,
      salt: toBase64(salt),
    },
    cipher: {
      name: "AES-256-GCM",
      iv: toBase64(iv),
      aad: AAD,
      data: toBase64(ciphertext),
    },
  };
  return JSON.stringify(archive);
}

function estimatedArchiveBytes(payload: MigrationPayload): number {
  const plaintextBytes = encoder.encode(JSON.stringify(payload)).byteLength;
  return Math.ceil((plaintextBytes + 16) / 3) * 4;
}

function stripSavedMetadata(payload: MigrationPayload): MigrationPayload {
  if (!payload.local?.saved || payload.local.saved.metadata === undefined)
    return payload;
  const { metadata: _metadata, ...leanSaved } = payload.local.saved;
  return {
    ...payload,
    local: {
      ...payload.local,
      saved: leanSaved,
    },
  };
}

export async function encryptMigrationBackupWithinLimit(
  payload: MigrationPayload,
  passphrase: string,
  options: { maxBytes?: number; iterations?: number } = {},
): Promise<{ encrypted: string; metadataOmitted: boolean }> {
  const maxBytes = options.maxBytes ?? MAX_BACKUP_BYTES;
  const hasMetadata = payload.local?.saved?.metadata !== undefined;
  let metadataOmitted = false;
  let candidate = payload;
  if (hasMetadata && estimatedArchiveBytes(candidate) > maxBytes) {
    candidate = stripSavedMetadata(candidate);
    metadataOmitted = true;
  }
  const encrypted = await encryptMigrationBackup(
    candidate,
    passphrase,
    options.iterations,
  );
  if (encoder.encode(encrypted).byteLength <= maxBytes) {
    return { encrypted, metadataOmitted };
  }
  if (!metadataOmitted && hasMetadata) {
    const retryEncrypted = await encryptMigrationBackup(
      stripSavedMetadata(payload),
      passphrase,
      options.iterations,
    );
    if (encoder.encode(retryEncrypted).byteLength <= maxBytes) {
      return { encrypted: retryEncrypted, metadataOmitted: true };
    }
  }
  throw new Error("backupTooLarge");
}

export async function decryptMigrationBackup(
  rawText: string,
  passphrase: string,
): Promise<MigrationPayload> {
  const parsed = JSON.parse(rawText) as MigrationArchive;
  const key = await deriveBackupKey(
    passphrase,
    fromBase64(parsed.kdf.salt),
    parsed.kdf.iterations,
    "decrypt",
  );
  const decrypted = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(fromBase64(parsed.cipher.iv)),
      additionalData: encoder.encode(AAD),
    },
    key,
    toArrayBuffer(fromBase64(parsed.cipher.data)),
  );
  return JSON.parse(decoder.decode(decrypted)) as MigrationPayload;
}

export function repositorySettingsUrl(workflowUrl?: string): string {
  if (workflowUrl) {
    const match = workflowUrl.match(
      /^https:\/\/github\.com\/([^/]+)\/([^/]+)\//,
    );
    if (match) return `https://github.com/${match[1]}/${match[2]}/settings`;
  }
  return "https://github.com/?tab=repositories";
}
