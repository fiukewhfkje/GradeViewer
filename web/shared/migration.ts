import type { SavedState } from "../src/core/model";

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
  subject?: string;
  profileAccount?: string;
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

export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
const DEFAULT_ITERATIONS = 310_000;
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 1_000_000;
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

export class MigrationError extends Error {
  code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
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
    throw new MigrationError("invalidBackupPassword");
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < MIN_ITERATIONS ||
    iterations > MAX_ITERATIONS
  )
    throw new MigrationError("invalidBackupFile");
  if (!payload || payload.schema !== 1)
    throw new MigrationError("invalidBackupFile");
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
  const serialized = JSON.stringify(archive);
  if (encoder.encode(serialized).byteLength > MAX_BACKUP_BYTES)
    throw new MigrationError("backupTooLarge");
  return serialized;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function validGrade(value: unknown) {
  return (
    isObject(value) &&
    (value.percent === undefined || Number.isFinite(value.percent)) &&
    (value.letter === undefined || typeof value.letter === "string")
  );
}

function validAssignment(a: unknown) {
  return (
    isObject(a) &&
    typeof a.id === "string" &&
    typeof a.title === "string" &&
    isObject(a.score) &&
    typeof a.score.excused === "boolean" &&
    (a.score.earned === undefined || Number.isFinite(a.score.earned)) &&
    (a.score.possible === undefined || Number.isFinite(a.score.possible)) &&
    (a.score.letter === undefined || typeof a.score.letter === "string") &&
    (a.categoryID === undefined || typeof a.categoryID === "string") &&
    (a.due === undefined || Number.isFinite(a.due)) &&
    (a.updated === undefined || Number.isFinite(a.updated)) &&
    Number.isFinite(a.multiplier) &&
    typeof a.excluded === "boolean" &&
    isObject(a.fields) &&
    Object.values(a.fields).every((v) => typeof v === "string")
  );
}

function uniqueStrings(ids: string[]) {
  return new Set(ids).size === ids.length;
}

function validCourse(c: unknown): boolean {
  if (
    !isObject(c) ||
    typeof c.id !== "string" ||
    !c.id ||
    typeof c.title !== "string" ||
    !isObject(c.term) ||
    typeof c.term.id !== "string" ||
    typeof c.term.name !== "string" ||
    !validGrade(c.grade) ||
    !Array.isArray(c.categories) ||
    !c.categories.every(
      (v) =>
        isObject(v) &&
        typeof v.id === "string" &&
        v.id.length > 0 &&
        typeof v.name === "string" &&
        (v.method === "points" || v.method === "percent") &&
        (v.weight === undefined || Number.isFinite(v.weight)) &&
        Number.isFinite(v.dropLowest) &&
        typeof v.excluded === "boolean",
    ) ||
    !Array.isArray(c.assignments) ||
    !c.assignments.every(validAssignment) ||
    (c.catalog !== undefined &&
      (!Array.isArray(c.catalog) || !c.catalog.every(validAssignment))) ||
    !Array.isArray(c.history) ||
    !c.history.every(
      (v) =>
        isObject(v) &&
        typeof v.id === "string" &&
        Number.isFinite(v.date) &&
        validGrade(v.grade) &&
        typeof v.provider === "string",
    ) ||
    !Array.isArray(c.removed) ||
    !c.removed.every((v) => typeof v === "string") ||
    !isObject(c.fields) ||
    !Object.values(c.fields).every((v) => typeof v === "string") ||
    !Number.isFinite(c.fetched)
  )
    return false;
  if (!uniqueStrings(c.categories.map((v) => v.id))) return false;
  if (!uniqueStrings(c.assignments.map((v) => v.id))) return false;
  if (c.catalog && !uniqueStrings(c.catalog.map((v) => v.id))) return false;
  return true;
}

function validScenario(v: unknown) {
  if (
    !isObject(v) ||
    !isObject(v.scores) ||
    !Array.isArray(v.ignored) ||
    !Array.isArray(v.added)
  )
    return false;
  if (!Object.values(v.scores).every((n) => Number.isFinite(n))) return false;
  if (
    v.possiblePoints !== undefined &&
    (!isObject(v.possiblePoints) ||
      !Object.values(v.possiblePoints).every((n) => Number.isFinite(n)))
  )
    return false;
  if (!v.ignored.every((id) => typeof id === "string")) return false;
  if (!v.added.every(validAssignment)) return false;
  return uniqueStrings(v.added.map((a) => a.id));
}

function validGpaCourseSettings(v: unknown) {
  return (
    isObject(v) &&
    (v.level === undefined ||
      v.level === "regular" ||
      v.level === "honors" ||
      v.level === "advanced") &&
    (v.excluded === undefined || typeof v.excluded === "boolean") &&
    (v.credits === undefined ||
      (Number.isFinite(v.credits) &&
        (v.credits as number) > 0 &&
        (v.credits as number) <= 100)) &&
    (v.letter === undefined || typeof v.letter === "string")
  );
}

function validGpaSettings(v: unknown) {
  return (
    isObject(v) &&
    (v.weighting === "equal" || v.weighting === "credits") &&
    isObject(v.courses) &&
    Object.values(v.courses).every(validGpaCourseSettings)
  );
}

function validMetadata(v: unknown) {
  return (
    isObject(v) &&
    Object.values(v).every(
      (entry) =>
        isObject(entry) &&
        typeof entry.account === "string" &&
        Number.isFinite(entry.fetched) &&
        typeof entry.fingerprint === "string" &&
        isObject(entry.payload),
    )
  );
}

