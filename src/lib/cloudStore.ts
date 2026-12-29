import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  startAfter,
  updateDoc,
  writeBatch,
  type DocumentData,
  type FieldValue,
  type QueryDocumentSnapshot,
  type Timestamp,
} from 'firebase/firestore';
import {
  ALLOWED_REACTIONS,
  type ChannelInfo,
  type ChannelSettings,
  type ChannelState,
  type MediaItem,
  type Post,
  type ReactionCounts,
  type ReactionEmoji,
} from '../types/channel';
import {
  OperationType,
  db,
  handleFirestoreError,
  isQuotaExceededError,
} from './firebase';
import { getMediaBlob, saveChannelState, saveMediaBlob } from './db';
import { compressImageForCloud, createId } from './formatters';
import { createSeedState } from './seedData';

const CHANNEL_COLLECTION = 'channel';
const CHANNEL_DOC_ID = 'main';
const POSTS_COLLECTION = 'posts';
const MEDIA_COLLECTION = 'media';
const CHUNKS_SUBCOLLECTION = 'chunks';
const MAX_POSTS_QUERY = 200;
export const POSTS_PAGE_SIZE = 12;

export const FREE_MAX_VIDEO_BYTES = 5 * 1024 * 1024; // 5 MB direct free cloud video limit
const VIDEO_CHUNK_CHARS = 600_000; // ~450 KB binary per Firestore chunk doc (safe under 1 MiB)

interface FirestoreChannelData {
  name: string;
  avatarSrc: string;
  avatarMediaId?: string;
  avatarStoragePath?: string;
  description: string;
  subscribers: number;
  telegramUrl: string;
  verified: boolean;
  reactionsEnabled: boolean;
  seeded: boolean;
  updatedAt: FieldValue | Timestamp;
  updatedBy: string;
}

interface FirestorePostData {
  text: string;
  media: Array<{
    id: string;
    type: 'image' | 'video';
    src: string;
    mediaId?: string;
    chunkCount?: number;
    storagePath?: string;
    mimeType: string;
    name: string;
    size?: number;
  }>;
  timestamp: string;
  views: number;
  reactions: ReactionCounts;
  pinned: boolean;
  createdAt: FieldValue | Timestamp;
  updatedAt: FieldValue | Timestamp;
  updatedBy: string;
}

interface FirestoreMediaDoc {
  type: 'image' | 'video';
  mimeType: string;
  name: string;
  data: string;
  chunkCount: number;
  createdAt: FieldValue | Timestamp;
  createdBy: string;
}

export interface CloudSyncSnapshot {
  state: ChannelState;
  hasChannelDoc: boolean;
  hasPosts: boolean;
  hasMoreOlder?: boolean;
  syncedAt?: number;
}

export interface OlderPostsPage {
  posts: Post[];
  hasMoreOlder: boolean;
}

function sanitizeSafeUrlOrPath(raw: string, fallback = ''): string {
  const trimmed = (raw || '').trim();
  if (!trimmed) return fallback;
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://') || trimmed.startsWith('/')) {
    return trimmed.slice(0, 2048);
  }
  return fallback;
}

function sanitizeHttpUrl(raw: string, fallback: string): string {
  const trimmed = (raw || '').trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed.slice(0, 500);
  }
  if (/^t\.me\//i.test(trimmed)) {
    return `https://${trimmed}`.slice(0, 500);
  }
  return fallback;
}

function sanitizeReactions(raw: unknown): ReactionCounts {
  const clean: ReactionCounts = {};
  if (!raw || typeof raw !== 'object') return clean;
  const record = raw as Record<string, unknown>;
  for (const emoji of ALLOWED_REACTIONS) {
    const val = record[emoji];
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      clean[emoji] = Math.min(100_000_000, Math.floor(val));
    }
  }
  return clean;
}

function sanitizeMediaForFirestore(items: MediaItem[]): FirestorePostData['media'] {
  return items
    .slice(0, 50)
    .map((item) => {
      const clean: FirestorePostData['media'][number] = {
        id: String(item.id || `m_${Date.now()}`).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128),
        type: item.type === 'video' ? 'video' : 'image',
        src: sanitizeSafeUrlOrPath(item.src, ''),
        mimeType: String(item.mimeType || (item.type === 'video' ? 'video/mp4' : 'image/jpeg')).slice(0, 128),
        name: String(item.name || 'media').slice(0, 255),
      };
      if (item.mediaId) {
        clean.mediaId = String(item.mediaId).replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
      }
      if (typeof item.chunkCount === 'number' && Number.isFinite(item.chunkCount) && item.chunkCount >= 0) {
        clean.chunkCount = Math.floor(item.chunkCount);
      }
      if (item.storagePath) {
        clean.storagePath = String(item.storagePath).slice(0, 512);
      }
      if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0) {
        clean.size = Math.floor(item.size);
      }
      return clean;
    })
    .filter((item) => item.src.length > 0 || Boolean(item.mediaId));
}

