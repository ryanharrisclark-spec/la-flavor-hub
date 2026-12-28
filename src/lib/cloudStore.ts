import {
  collection,
  deleteDoc,
  doc,
  limit,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
  type FieldValue,
  type Timestamp,
} from 'firebase/firestore';
import {
  deleteObject,
  getDownloadURL,
  ref,
  uploadBytesResumable,
} from 'firebase/storage';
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
  storage,
} from './firebase';
import { getMediaBlob, saveChannelState } from './db';
import { createSeedState } from './seedData';

const CHANNEL_COLLECTION = 'channel';
const CHANNEL_DOC_ID = 'main';
const POSTS_COLLECTION = 'posts';
const MAX_POSTS_QUERY = 200;

interface FirestoreChannelData {
  name: string;
  avatarSrc: string;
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

export interface CloudSyncSnapshot {
  state: ChannelState;
  hasChannelDoc: boolean;
  hasPosts: boolean;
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
      if (item.storagePath) {
        clean.storagePath = String(item.storagePath).slice(0, 512);
      }
      if (typeof item.size === 'number' && Number.isFinite(item.size) && item.size >= 0) {
        clean.size = Math.floor(item.size);
      }
      return clean;
    })
    .filter((item) => item.src.length > 0);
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

  const emitIfReady = () => {
    if (!channelLoaded || !postsLoaded) return;
    const state: ChannelState = {
      channel: latestChannel,
      settings: latestSettings,
      posts: hasChannelDoc || latestPosts.length > 0 ? latestPosts : seed.posts,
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
      // Cache createdAt metadata on global helper lookup so updates preserve immutability
      cachedPostCreatedAt = createdAtMap;
      emitIfReady();
    },
    (error) => {
      postsLoaded = true;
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

export async function uploadMediaToCloud(
  file: Blob,
  opts: {
    folder: 'posts' | 'avatars';
    fileName: string;
    mimeType: string;
    onProgress?: (pct: number) => void;
  },
): Promise<{ url: string; storagePath: string }> {
  const safeBase = opts.fileName
    .toLowerCase()
    .replace(/[^a-z0-9.\-_]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 80);
  const storagePath = `channel/${opts.folder}/${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${safeBase}`;
  const storageRef = ref(storage, storagePath);

  return new Promise((resolve, reject) => {
    const task = uploadBytesResumable(storageRef, file, {
      contentType: opts.mimeType,
      cacheControl: 'public,max-age=31536000',
    });

    task.on(
      'state_changed',
      (snap) => {
        if (opts.onProgress && snap.totalBytes > 0) {
          opts.onProgress(Math.round((snap.bytesTransferred / snap.totalBytes) * 100));
        }
      },
      (err) => {
        reject(err);
      },
      async () => {
        try {
          const url = await getDownloadURL(task.snapshot.ref);
          resolve({ url, storagePath });
        } catch (err) {
          reject(err);
        }
      },
    );
  });
}

export async function deleteMediaFromCloud(storagePath?: string): Promise<void> {
  if (!storagePath) return;
  try {
    await deleteObject(ref(storage, storagePath));
  } catch {
    // Best-effort cleanup; ignore missing files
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
    // Fallback to setDoc if update raced before create
    try {
      await setDoc(doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID), payload);
    } catch (innerError) {
      handleFirestoreError(
        innerError || error,
        hasExistingDoc ? OperationType.UPDATE : OperationType.CREATE,
        path,
      );
    }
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

    if (isNew || !cachedPostCreatedAt.has(cleanId)) {
      batch.set(postRef, buildPostPayload({ ...post, id: cleanId }, uid, serverTimestamp()));
    } else {
      batch.update(postRef, {
        ...buildPostPayload({ ...post, id: cleanId }, uid, cachedPostCreatedAt.get(cleanId)!),
      });
    }

    // If pinning this post, unpin any previously pinned post atomically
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
      if (m.storagePath) {
        void deleteMediaFromCloud(m.storagePath);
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
      const nextReactions: ReactionCounts = { ...sanitizeReactions(currentData.reactions) };

      if (previousEmoji) {
        const prevCount = Math.max(0, (nextReactions[previousEmoji] ?? 0) - 1);
        if (prevCount > 0) {
          nextReactions[previousEmoji] = prevCount;
        } else {
          delete nextReactions[previousEmoji];
        }
      }

      if (!isRemoving) {
        nextReactions[nextEmoji] = (nextReactions[nextEmoji] ?? 0) + 1;
      }

      tx.update(postRef, { reactions: nextReactions });
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Uploads a full ChannelState (channel info + posts + any local blobKey media)
 * to Firebase Storage + Firestore. Used for initial 1-click cloud sync, backup
 * import, and resetting defaults.
 */
export async function syncFullStateToCloud(
  state: ChannelState,
  uid: string,
  replaceExistingPosts: Post[] | null,
  onProgress?: (label: string) => void,
): Promise<ChannelState> {
  // 1. Upload local avatar blob if needed
  const nextChannel: ChannelInfo = { ...state.channel };
  if (nextChannel.avatarBlobKey && !nextChannel.avatarSrc.startsWith('https://')) {
    const blob = await getMediaBlob(nextChannel.avatarBlobKey);
    if (blob) {
      onProgress?.('Uploading profile photo…');
      const uploaded = await uploadMediaToCloud(blob, {
        folder: 'avatars',
        fileName: 'avatar.jpg',
        mimeType: blob.type || 'image/jpeg',
      });
      nextChannel.avatarSrc = uploaded.url;
      nextChannel.avatarStoragePath = uploaded.storagePath;
      nextChannel.avatarBlobKey = undefined;
    }
  } else if (nextChannel.avatarSrc.startsWith('data:image/')) {
    onProgress?.('Uploading profile photo…');
    const res = await fetch(nextChannel.avatarSrc);
    const blob = await res.blob();
    const uploaded = await uploadMediaToCloud(blob, {
      folder: 'avatars',
      fileName: 'avatar.jpg',
      mimeType: blob.type || 'image/jpeg',
    });
    nextChannel.avatarSrc = uploaded.url;
    nextChannel.avatarStoragePath = uploaded.storagePath;
    nextChannel.avatarBlobKey = undefined;
  }

  // 2. Upload any local media blobs inside posts
  const nextPosts: Post[] = [];
  for (let i = 0; i < state.posts.length; i++) {
    const post = state.posts[i];
    const uploadedMedia: MediaItem[] = [];
    for (const item of post.media) {
      if (item.src && (item.src.startsWith('https://') || item.src.startsWith('http://') || item.src.startsWith('/'))) {
        uploadedMedia.push({ ...item, blobKey: undefined });
      } else if (item.blobKey) {
        const blob = await getMediaBlob(item.blobKey);
        if (blob) {
          onProgress?.(`Uploading ${item.name}…`);
          const uploaded = await uploadMediaToCloud(blob, {
            folder: 'posts',
            fileName: item.name || 'media',
            mimeType: item.mimeType || blob.type || 'application/octet-stream',
          });
          uploadedMedia.push({
            ...item,
            src: uploaded.url,
            storagePath: uploaded.storagePath,
            blobKey: undefined,
          });
        }
      }
    }
    nextPosts.push({ ...post, media: uploadedMedia });
  }

  // 3. Commit channel + posts in Firestore batch
  onProgress?.('Saving channel and posts to cloud…');
  try {
    const batch = writeBatch(db);
    batch.set(
      doc(db, CHANNEL_COLLECTION, CHANNEL_DOC_ID),
      buildChannelPayload(nextChannel, state.settings, uid, true),
    );

    const newIds = new Set(nextPosts.map((p) => p.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128)));
    if (replaceExistingPosts) {
      for (const old of replaceExistingPosts) {
        if (!newIds.has(old.id)) {
          batch.delete(doc(db, POSTS_COLLECTION, old.id));
        }
      }
    }

    for (const post of nextPosts) {
      const cleanId = post.id.replace(/[^a-zA-Z0-9_\-]/g, '_').slice(0, 128);
      batch.set(
        doc(db, POSTS_COLLECTION, cleanId),
        buildPostPayload({ ...post, id: cleanId }, uid, serverTimestamp()),
      );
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
