export const ALLOWED_REACTIONS = [
  '👍',
  '❤️',
  '🔥',
  '🥰',
  '👏',
  '😁',
  '🎉',
  '🤩',
  '😮',
  '🙏',
  '💯',
] as const;

export type ReactionEmoji = (typeof ALLOWED_REACTIONS)[number];

export type ReactionCounts = Partial<Record<ReactionEmoji, number>>;

export interface MediaItem {
  id: string;
  type: 'image' | 'video';
  src: string; // URL path (e.g. /src/assets/...) or empty when resolved from IndexedDB blobKey
  blobKey?: string; // Key in IndexedDB media store for uploaded files up to 20MB
  mimeType: string;
  name: string;
  size?: number;
}

export interface Post {
  id: string;
  text: string;
  media: MediaItem[];
  timestamp: string; // ISO 8601 string
  views: number;
  reactions: ReactionCounts;
  pinned: boolean;
}

export interface ChannelInfo {
  name: string;
  avatarSrc: string;
  avatarBlobKey?: string;
  description: string;
  subscribers: number;
  telegramUrl: string;
  verified: boolean;
}

export interface ChannelSettings {
  reactionsEnabled: boolean;
}

export interface ChannelState {
  channel: ChannelInfo;
  settings: ChannelSettings;
  posts: Post[];
}

export interface VisitorReactionsMap {
  [postId: string]: ReactionEmoji[];
}

export interface BackupPayload {
  version: 1;
  exportedAt: string;
  channel: ChannelInfo;
  settings: ChannelSettings;
  posts: Post[];
  mediaBlobs: Record<string, { dataUrl: string; mimeType: string; name: string }>;
  avatarDataUrl?: string | null;
}

export const MAX_MEDIA_FILE_BYTES = 20 * 1024 * 1024; // 20 MB per file