function buildChannelPayload(
  channel: ChannelInfo,
  settings: ChannelSettings,
  uid: string,
  seeded: boolean,
): FirestoreChannelData {
  const seed = createSeedState();
  const payload: FirestoreChannelData = {
    name: (channel.name || seed.channel.name).trim().slice(0, 120) || seed.channel.name,
    avatarSrc: sanitizeSafeUrlOrPath(channel.avatarSrc, ''),
    description: (channel.description ?? '').trim().slice(0, 1000),
    subscribers: Math.min(
      1_000_000_000,
      Math.max(0, Math.floor(Number(channel.subscribers || 0))),
    ),
    telegramUrl: sanitizeHttpUrl(channel.telegramUrl, seed.channel.telegramUrl),
    verified: Boolean(channel.verified),
    reactionsEnabled: Boolean(settings.reactionsEnabled),
    seeded,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
  if (channel.avatarMediaId) {
    payload.avatarMediaId = channel.avatarMediaId.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  }
  if (channel.avatarStoragePath) {
    payload.avatarStoragePath = channel.avatarStoragePath.slice(0, 512);
  }
  return payload;
}

function buildPostPayload(
  post: Post,
  uid: string,
  createdAtValue: FieldValue | Timestamp,
): FirestorePostData {
  return {
    text: (post.text ?? '').slice(0, 10_000),
    media: sanitizeMediaForFirestore(post.media),
    timestamp: (post.timestamp || new Date().toISOString()).slice(0, 64),
    views: Math.min(1_000_000_000, Math.max(0, Math.floor(Number(post.views || 0)))),
    reactions: sanitizeReactions(post.reactions),
    pinned: Boolean(post.pinned),
    createdAt: createdAtValue,
    updatedAt: serverTimestamp(),
    updatedBy: uid,
  };
}

function blobToBase64Raw(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error('Could not read video file.'));
    reader.readAsDataURL(blob);
  });
}

function base64ChunksToBlob(chunks: string[], mimeType: string): Blob {
  const byteArrays: Uint8Array<ArrayBuffer>[] = chunks.map((chunk) => {
    const binary = atob(chunk);
    const len = binary.length;
    const buffer = new ArrayBuffer(len);
    const bytes = new Uint8Array(buffer);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  });
  return new Blob(byteArrays, { type: mimeType });
}

async function dataUrlToBlobSafe(dataUrl: string): Promise<Blob> {
  const res = await fetch(dataUrl);
  return res.blob();
}

function mapChannelDocData(data: Partial<FirestoreChannelData>) {
  const seed = createSeedState();
  return {
    channel: {
      name: typeof data.name === 'string' && data.name.trim() ? data.name : seed.channel.name,
      avatarSrc:
        typeof data.avatarSrc === 'string' ? data.avatarSrc : seed.channel.avatarSrc,
      avatarMediaId:
        typeof data.avatarMediaId === 'string' ? data.avatarMediaId : undefined,
      avatarStoragePath:
        typeof data.avatarStoragePath === 'string' ? data.avatarStoragePath : undefined,
      description:
        typeof data.description === 'string' ? data.description : seed.channel.description,
      subscribers:
        typeof data.subscribers === 'number' && Number.isFinite(data.subscribers)
          ? Math.max(0, Math.floor(data.subscribers))
          : seed.channel.subscribers,
      telegramUrl:
        typeof data.telegramUrl === 'string' && data.telegramUrl.trim()
          ? data.telegramUrl
          : seed.channel.telegramUrl,
      verified: typeof data.verified === 'boolean' ? data.verified : true,
    } satisfies ChannelInfo,
    settings: {
      reactionsEnabled:
        typeof data.reactionsEnabled === 'boolean' ? data.reactionsEnabled : true,
    } satisfies ChannelSettings,
  };
}

