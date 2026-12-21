import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

export const DEFAULT_SUPABASE_METADATA_BUCKET = "creature-metadata";
export const IMAGE_CONTENT_TYPE = "image/png";
export const JSON_CONTENT_TYPE = "application/json; charset=utf-8";
export const IMAGE_CACHE_CONTROL = "public, max-age=31536000, immutable";
export const METADATA_CACHE_CONTROL = "public, max-age=3600";
export const DEFAULT_SUPABASE_CACHE_CONTROL_SEC = "3600";

export interface PutObjectInput {
  readonly key: string;
  readonly body: Uint8Array | Buffer | string;
  readonly contentType: string;
  readonly cacheControl?: string;
}

export interface PutObjectResult {
  readonly key: string;
  readonly bytes: number;
  readonly contentType: string;
  readonly location: string;
}

export interface MetadataStorage {
  putObject(input: PutObjectInput): Promise<PutObjectResult>;
}

export interface SupabaseStorageUploadOptions {
  readonly contentType?: string;
  readonly cacheControl?: string;
  readonly upsert?: boolean;
}

export interface SupabaseStorageBucketLike {
  upload(
    path: string,
    fileBody: Uint8Array | Buffer,
    fileOptions?: SupabaseStorageUploadOptions,
  ): Promise<{ readonly data: { readonly path: string } | null; readonly error: { readonly message: string } | null }>;
}

export interface SupabaseStorageClientLike {
  readonly storage: {
    from(bucketId: string): SupabaseStorageBucketLike;
  };
}

export interface SupabaseStorageConfig {
  readonly supabaseUrl: string;
  readonly serviceRoleKey: string;
  readonly bucket: string;
}

export interface SupabaseStorageOptions {
  readonly bucket?: string;
  readonly supabaseUrl?: string;
  readonly serviceRoleKey?: string;
  readonly client?: SupabaseStorageClientLike;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Validates a relative storage key (forward slashes, no leading slash, no `..`).
 */
export function normalizeStorageKey(key: string): string {
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new Error("Storage key must be a non-empty string.");
  }
  if (key.includes("\0") || key.includes("\\")) {
    throw new Error(`Invalid storage key "${key}": contains disallowed characters.`);
  }
  if (key.startsWith("/") || key.endsWith("/")) {
    throw new Error(`Invalid storage key "${key}": must not start or end with "/".`);
  }
  const segments = key.split("/");
  if (segments.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
    throw new Error(`Invalid storage key "${key}": contains unsafe path segments.`);
  }
  return segments.join("/");
}

function toBytes(body: Uint8Array | Buffer | string): Buffer {
  if (typeof body === "string") {
    return Buffer.from(body, "utf8");
  }
  return Buffer.isBuffer(body) ? body : Buffer.from(body.buffer, body.byteOffset, body.byteLength);
}

/**
 * Converts a standard HTTP Cache-Control string (e.g. "public, max-age=31536000, immutable")
 * or plain numeric seconds string into the seconds value expected by Supabase Storage.
 */
export function toSupabaseCacheControlSeconds(cacheControl?: string): string {
  if (!cacheControl || cacheControl.trim().length === 0) {
    return DEFAULT_SUPABASE_CACHE_CONTROL_SEC;
  }
  const trimmed = cacheControl.trim();
  if (/^[0-9]+$/.test(trimmed)) {
    return trimmed;
  }
  const match = /(?:^|[,\s])max-age=([0-9]+)(?:$|[,\s])/i.exec(trimmed);
  if (match && match[1]) {
    return match[1];
  }
  return DEFAULT_SUPABASE_CACHE_CONTROL_SEC;
}

export function resolveSupabaseStorageBucket(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  const raw = env.METADATA_SUPABASE_BUCKET?.trim();
  if (raw && raw.length > 0) {
    return raw;
  }
  return DEFAULT_SUPABASE_METADATA_BUCKET;
}

