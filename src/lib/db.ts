import {
  ALLOWED_REACTIONS,
  type BackupPayload,
  type ChannelState,
  type MediaItem,
  type Post,
  type ReactionEmoji,
  type VisitorReactionsMap,
} from '../types/channel';
import { createSeedState } from './seedData';

const DB_NAME = 'la_flavor_hub_db';
const DB_VERSION = 1;
const STORE_STATE = 'state';
const STORE_MEDIA = 'media';
const STATE_KEY = 'channel_state';
const STATE_BACKUP_LS_KEY = 'lfh_channel_state_v2';
const LEGACY_STATE_BACKUP_LS_KEY = 'lfh_channel_state_v1';
const VISITOR_REACTIONS_KEY = 'lfh_visitor_reactions_v1';

export const CLOUD_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes

interface CachedCloudEnvelope {
  version: 2;
  source: 'cloud';
  syncedAt: number;
  hasMoreOlder?: boolean;
  state: ChannelState;
}

export interface VerifiedCloudCacheMeta {
  state: ChannelState;
  syncedAt: number;
  hasMoreOlder: boolean;
}

interface StoredMediaRecord {
  buffer: ArrayBuffer;
  mimeType: string;
  name?: string;
}

// Fast in-memory cache so uploads & previews always work smoothly even if IndexedDB is slow or restricted
const memoryMediaStore = new Map<string, Blob>();
let memoryState: ChannelState | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }

    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        dbPromise = null;
        reject(new Error('Storage timed out.'));
      }
    }, 1500);

    try {
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_STATE)) {
          db.createObjectStore(STORE_STATE);
        }
        if (!db.objectStoreNames.contains(STORE_MEDIA)) {
          db.createObjectStore(STORE_MEDIA);
        }
      };
      request.onsuccess = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        dbPromise = null;
        reject(request.error || new Error('Failed to open local database.'));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        dbPromise = null;
        reject(new Error('Local database is blocked by another tab.'));
      };
    } catch (err) {
      if (!settled) {
        settled = true;
        window.clearTimeout(timer);
        dbPromise = null;
        reject(err instanceof Error ? err : new Error('Failed to open local database.'));
      }
    }
  });
  return dbPromise;
}

function sanitizeReactions(raw: Record<string, unknown> | undefined) {
  const clean: Partial<Record<ReactionEmoji, number>> = {};
  if (!raw || typeof raw !== 'object') return clean;
  for (const emoji of ALLOWED_REACTIONS) {
    const val = raw[emoji];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      clean[emoji] = Math.floor(val);
    }
  }
  return clean;
}

function normalizeState(raw: ChannelState): ChannelState {
  const seed = createSeedState();
  const posts: Post[] = Array.isArray(raw?.posts)
    ? raw.posts.map((p) => ({
        id: String(p.id),
        text: typeof p.text === 'string' ? p.text : '',
        media: Array.isArray(p.media) ? p.media : [],
        timestamp: p.timestamp || new Date().toISOString(),
        views:
          typeof p.views === 'number' && Number.isFinite(p.views)
            ? Math.max(0, Math.floor(p.views))
            : 0,
        reactions: sanitizeReactions(p.reactions as Record<string, unknown>),
        pinned: Boolean(p.pinned),
      }))
    : seed.posts;

  return {
    channel: {
      name: raw?.channel?.name?.trim() || seed.channel.name,
      avatarSrc:
        typeof raw?.channel?.avatarSrc === 'string'
          ? raw.channel.avatarSrc
          : seed.channel.avatarSrc,
      avatarMediaId:
        typeof raw?.channel?.avatarMediaId === 'string'
          ? raw.channel.avatarMediaId
          : undefined,
      avatarStoragePath:
        typeof raw?.channel?.avatarStoragePath === 'string'
          ? raw.channel.avatarStoragePath
          : undefined,
      avatarBlobKey: raw?.channel?.avatarBlobKey,
      description:
        typeof raw?.channel?.description === 'string'
          ? raw.channel.description
          : seed.channel.description,
      subscribers:
        typeof raw?.channel?.subscribers === 'number' && Number.isFinite(raw.channel.subscribers)
          ? Math.max(0, Math.floor(raw.channel.subscribers))
          : seed.channel.subscribers,
      telegramUrl: raw?.channel?.telegramUrl?.trim() || seed.channel.telegramUrl,
      verified: raw?.channel?.verified ?? true,
    },
    settings: {
      reactionsEnabled:
        typeof raw?.settings?.reactionsEnabled === 'boolean'
          ? raw.settings.reactionsEnabled
          : true,
    },
    posts,
  };
}