function mapPostSnapshotDoc(d: QueryDocumentSnapshot<DocumentData>): Post {
  const data = d.data() as Partial<FirestorePostData>;
  if (data.createdAt && typeof (data.createdAt as Timestamp).toMillis === 'function') {
    cachedPostCreatedAt.set(d.id, data.createdAt as Timestamp);
  }
  return {
    id: d.id,
    text: typeof data.text === 'string' ? data.text : '',
    media: Array.isArray(data.media)
      ? data.media.map((m) => ({
          id: String(m.id),
          type: m.type === 'video' ? 'video' : 'image',
          src: typeof m.src === 'string' ? m.src : '',
          mediaId: typeof m.mediaId === 'string' ? m.mediaId : undefined,
          chunkCount: typeof m.chunkCount === 'number' ? m.chunkCount : undefined,
          storagePath: typeof m.storagePath === 'string' ? m.storagePath : undefined,
          mimeType: typeof m.mimeType === 'string' ? m.mimeType : 'image/jpeg',
          name: typeof m.name === 'string' ? m.name : 'media',
          size: typeof m.size === 'number' ? m.size : undefined,
        }))
      : [],
    timestamp: typeof data.timestamp === 'string' ? data.timestamp : new Date().toISOString(),
    views:
      typeof data.views === 'number' && Number.isFinite(data.views)
        ? Math.max(0, Math.floor(data.views))
        : 0,
    reactions: sanitizeReactions(data.reactions),
    pinned: Boolean(data.pinned),
  };
}

/**
 * Quota-friendly one-time fetch for channel metadata + the most recent page of posts.
 * Returns posts in chronological order (oldest at top, newest at bottom) so the
 * Telegram-style layout stays identical while reading at most POSTS_PAGE_SIZE + 1 docs.
 */
export async function fetchLatestChannelPage(
  pageSize = POSTS_PAGE_SIZE,
): Promise<CloudSyncSnapshot> {
  const safeLimit = Math.min(MAX_POSTS_QUERY, Math.max(1, pageSize + 1));
  const seed = createSeedState();
  const channelRef = doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID);
  const postsQuery = query(
    collection(db, POSTS_COLLECTION),
    orderBy('timestamp', 'desc'),
    limit(safeLimit),
  );

  const [channelSnap, postsSnap] = await Promise.all([
    getDoc(channelRef),
    getDocs(postsQuery),
  ]);

  let hasChannelDoc = false;
  let channel: ChannelInfo = seed.channel;
  let settings: ChannelSettings = seed.settings;

  if (channelSnap.exists()) {
    hasChannelDoc = true;
    const mapped = mapChannelDocData(channelSnap.data() as Partial<FirestoreChannelData>);
    channel = mapped.channel;
    settings = mapped.settings;
  }

  const hasMoreOlder = postsSnap.docs.length > pageSize;
  const pageDocs = postsSnap.docs.slice(0, pageSize);
  const posts = pageDocs.map(mapPostSnapshotDoc).reverse(); // oldest -> newest
  const syncedAt = Date.now();
  const state: ChannelState = { channel, settings, posts };

  if (hasChannelDoc || posts.length > 0) {
    await saveChannelState(state, { hasMoreOlder, syncedAt });
  }

  return {
    state,
    hasChannelDoc,
    hasPosts: posts.length > 0,
    hasMoreOlder,
    syncedAt,
  };
}

/**
 * Fetches the next page of older posts strictly before oldestTimestamp using a
 * bounded one-time query. Returns posts ordered oldest -> newest for prepending.
 */
export async function fetchOlderPostsPage(
  oldestTimestamp: string,
  pageSize = POSTS_PAGE_SIZE,
): Promise<OlderPostsPage> {
  const safeLimit = Math.min(MAX_POSTS_QUERY, Math.max(1, pageSize + 1));
  const postsQuery = query(
    collection(db, POSTS_COLLECTION),
    orderBy('timestamp', 'desc'),
    startAfter(oldestTimestamp),
    limit(safeLimit),
  );
  const postsSnap = await getDocs(postsQuery);
  const hasMoreOlder = postsSnap.docs.length > pageSize;
  const pageDocs = postsSnap.docs.slice(0, pageSize);
  const posts = pageDocs.map(mapPostSnapshotDoc).reverse();
  return { posts, hasMoreOlder };
}

/**
 * Subscribes in real time to /channel/main and /posts (chronological, bounded).
 * Never writes inside onSnapshot. Mirrors snapshots to local cache for fast warm boot.
 */