export function resolveSupabaseStorageConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SupabaseStorageConfig {
  const supabaseUrl = (env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim();
  const serviceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim();
  const bucket = resolveSupabaseStorageBucket(env);

  if (supabaseUrl.length === 0) {
    throw new Error(
      "Missing SUPABASE_URL (or NEXT_PUBLIC_SUPABASE_URL) for SupabaseStorage.",
    );
  }
  if (serviceRoleKey.length === 0) {
    throw new Error("Missing SUPABASE_SERVICE_ROLE_KEY for SupabaseStorage.");
  }

  return { supabaseUrl, serviceRoleKey, bucket };
}

/**
 * Writes metadata objects to a local directory, creating parent folders on demand.
 */
export class LocalStorage implements MetadataStorage {
  readonly rootDir: string;

  constructor(rootDir: string) {
    if (typeof rootDir !== "string" || rootDir.trim().length === 0) {
      throw new Error("LocalStorage requires a non-empty rootDir.");
    }
    this.rootDir = path.resolve(rootDir);
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    const key = normalizeStorageKey(input.key);
    const targetPath = path.resolve(this.rootDir, ...key.split("/"));
    const rel = path.relative(this.rootDir, targetPath);
    if (rel.startsWith("..") || path.isAbsolute(rel)) {
      throw new Error(`Resolved path for key "${key}" escapes LocalStorage rootDir.`);
    }

    const bytes = toBytes(input.body);
    await mkdir(path.dirname(targetPath), { recursive: true });
    await writeFile(targetPath, bytes);

    return {
      key,
      bytes: bytes.byteLength,
      contentType: input.contentType,
      location: targetPath,
    };
  }
}

/**
 * Stores metadata objects in a Supabase Storage bucket with idempotent upsert,
 * explicit Content-Type, and Cache-Control headers. Never creates buckets.
 */
export class SupabaseStorage implements MetadataStorage {
  readonly bucket: string;
  private readonly client: SupabaseStorageClientLike;

  constructor(options: SupabaseStorageOptions = {}) {
    const env = options.env ?? process.env;
    const bucket = (options.bucket ?? resolveSupabaseStorageBucket(env)).trim();
    if (bucket.length === 0) {
      throw new Error("SupabaseStorage requires a non-empty bucket name.");
    }
    this.bucket = bucket;

    if (options.client) {
      this.client = options.client;
      return;
    }

    const supabaseUrl = (
      options.supabaseUrl ??
      env.SUPABASE_URL ??
      env.NEXT_PUBLIC_SUPABASE_URL ??
      ""
    ).trim();
    const serviceRoleKey = (
      options.serviceRoleKey ??
      env.SUPABASE_SERVICE_ROLE_KEY ??
      ""
    ).trim();

    if (supabaseUrl.length === 0) {
      throw new Error(
        "SupabaseStorage requires supabaseUrl (or SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL) when no client is injected.",
      );
    }
    if (serviceRoleKey.length === 0) {
      throw new Error(
        "SupabaseStorage requires serviceRoleKey (or SUPABASE_SERVICE_ROLE_KEY) when no client is injected.",
      );
    }

    this.client = createClient(supabaseUrl, serviceRoleKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    }) as unknown as SupabaseStorageClientLike;
  }

  async putObject(input: PutObjectInput): Promise<PutObjectResult> {
    const key = normalizeStorageKey(input.key);
    const bytes = toBytes(input.body);
    const cacheControl = toSupabaseCacheControlSeconds(input.cacheControl);

    const { error } = await this.client.storage.from(this.bucket).upload(key, bytes, {
      contentType: input.contentType,
      cacheControl,
      upsert: true,
    });

    if (error) {
      throw new Error(
        `SupabaseStorage upload failed for "${this.bucket}/${key}": ${error.message}`,
      );
    }

    return {
      key,
      bytes: bytes.byteLength,
      contentType: input.contentType,
      location: `supabase://${this.bucket}/${key}`,
    };
  }
}