function saveStateToLocalStorage(
  state: ChannelState,
  opts?: { hasMoreOlder?: boolean; syncedAt?: number },
): void {
  try {
    localStorage.removeItem(LEGACY_STATE_BACKUP_LS_KEY);
    const envelope: CachedCloudEnvelope = {
      version: 2,
      source: 'cloud',
      syncedAt: opts?.syncedAt ?? Date.now(),
      hasMoreOlder: opts?.hasMoreOlder,
      state,
    };
    localStorage.setItem(STATE_BACKUP_LS_KEY, JSON.stringify(envelope));
  } catch {
    // Ignore localStorage quota limits
  }
}

export function isCloudCacheFresh(syncedAt: number, ttlMs = CLOUD_CACHE_TTL_MS): boolean {
  return Number.isFinite(syncedAt) && syncedAt > 0 && Date.now() - syncedAt < ttlMs;
}

/**
 * Synchronously reads the last verified cloud snapshot along with its cache timestamp
 * and pagination flag so returning visitors render instantly with zero Firestore reads.
 */
export function loadVerifiedCloudCacheMetaSync(): VerifiedCloudCacheMeta | null {
  try {
    // Purge legacy v1 cache that could hold pre-cloud sample seed posts
    if (localStorage.getItem(LEGACY_STATE_BACKUP_LS_KEY) !== null) {
      localStorage.removeItem(LEGACY_STATE_BACKUP_LS_KEY);
    }
    const raw = localStorage.getItem(STATE_BACKUP_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedCloudEnvelope>;
    if (
      parsed &&
      parsed.version === 2 &&
      parsed.source === 'cloud' &&
      parsed.state?.channel &&
      Array.isArray(parsed.state.posts)
    ) {
      const normalized = normalizeState(parsed.state);
      memoryState = normalized;
      return {
        state: normalized,
        syncedAt: typeof parsed.syncedAt === 'number' ? parsed.syncedAt : 0,
        hasMoreOlder: Boolean(parsed.hasMoreOlder),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Synchronously reads the last verified cloud snapshot so returning visitors see
 * up-to-date content instantly with zero spinner, while brand-new devices return null
 * (never flashing old sample seed data).
 */
export function loadVerifiedCloudCacheSync(): ChannelState | null {
  return loadVerifiedCloudCacheMetaSync()?.state ?? null;
}

export async function clearCachedChannelState(): Promise<void> {
  memoryState = null;
  try {
    localStorage.removeItem(LEGACY_STATE_BACKUP_LS_KEY);
    localStorage.removeItem(STATE_BACKUP_LS_KEY);
  } catch {
    // Ignore
  }
  try {
    const db = await openDB();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_STATE, 'readwrite');
      tx.objectStore(STORE_STATE).delete(STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore
  }
}

export async function loadChannelState(): Promise<ChannelState | null> {
  const fromLs = loadVerifiedCloudCacheSync();
  if (fromLs) {
    return fromLs;
  }

  try {
    const db = await openDB();
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE_STATE, 'readonly');
      const store = tx.objectStore(STORE_STATE);
      const req = store.get(STATE_KEY);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    if (
      raw &&
      typeof raw === 'object' &&
      'version' in raw &&
      (raw as CachedCloudEnvelope).version === 2 &&
      (raw as CachedCloudEnvelope).source === 'cloud' &&
      (raw as CachedCloudEnvelope).state?.channel
    ) {
      const normalized = normalizeState((raw as CachedCloudEnvelope).state);
      memoryState = normalized;
      saveStateToLocalStorage(normalized);
      return normalized;
    }

    // Legacy unsynced record: purge so stale seed content never flashes
    if (raw) {
      void clearCachedChannelState();
    }
    return null;
  } catch {
    return memoryState ? normalizeState(memoryState) : null;
  }
}

export async function saveChannelState(
  state: ChannelState,
  opts?: { hasMoreOlder?: boolean; syncedAt?: number },
): Promise<void> {
  const normalized = normalizeState(state);
  memoryState = normalized;
  const existingMeta = loadVerifiedCloudCacheMetaSync();
  const syncedAt = opts?.syncedAt ?? Date.now();
  const hasMoreOlder = opts?.hasMoreOlder ?? existingMeta?.hasMoreOlder ?? false;
  saveStateToLocalStorage(normalized, { hasMoreOlder, syncedAt });

  try {
    const db = await openDB();
    const envelope: CachedCloudEnvelope = {
      version: 2,
      source: 'cloud',
      syncedAt,
      hasMoreOlder,
      state: normalized,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_STATE, 'readwrite');
      tx.objectStore(STORE_STATE).put(envelope, STATE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to save channel data.'));
    });
  } catch {
    // Keep changes live in memory + localStorage fallback even if IndexedDB is restricted
  }
}

/**
 * Stores uploaded images/videos reliably across Chrome, Safari, iOS, and iframes.
 * Uses ArrayBuffer serialization inside IndexedDB (avoiding Safari Blob serialization bugs)
 * plus an instant in-memory cache so previews never fail.
 */
export async function saveMediaBlob(
  key: string,
  blob: Blob,
  meta?: { mimeType?: string; name?: string },
): Promise<{ blob: Blob; persisted: boolean }> {
  const mimeType = meta?.mimeType || blob.type || 'application/octet-stream';
  const buffer = await blob.arrayBuffer();
  const normalizedBlob = new Blob([buffer], { type: mimeType });

  // Instant in-memory availability
  memoryMediaStore.set(key, normalizedBlob);

  try {
    const db = await openDB();
    const record: StoredMediaRecord = {
      buffer,
      mimeType,
      name: meta?.name,
    };
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      tx.objectStore(STORE_MEDIA).put(record, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to store media file.'));
    });
    return { blob: normalizedBlob, persisted: true };
  } catch {
    // Fallback: try storing the Blob directly in case ArrayBuffer serialization failed
    try {
      const db = await openDB();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_MEDIA, 'readwrite');
        tx.objectStore(STORE_MEDIA).put(normalizedBlob, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Failed to store media file.'));
      });
      return { blob: normalizedBlob, persisted: true };
    } catch {
      return { blob: normalizedBlob, persisted: false };
    }
  }
}