export function subscribeChannelAndPosts(
  onUpdate: (snap: CloudSyncSnapshot) => void,
  onError?: (err: unknown) => void,
): () => void {
  const seed = createSeedState();
  let channelLoaded = false;
  let postsLoaded = false;
  let hasChannelDoc = false;
  let latestChannel: ChannelInfo = seed.channel;
  let latestSettings: ChannelSettings = seed.settings;
  let latestPosts: Post[] = [];
  const createdAtMap = new Map<string, Timestamp>();

  let channelErrored = false;
  let postsErrored = false;

  const emitIfReady = () => {
    if (!channelLoaded || !postsLoaded) return;
    if (channelErrored && postsErrored) return;
    // Never overwrite a valid cached post list with an empty array when the posts listener errored
    if (postsErrored && latestPosts.length === 0) return;
    const state: ChannelState = {
      channel: latestChannel,
      settings: latestSettings,
      posts: latestPosts,
    };
    if (hasChannelDoc || latestPosts.length > 0) {
      void saveChannelState(state);
    }
    onUpdate({
      state,
      hasChannelDoc,
      hasPosts: latestPosts.length > 0,
    });
  };

  const channelRef = doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID);
  const unsubChannel = onSnapshot(
    channelRef,
    (snapshot) => {
      channelLoaded = true;
      if (snapshot.exists()) {
        hasChannelDoc = true;
        const data = snapshot.data() as Partial<FirestoreChannelData>;
        latestChannel = {
          name: typeof data.name === 'string' && data.name.trim() ? data.name : seed.channel.name,
          avatarSrc:
            typeof data.avatarSrc === 'string' ? data.avatarSrc : seed.channel.avatarSrc,
          avatarMediaId:
            typeof data.avatarMediaId === 'string' ? data.avatarMediaId : undefined,
          avatarStoragePath:
            typeof data.avatarStoragePath === 'string' ? data.avatarStoragePath : undefined,
          description:
            typeof data.description === 'string' ? data.description : seed.channel.description,
          subscribers:
            typeof data.subscribers === 'number' && Number.isFinite(data.subscribers)
              ? Math.max(0, Math.floor(data.subscribers))
              : seed.channel.subscribers,
          telegramUrl:
            typeof data.telegramUrl === 'string' && data.telegramUrl.trim()
              ? data.telegramUrl
              : seed.channel.telegramUrl,
          verified: typeof data.verified === 'boolean' ? data.verified : true,
        };
        latestSettings = {
          reactionsEnabled:
            typeof data.reactionsEnabled === 'boolean' ? data.reactionsEnabled : true,
        };
      } else {
        hasChannelDoc = false;
      }
      emitIfReady();
    },
    (error) => {
      channelLoaded = true;
      channelErrored = true;
      emitIfReady();
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.GET, `${CHANNEL_COLLECTION}/${CHANNEL_DOC_ID}`);
      } catch {
        // Error already logged with structured context
      }
    },
  );

  const postsQuery = query(
    collection(db, POSTS_COLLECTION),
    orderBy('timestamp', 'asc'),
    limit(MAX_POSTS_QUERY),
  );
  const unsubPosts = onSnapshot(
    postsQuery,
    (snapshot) => {
      postsLoaded = true;
      createdAtMap.clear();
      latestPosts = snapshot.docs.map((d) => {
        const data = d.data() as Partial<FirestorePostData>;
        if (data.createdAt && typeof (data.createdAt as Timestamp).toMillis === 'function') {
          createdAtMap.set(d.id, data.createdAt as Timestamp);
        }
        return {
          id: d.id,
          text: typeof data.text === 'string' ? data.text : '',
          media: Array.isArray(data.media)
            ? data.media.map((m) => ({
                id: String(m.id),
                type: m.type === 'video' ? 'video' : 'image',
                src: typeof m.src === 'string' ? m.src : '',
                mediaId: typeof m.mediaId === 'string' ? m.mediaId : undefined,
                chunkCount: typeof m.chunkCount === 'number' ? m.chunkCount : undefined,
                storagePath:
                  typeof m.storagePath === 'string' ? m.storagePath : undefined,
                mimeType: typeof m.mimeType === 'string' ? m.mimeType : 'image/jpeg',
                name: typeof m.name === 'string' ? m.name : 'media',
                size: typeof m.size === 'number' ? m.size : undefined,
              }))
            : [],
          timestamp:
            typeof data.timestamp === 'string' ? data.timestamp : new Date().toISOString(),
          views:
            typeof data.views === 'number' && Number.isFinite(data.views)
              ? Math.max(0, Math.floor(data.views))
              : 0,
          reactions: sanitizeReactions(data.reactions),
          pinned: Boolean(data.pinned),
        };
      });
      cachedPostCreatedAt = createdAtMap;
      emitIfReady();
    },
    (error) => {
      postsLoaded = true;
      postsErrored = true;
      emitIfReady();
      if (onError) onError(error);
      try {
        handleFirestoreError(error, OperationType.LIST, POSTS_COLLECTION);
      } catch {
        // Error already logged with structured context
      }
    },
  );

  return () => {
    unsubChannel();
    unsubPosts();
  };
}

let cachedPostCreatedAt: Map<string, Timestamp> = new Map();

/**
 * Uploads photos (auto-compressed) or short videos (<= 5 MB, chunked) directly
 * into the FREE Firestore /media/{mediaId} collection — zero Firebase Storage
 * bucket or credit card required!
 * Also caches locally in IndexedDB for instant previews and low quota usage.
 */