function validSavedState(saved: unknown) {
  if (
    !isObject(saved) ||
    saved.schema !== 1 ||
    (saved.account !== undefined && typeof saved.account !== "string") ||
    !Array.isArray(saved.courses) ||
    !saved.courses.every(validCourse) ||
    !uniqueStrings(saved.courses.map((c) => c.id)) ||
    (saved.archivedSchoology !== undefined &&
      (!Array.isArray(saved.archivedSchoology) ||
        !saved.archivedSchoology.every(validCourse) ||
        !uniqueStrings(saved.archivedSchoology.map((c) => c.id)))) ||
    !isObject(saved.scenarios) ||
    !Object.values(saved.scenarios).every(validScenario) ||
    (saved.gpa !== undefined && !validGpaSettings(saved.gpa)) ||
    (saved.carmenGpa !== undefined && !validGpaSettings(saved.carmenGpa)) ||
    (saved.hiddenSchoology !== undefined &&
      (!Array.isArray(saved.hiddenSchoology) ||
        !saved.hiddenSchoology.every((id) => typeof id === "string"))) ||
    (saved.schoologyVisibility !== undefined &&
      (!isObject(saved.schoologyVisibility) ||
        typeof saved.schoologyVisibility.account !== "string" ||
        typeof saved.schoologyVisibility.scope !== "string" ||
        typeof saved.schoologyVisibility.revision !== "number")) ||
    (saved.campusSelected !== undefined &&
      (!Array.isArray(saved.campusSelected) ||
        !saved.campusSelected.every((id) => typeof id === "string"))) ||
    (saved.primaryLms !== undefined &&
      saved.primaryLms !== "schoology" &&
      saved.primaryLms !== "carmen") ||
    (saved.metadata !== undefined && !validMetadata(saved.metadata))
  )
    return false;
  return true;
}

export function sanitizeSavedState(input: unknown): SavedState | undefined {
  if (!validSavedState(input)) return undefined;
  const saved = input as SavedState;
  const out: SavedState = {
    schema: 1,
    courses: saved.courses,
    scenarios: saved.scenarios,
  };
  if (saved.primaryLms !== undefined) out.primaryLms = saved.primaryLms;
  if (saved.account !== undefined) out.account = saved.account;
  if (saved.archivedSchoology !== undefined)
    out.archivedSchoology = saved.archivedSchoology;
  if (saved.campusSelected !== undefined)
    out.campusSelected = saved.campusSelected;
  if (saved.hiddenSchoology !== undefined)
    out.hiddenSchoology = saved.hiddenSchoology;
  if (saved.schoologyVisibility !== undefined)
    out.schoologyVisibility = saved.schoologyVisibility;
  if (saved.gpa !== undefined) out.gpa = saved.gpa;
  if (saved.carmenGpa !== undefined) out.carmenGpa = saved.carmenGpa;
  return out;
}

export async function decryptMigrationBackup(
  rawText: string,
  passphrase: string,
): Promise<MigrationPayload> {
  if (typeof rawText !== "string" || rawText.length > MAX_BACKUP_BYTES)
    throw new MigrationError("backupTooLarge");
  if (
    typeof passphrase !== "string" ||
    !passphrase.trim() ||
    passphrase.length > 256
  )
    throw new MigrationError("invalidBackupPassword");
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new MigrationError("invalidBackupFile");
  }
  if (
    !isObject(parsed) ||
    parsed.format !== "gradeviewer-backup" ||
    parsed.version !== 1 ||
    !isObject(parsed.kdf) ||
    parsed.kdf.name !== "PBKDF2-SHA256" ||
    typeof parsed.kdf.iterations !== "number" ||
    !Number.isSafeInteger(parsed.kdf.iterations) ||
    parsed.kdf.iterations < MIN_ITERATIONS ||
    parsed.kdf.iterations > MAX_ITERATIONS ||
    typeof parsed.kdf.salt !== "string" ||
    !isObject(parsed.cipher) ||
    parsed.cipher.name !== "AES-256-GCM" ||
    parsed.cipher.aad !== AAD ||
    typeof parsed.cipher.iv !== "string" ||
    typeof parsed.cipher.data !== "string"
  )
    throw new MigrationError("invalidBackupFile");

  let salt: Uint8Array, iv: Uint8Array, data: Uint8Array;
  try {
    salt = fromBase64(parsed.kdf.salt);
    iv = fromBase64(parsed.cipher.iv);
    data = fromBase64(parsed.cipher.data);
  } catch {
    throw new MigrationError("invalidBackupFile");
  }
  if (salt.byteLength < 12 || iv.byteLength !== 12 || data.byteLength < 17)
    throw new MigrationError("invalidBackupFile");

  let decrypted: ArrayBuffer;
  try {
    const key = await deriveBackupKey(
      passphrase,
      salt,
      parsed.kdf.iterations,
      "decrypt",
    );
    decrypted = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: toArrayBuffer(iv),
        additionalData: encoder.encode(AAD),
      },
      key,
      toArrayBuffer(data),
    );
  } catch {
    throw new MigrationError("invalidBackupPassword");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(decoder.decode(decrypted));
  } catch {
    throw new MigrationError("invalidBackupFile");
  }
  if (!isObject(payload) || payload.schema !== 1)
    throw new MigrationError("invalidBackupFile");
  if (payload.local !== undefined) {
    if (!isObject(payload.local)) throw new MigrationError("invalidBackupFile");
    if (
      payload.local.saved !== undefined &&
      !validSavedState(payload.local.saved)
    )
      throw new MigrationError("invalidBackupFile");
    if (
      payload.local.appearance !== undefined &&
      !isObject(payload.local.appearance)
    )
      throw new MigrationError("invalidBackupFile");
  }
  if (
    payload.credentials !== undefined &&
    !isObject(payload.credentials)
  )
    throw new MigrationError("invalidBackupFile");

  return payload as unknown as MigrationPayload;
}