export async function getMediaBlob(key: string): Promise<Blob | null> {
  const cached = memoryMediaStore.get(key);
  if (cached) return cached;

  try {
    const db = await openDB();
    const raw = await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA, 'readonly');
      const req = tx.objectStore(STORE_MEDIA).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    if (!raw) return null;

    if (raw instanceof Blob) {
      memoryMediaStore.set(key, raw);
      return raw;
    }

    if (
      typeof raw === 'object' &&
      'buffer' in raw &&
      (raw as StoredMediaRecord).buffer instanceof ArrayBuffer
    ) {
      const rec = raw as StoredMediaRecord;
      const reconstructed = new Blob([rec.buffer], {
        type: rec.mimeType || 'application/octet-stream',
      });
      memoryMediaStore.set(key, reconstructed);
      return reconstructed;
    }

    return null;
  } catch {
    return null;
  }
}

export async function deleteMediaBlob(key: string): Promise<void> {
  memoryMediaStore.delete(key);
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      tx.objectStore(STORE_MEDIA).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Best-effort cleanup
  }
}

export async function clearUnusedMediaBlobs(state: ChannelState): Promise<void> {
  try {
    const referenced = new Set<string>();
    if (state.channel.avatarBlobKey) referenced.add(state.channel.avatarBlobKey);
    for (const post of state.posts) {
      for (const m of post.media) {
        if (m.blobKey) referenced.add(m.blobKey);
      }
    }
    for (const k of Array.from(memoryMediaStore.keys())) {
      if (!referenced.has(k)) memoryMediaStore.delete(k);
    }
    const db = await openDB();
    const keys = await new Promise<IDBValidKey[]>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA, 'readonly');
      const req = tx.objectStore(STORE_MEDIA).getAllKeys();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
    const tx = db.transaction(STORE_MEDIA, 'readwrite');
    const store = tx.objectStore(STORE_MEDIA);
    for (const k of keys) {
      if (typeof k === 'string' && !referenced.has(k)) {
        store.delete(k);
      }
    }
    await new Promise<void>((resolve) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore cleanup errors
  }
}