export async function uploadMediaToCloud(
  file: Blob,
  opts: {
    folder: 'posts' | 'avatars';
    fileName: string;
    mimeType: string;
    type: 'image' | 'video';
    uid: string;
    onProgress?: (pct: number) => void;
  },
): Promise<{
  mediaId: string;
  previewUrl: string;
  mimeType: string;
  chunkCount: number;
  size: number;
}> {
  const mediaId = createId(opts.folder === 'avatars' ? 'av' : 'med');
  const safeName = (opts.fileName || 'media').slice(0, 255);

  if (opts.type === 'image') {
    opts.onProgress?.(20);
    const compressed = await compressImageForCloud(file, opts.mimeType, {
      maxDimension: opts.folder === 'avatars' ? 256 : 1080,
      maxChars: opts.folder === 'avatars' ? 55_000 : 220_000,
    });
    opts.onProgress?.(60);

    const payload: FirestoreMediaDoc = {
      type: 'image',
      mimeType: compressed.mimeType,
      name: safeName,
      data: compressed.dataUrl,
      chunkCount: 0,
      createdAt: serverTimestamp(),
      createdBy: opts.uid,
    };

    try {
      await setDoc(doc(db, MEDIA_COLLECTION, mediaId), payload);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `${MEDIA_COLLECTION}/${mediaId}`);
    }

    const blob = await dataUrlToBlobSafe(compressed.dataUrl);
    await saveMediaBlob(mediaId, blob, { mimeType: compressed.mimeType, name: safeName });
    opts.onProgress?.(100);
    return {
      mediaId,
      previewUrl: URL.createObjectURL(blob),
      mimeType: compressed.mimeType,
      chunkCount: 0,
      size: blob.size,
    };
  }

  // Video upload (chunked, <= 5 MB free tier limit)
  if (file.size > FREE_MAX_VIDEO_BYTES) {
    throw new Error(
      `Videos uploaded directly must be 5 MB or smaller on the free plan. For larger videos, trim it shorter or paste a direct video link below.`,
    );
  }

  opts.onProgress?.(10);
  const rawBase64 = await blobToBase64Raw(file);
  const chunks: string[] = [];
  for (let i = 0; i < rawBase64.length; i += VIDEO_CHUNK_CHARS) {
    chunks.push(rawBase64.slice(i, i + VIDEO_CHUNK_CHARS));
  }
  if (chunks.length > 12) {
    throw new Error('This video is too large for free direct upload (max 5 MB).');
  }

  const headerPayload: FirestoreMediaDoc = {
    type: 'video',
    mimeType: opts.mimeType || 'video/mp4',
    name: safeName,
    data: '',
    chunkCount: chunks.length,
    createdAt: serverTimestamp(),
    createdBy: opts.uid,
  };

  try {
    await setDoc(doc(db, MEDIA_COLLECTION, mediaId), headerPayload);
    const CONCURRENCY = 3;
    let completed = 0;
    for (let start = 0; start < chunks.length; start += CONCURRENCY) {
      const batch = chunks.slice(start, start + CONCURRENCY);
      await Promise.all(
        batch.map((data, offset) => {
          const idx = start + offset;
          const chunkId = `chunk_${idx}`;
          return setDoc(doc(db, MEDIA_COLLECTION, mediaId, CHUNKS_SUBCOLLECTION, chunkId), {
            index: idx,
            data,
            createdBy: opts.uid,
          });
        }),
      );
      completed += batch.length;
      opts.onProgress?.(Math.min(95, Math.round((completed / chunks.length) * 85) + 10));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `${MEDIA_COLLECTION}/${mediaId}`);
  }

  await saveMediaBlob(mediaId, file, { mimeType: opts.mimeType || 'video/mp4', name: safeName });
  opts.onProgress?.(100);
  return {
    mediaId,
    previewUrl: URL.createObjectURL(file),
    mimeType: opts.mimeType || 'video/mp4',
    chunkCount: chunks.length,
    size: file.size,
  };
}

const QUOTA_BACKOFF_LS_KEY = 'lfh_quota_backoff_until_v1';
const QUOTA_BACKOFF_MS = 5 * 60 * 1000; // 5 minutes
const inFlightMedia = new Map<string, Promise<Blob | null>>();
let mediaQuotaBlockedUntil = 0;

function readPersistedQuotaBackoff(): number {
  try {
    const raw = localStorage.getItem(QUOTA_BACKOFF_LS_KEY);
    const parsed = raw ? Number(raw) : 0;
    return Number.isFinite(parsed) ? parsed : 0;
  } catch {
    return 0;
  }
}

export function isCloudQuotaBackoffActive(): boolean {
  const until = Math.max(mediaQuotaBlockedUntil, readPersistedQuotaBackoff());
  return Date.now() < until;
}

export function markCloudQuotaBackoff(durationMs = QUOTA_BACKOFF_MS): void {
  const until = Date.now() + durationMs;
  mediaQuotaBlockedUntil = Math.max(mediaQuotaBlockedUntil, until);
  try {
    localStorage.setItem(QUOTA_BACKOFF_LS_KEY, String(until));
  } catch {
    // Ignore localStorage quota issues
  }
}

export function resetMediaQuotaBackoff(): void {
  mediaQuotaBlockedUntil = 0;
  try {
    localStorage.removeItem(QUOTA_BACKOFF_LS_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Fetches a cloud media item from local IndexedDB cache first, then Firestore /media/{mediaId}
 * if missing locally. Deduplicates concurrent in-flight requests and pauses briefly on 429 quota
 * exhaustion so repeat views consume zero unnecessary Firestore reads.
 */
export async function fetchCloudMediaAsBlob(
  mediaId: string,
  expectedChunkCount?: number,
): Promise<Blob | null> {
  const cached = await getMediaBlob(mediaId);
  if (cached) return cached;

  if (isCloudQuotaBackoffActive()) {
    return null;
  }

  const existingPromise = inFlightMedia.get(mediaId);
  if (existingPromise) {
    return existingPromise;
  }

  const task = (async (): Promise<Blob | null> => {
    try {
      const snap = await getDoc(doc(db, MEDIA_COLLECTION, mediaId));
      if (!snap.exists()) return null;
      const data = snap.data() as Partial<FirestoreMediaDoc>;

      if (data.data && data.data.startsWith('data:')) {
        const blob = await dataUrlToBlobSafe(data.data);
        await saveMediaBlob(mediaId, blob, {
          mimeType: data.mimeType || blob.type || 'image/jpeg',
          name: data.name || mediaId,
        });
        return blob;
      }

      const totalChunks = Math.max(0, Math.floor(data.chunkCount ?? expectedChunkCount ?? 0));
      if (totalChunks > 0) {
        const chunkSnaps = await Promise.all(
          Array.from({ length: totalChunks }, (_, i) =>
            getDoc(doc(db, MEDIA_COLLECTION, mediaId, CHUNKS_SUBCOLLECTION, `chunk_${i}`)),
          ),
        );
        const parts: string[] = [];
        for (const chunkSnap of chunkSnaps) {
          if (!chunkSnap.exists()) return null;
          const cData = chunkSnap.data() as { data?: string };
          if (typeof cData.data !== 'string') return null;
          parts.push(cData.data);
        }
        const combinedBlob = base64ChunksToBlob(parts, data.mimeType || 'video/mp4');
        await saveMediaBlob(mediaId, combinedBlob, {
          mimeType: data.mimeType || 'video/mp4',
          name: data.name || mediaId,
        });
        return combinedBlob;
      }

      return null;
    } catch (error) {
      if (isQuotaExceededError(error)) {
        markCloudQuotaBackoff();
        console.warn('Cloud media paused due to daily free traffic limit:', mediaId);
      } else {
        console.error('Failed to fetch cloud media:', mediaId, error);
      }
      return null;
    } finally {
      inFlightMedia.delete(mediaId);
    }
  })();

  inFlightMedia.set(mediaId, task);
  return task;
}

export async function deleteCloudMedia(mediaId?: string, chunkCount = 0): Promise<void> {
  if (!mediaId) return;
  try {
    for (let i = 0; i < Math.min(12, Math.max(0, chunkCount)); i++) {
      await deleteDoc(doc(db, MEDIA_COLLECTION, mediaId, CHUNKS_SUBCOLLECTION, `chunk_${i}`));
    }
    await deleteDoc(doc(db, MEDIA_COLLECTION, mediaId));
  } catch {
    // Best-effort cleanup; ignore missing docs
  }
}

export async function saveChannelCloud(
  channel: ChannelInfo,
  settings: ChannelSettings,
  uid: string,
  hasExistingDoc: boolean,
): Promise<void> {
  const path = `${CHANNEL_COLLECTION}/${CHANNEL_DOC_ID}`;
  const payload = buildChannelPayload(channel, settings, uid, true);
  try {
    if (hasExistingDoc) {
      await updateDoc(doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID), { ...payload });
    } else {
      await setDoc(doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID), payload);
    }
  } catch (error) {
    const raw = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
    const isNotFound = raw.includes('not-found') || raw.includes('no document to update');
    if (hasExistingDoc && isNotFound && !isQuotaExceededError(error)) {
      try {
        await setDoc(doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID), payload);
        return;
      } catch (innerError) {
        handleFirestoreError(innerError, OperationType.CREATE, path);
      }
    }
    handleFirestoreError(
      error,
      hasExistingDoc ? OperationType.UPDATE : OperationType.CREATE,
      path,
    );
  }
}