export async function clearAllMediaBlobs(): Promise<void> {
  memoryMediaStore.clear();
  try {
    const db = await openDB();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_MEDIA, 'readwrite');
      tx.objectStore(STORE_MEDIA).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error || new Error('Failed to read media file.'));
    reader.readAsDataURL(blob);
  });
}

async function dataUrlToBlob(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

export async function exportFullBackup(state: ChannelState): Promise<BackupPayload> {
  const mediaBlobs: BackupPayload['mediaBlobs'] = {};
  const allMedia: MediaItem[] = state.posts.flatMap((p) => p.media);

  for (const item of allMedia) {
    if (item.blobKey && !mediaBlobs[item.blobKey]) {
      const blob = await getMediaBlob(item.blobKey);
      if (blob) {
        mediaBlobs[item.blobKey] = {
          dataUrl: await blobToDataUrl(blob),
          mimeType: item.mimeType || blob.type || 'application/octet-stream',
          name: item.name || item.blobKey,
        };
      }
    }
  }

  let avatarDataUrl: string | null = null;
  if (state.channel.avatarBlobKey) {
    const blob = await getMediaBlob(state.channel.avatarBlobKey);
    if (blob) {
      avatarDataUrl = await blobToDataUrl(blob);
    }
  } else if (state.channel.avatarSrc?.startsWith('data:image/')) {
    avatarDataUrl = state.channel.avatarSrc;
  }

  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    channel: state.channel,
    settings: state.settings,
    posts: state.posts,
    mediaBlobs,
    avatarDataUrl,
  };
}

export async function importFullBackup(payload: unknown): Promise<ChannelState> {
  if (!payload || typeof payload !== 'object') {
    throw new Error('Invalid backup file format.');
  }
  const data = payload as Partial<BackupPayload>;
  if (!data.channel || !Array.isArray(data.posts)) {
    throw new Error('Backup file is missing channel info or posts.');
  }

  await clearAllMediaBlobs();

  if (data.mediaBlobs && typeof data.mediaBlobs === 'object') {
    for (const [key, entry] of Object.entries(data.mediaBlobs)) {
      if (entry && typeof entry.dataUrl === 'string' && entry.dataUrl.startsWith('data:')) {
        const blob = await dataUrlToBlob(entry.dataUrl);
        await saveMediaBlob(key, blob, { mimeType: entry.mimeType, name: entry.name });
      }
    }
  }

  if (
    data.channel.avatarBlobKey &&
    typeof data.avatarDataUrl === 'string' &&
    data.avatarDataUrl.startsWith('data:')
  ) {
    const avatarBlob = await dataUrlToBlob(data.avatarDataUrl);
    await saveMediaBlob(data.channel.avatarBlobKey, avatarBlob, { name: 'avatar' });
  }

  const nextState = normalizeState({
    channel: data.channel,
    settings: data.settings ?? { reactionsEnabled: true },
    posts: data.posts,
  });

  await saveChannelState(nextState);
  return nextState;
}

export function loadVisitorReactions(): VisitorReactionsMap {
  try {
    const raw = localStorage.getItem(VISITOR_REACTIONS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const clean: VisitorReactionsMap = {};
    for (const [postId, list] of Object.entries(parsed)) {
      if (Array.isArray(list)) {
        const valid = list.filter((e): e is ReactionEmoji =>
          (ALLOWED_REACTIONS as readonly string[]).includes(String(e)),
        );
        if (valid.length > 0) {
          clean[postId] = [valid[0]];
        }
      }
    }
    return clean;
  } catch {
    return {};
  }
}

export function saveVisitorReactions(map: VisitorReactionsMap): void {
  try {
    localStorage.setItem(VISITOR_REACTIONS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota errors for visitor preference map
  }
}