export async function savePostCloud(
  post: Post,
  isNew: boolean,
  uid: string,
  allCurrentPosts: Post[],
): Promise<void> {
  const cleanId = post.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
  const path = `${POSTS_COLLECTION}/${cleanId}`;

  try {
    const batch = writeBatch(db);
    const postRef = doc(db, POSTS_COLLECTION, cleanId);

    if (isNew) {
      batch.set(postRef, buildPostPayload({ ...post, id: cleanId }, uid, serverTimestamp()));
    } else {
      // Omit createdAt on updates so Firestore preserves the immutable server timestamp
      // and incoming().createdAt == existing().createdAt always passes security rules.
      batch.update(postRef, {
        text: (post.text ?? '').slice(0, 10_000),
        media: sanitizeMediaForFirestore(post.media),
        timestamp: (post.timestamp || new Date().toISOString()).slice(0, 64),
        views: Math.min(1_000_000_000, Math.max(0, Math.floor(Number(post.views || 0)))),
        reactions: sanitizeReactions(post.reactions),
        pinned: Boolean(post.pinned),
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
    }

    if (post.pinned) {
      for (const other of allCurrentPosts) {
        if (other.id !== cleanId && other.pinned) {
          batch.update(doc(db, POSTS_COLLECTION, other.id), {
            pinned: false,
            updatedAt: serverTimestamp(),
            updatedBy: uid,
          });
        }
      }
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      isNew ? OperationType.CREATE : OperationType.UPDATE,
      path,
    );
  }
}

export async function togglePinPostCloud(
  postId: string,
  willPin: boolean,
  allPosts: Post[],
  uid: string,
): Promise<void> {
  const path = `${POSTS_COLLECTION}/${postId}`;
  try {
    const batch = writeBatch(db);
    for (const p of allPosts) {
      if (p.id === postId) {
        batch.update(doc(db, POSTS_COLLECTION, p.id), {
          pinned: willPin,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } else if (willPin && p.pinned) {
        batch.update(doc(db, POSTS_COLLECTION, p.id), {
          pinned: false,
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      }
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deletePostCloud(post: Post): Promise<void> {
  const path = `${POSTS_COLLECTION}/${post.id}`;
  try {
    await deleteDoc(doc(db, POSTS_COLLECTION, post.id));
    for (const m of post.media) {
      if (m.mediaId) {
        void deleteCloudMedia(m.mediaId, m.chunkCount ?? 0);
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

/**
 * Atomic transaction allowing public visitors to add, remove, or change
 * exactly 1 reaction on a post without race conditions or negative counts.
 */
export async function applyVisitorReactionCloud(
  postId: string,
  previousEmoji: ReactionEmoji | null,
  nextEmoji: ReactionEmoji,
  isRemoving: boolean,
): Promise<void> {
  const path = `${POSTS_COLLECTION}/${postId}`;
  const postRef = doc(db, POSTS_COLLECTION, postId);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(postRef);
      if (!snap.exists()) return;
      const currentData = snap.data() as Partial<FirestorePostData>;
      const baseReactions: ReactionCounts = { ...sanitizeReactions(currentData.reactions) };
      const nextReactions: ReactionCounts = { ...baseReactions };
      let changed = false;

      if (previousEmoji) {
        const currentPrev = nextReactions[previousEmoji] ?? 0;
        if (currentPrev > 0) {
          const prevCount = currentPrev - 1;
          if (prevCount > 0) {
            nextReactions[previousEmoji] = prevCount;
          } else {
            delete nextReactions[previousEmoji];
          }
          changed = true;
        }
      }

      if (!isRemoving) {
        nextReactions[nextEmoji] = (nextReactions[nextEmoji] ?? 0) + 1;
        changed = true;
      }

      // Skip no-op writes (e.g., stale local selection after admin cleared counts)
      if (!changed) return;

      // Ensure at least one emoji count actually differs from current server state
      const differs =
        (previousEmoji ? (nextReactions[previousEmoji] ?? 0) !== (baseReactions[previousEmoji] ?? 0) : false) ||
        (nextReactions[nextEmoji] ?? 0) !== (baseReactions[nextEmoji] ?? 0);
      if (!differs) return;

      tx.update(postRef, { reactions: nextReactions });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Uploads a full ChannelState (channel info + posts + any local blobKey media)
 * directly to free Firestore collections.
 */
export async function syncFullStateToCloud(
  state: ChannelState,
  uid: string,
  replaceExistingPosts: Post[] | null,
  onProgress?: (label: string) => void,
): Promise<ChannelState> {
  const nextChannel: ChannelInfo = { ...state.channel };
  if (nextChannel.avatarBlobKey && !nextChannel.avatarSrc.startsWith('https://')) {
    const blob = await getMediaBlob(nextChannel.avatarBlobKey);
    if (blob) {
      onProgress?.('Uploading profile photo…');
      const uploaded = await uploadMediaToCloud(blob, {
        folder: 'avatars',
        fileName: 'avatar.jpg',
        mimeType: blob.type || 'image/jpeg',
        type: 'image',
        uid,
      });
      nextChannel.avatarSrc = '';
      nextChannel.avatarMediaId = uploaded.mediaId;
      nextChannel.avatarBlobKey = undefined;
    }
  } else if (nextChannel.avatarSrc.startsWith('data:image/')) {
    onProgress?.('Uploading profile photo…');
    const blob = await dataUrlToBlobSafe(nextChannel.avatarSrc);
    const uploaded = await uploadMediaToCloud(blob, {
      folder: 'avatars',
      fileName: 'avatar.jpg',
      mimeType: blob.type || 'image/jpeg',
      type: 'image',
      uid,
    });
    nextChannel.avatarSrc = '';
    nextChannel.avatarMediaId = uploaded.mediaId;
    nextChannel.avatarBlobKey = undefined;
  }

  const nextPosts: Post[] = [];
  for (let i = 0; i < state.posts.length; i++) {
    const post = state.posts[i];
    const uploadedMedia: MediaItem[] = [];
    for (const item of post.media) {
      if (item.mediaId) {
        uploadedMedia.push({ ...item, blobKey: undefined });
      } else if (
        item.src &&
        (item.src.startsWith('https://') || item.src.startsWith('http://') || item.src.startsWith('/'))
      ) {
        uploadedMedia.push({ ...item, blobKey: undefined });
      } else if (item.blobKey) {
        const blob = await getMediaBlob(item.blobKey);
        if (blob) {
          onProgress?.(`Uploading ${item.name}…`);
          const uploaded = await uploadMediaToCloud(blob, {
            folder: 'posts',
            fileName: item.name || 'media',
            mimeType: item.mimeType || blob.type || (item.type === 'video' ? 'video/mp4' : 'image/jpeg'),
            type: item.type,
            uid,
          });
          uploadedMedia.push({
            ...item,
            src: '',
            mediaId: uploaded.mediaId,
            chunkCount: uploaded.chunkCount,
            mimeType: uploaded.mimeType,
            size: uploaded.size,
            blobKey: undefined,
          });
        }
      }
    }
    nextPosts.push({ ...post, media: uploadedMedia });
  }

  onProgress?.('Saving channel and posts to cloud…');
  try {
    // Check which post IDs already exist in a single bounded query so we NEVER
    // overwrite an existing post's immutable createdAt (which triggers Permission denied).
    const existingPostIds = new Set<string>();
    const existingSnap = await getDocs(
      query(collection(db, POSTS_COLLECTION), limit(MAX_POSTS_QUERY)),
    );
    for (const d of existingSnap.docs) {
      existingPostIds.add(d.id);
    }

    const batch = writeBatch(db);
    batch.set(
      doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID),
      buildChannelPayload(nextChannel, state.settings, uid, true),
    );

    const newIds = new Set(
      nextPosts.map((p) => p.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128)),
    );
    if (replaceExistingPosts) {
      for (const old of replaceExistingPosts) {
        if (!newIds.has(old.id)) {
          batch.delete(doc(db, POSTS_COLLECTION, old.id));
        }
      }
    }

    for (const post of nextPosts) {
      const cleanId = post.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
      const postRef = doc(db, POSTS_COLLECTION, cleanId);
      if (existingPostIds.has(cleanId)) {
        batch.update(postRef, {
          text: (post.text ?? '').slice(0, 10_000),
          media: sanitizeMediaForFirestore(post.media),
          timestamp: (post.timestamp || new Date().toISOString()).slice(0, 64),
          views: Math.min(1_000_000_000, Math.max(0, Math.floor(Number(post.views || 0)))),
          reactions: sanitizeReactions(post.reactions),
          pinned: Boolean(post.pinned),
          updatedAt: serverTimestamp(),
          updatedBy: uid,
        });
      } else {
        batch.set(
          postRef,
          buildPostPayload({ ...post, id: cleanId }, uid, serverTimestamp()),
        );
      }
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `${CHANNEL_COLLECTION}/${CHANNEL_DOC_ID}`);
  }

  return {
    channel: nextChannel,
    settings: state.settings,
    posts: nextPosts,
  };
}
