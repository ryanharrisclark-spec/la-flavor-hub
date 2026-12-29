import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  Cloud,
  CloudOff,
  Download,
  Eye,
  Film,
  ImagePlus,
  Lock,
  LogOut,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Save,
  Settings,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  ALLOWED_REACTIONS,
  MAX_MEDIA_FILE_BYTES,
  type ChannelInfo,
  type ChannelSettings,
  type ChannelState,
  type MediaItem,
  type Post,
  type ReactionCounts,
} from '../types/channel';
import {
  createAvatarDataUrl,
  createId,
  detectMediaFileInfo,
  formatBytes,
  formatCount,
  formatFullDateTime12h,
  fromDatetimeLocalValue,
  sanitizeMediaSrc,
  toDatetimeLocalValue,
} from '../lib/formatters';
import {
  clearAllMediaBlobs,
  exportFullBackup,
  importFullBackup,
} from '../lib/db';
import {
  FREE_MAX_VIDEO_BYTES,
  deleteCloudMedia,
  deletePostCloud,
  saveChannelCloud,
  savePostCloud,
  syncFullStateToCloud,
  togglePinPostCloud,
  uploadMediaToCloud,
} from '../lib/cloudStore';
import {
  ADMIN_EMAIL,
  formatFriendlyFirebaseError,
  signInAdminWithGoogle,
  signOutAdmin,
} from '../lib/firebase';
import { createSeedState, DEFAULT_AVATAR_URL } from '../lib/seedData';
import { VerifiedBadge } from './VerifiedBadge';

const ADMIN_PASSCODE = '676913071';
const ADMIN_SESSION_KEY = 'lfh_admin_unlocked';

type AdminTab = 'posts' | 'channel' | 'settings';

interface AdminDashboardProps {
  state: ChannelState;
  resolvedUrls: Record<string, string>;
  hasCloudChannelDoc: boolean;
  cloudSynced: boolean;
  cloudError?: string | null;
  authUser: User | null;
  isAdminUser: boolean;
  onStateChange: (next: ChannelState) => Promise<void>;
  onRefreshBlobUrls: (state: ChannelState) => Promise<void>;
  onClose: () => void;
}

interface DraftPost {
  id: string;
  isNew: boolean;
  text: string;
  media: MediaItem[];
  timestampLocal: string;
  views: number;
  reactions: ReactionCounts;
  pinned: boolean;
}

function emptyDraft(): DraftPost {
  return {
    id: createId('post'),
    isNew: true,
    text: '',
    media: [],
    timestampLocal: toDatetimeLocalValue(new Date().toISOString()),
    views: 1,
    reactions: {},
    pinned: false,
  };
}

function postToDraft(post: Post): DraftPost {
  return {
    id: post.id,
    isNew: false,
    text: post.text,
    media: [...post.media],
    timestampLocal: toDatetimeLocalValue(post.timestamp),
    views: post.views,
    reactions: { ...post.reactions },
    pinned: post.pinned,
  };
}

export function AdminDashboard({
  state,
  resolvedUrls,
  hasCloudChannelDoc,
  cloudSynced,
  cloudError = null,
  authUser,
  isAdminUser,
  onStateChange,
  onRefreshBlobUrls,
  onClose,
}: AdminDashboardProps) {
  const [unlocked, setUnlocked] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(ADMIN_SESSION_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [passwordInput, setPasswordInput] = useState('');
  const [authError, setAuthError] = useState('');
  const [tab, setTab] = useState<AdminTab>('posts');

  // Toast/status banner inside admin
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  // Post editor state
  const [draft, setDraft] = useState<DraftPost | null>(null);
  const [previewUrls, setPreviewUrls] = useState<Record<string, string>>({});
  const [isDragging, setIsDragging] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  // Channel info form state
  const [channelForm, setChannelForm] = useState<ChannelInfo>(state.channel);
  const [channelDirty, setChannelDirty] = useState(false);
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, boolean>>({});
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [uploadProgressText, setUploadProgressText] = useState<string>('');
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [syncingAuth, setSyncingAuth] = useState(false);
  const [mediaUrlInput, setMediaUrlInput] = useState('');

  // Settings / Backup state
  const [settingsForm, setSettingsForm] = useState<ChannelSettings>(state.settings);

  useEffect(() => {
    if (!channelDirty) {
      setChannelForm(state.channel);
    }
    setSettingsForm(state.settings);
  }, [state.channel, state.settings, channelDirty]);

  const avatarPreview = sanitizeMediaSrc(
    channelForm.avatarMediaId && previewUrls[channelForm.avatarMediaId]
      ? previewUrls[channelForm.avatarMediaId]
      : channelForm.avatarMediaId && resolvedUrls[channelForm.avatarMediaId]
      ? resolvedUrls[channelForm.avatarMediaId]
      : channelForm.avatarBlobKey && previewUrls[channelForm.avatarBlobKey]
      ? previewUrls[channelForm.avatarBlobKey]
      : channelForm.avatarBlobKey && resolvedUrls[channelForm.avatarBlobKey]
      ? resolvedUrls[channelForm.avatarBlobKey]
      : channelForm.avatarSrc,
  );

  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(t);
  }, [notice]);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (draft) {
          setDraft(null);
          setMediaUrlInput('');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [draft, onClose]);

  const handleUnlock = (e: React.FormEvent) => {
    e.preventDefault();
    if (passwordInput === ADMIN_PASSCODE) {
      setUnlocked(true);
      setAuthError('');
      setPasswordInput('');
      try {
        sessionStorage.setItem(ADMIN_SESSION_KEY, '1');
      } catch {
        // Ignore sessionStorage restrictions
      }
    } else {
      setAuthError('Incorrect password. Please try again.');
    }
  };

  const handleSignOut = () => {
    try {
      sessionStorage.removeItem(ADMIN_SESSION_KEY);
    } catch {
      // Ignore
    }
    setUnlocked(false);
    setPasswordInput('');
    onClose();
  };

  const handleGoogleSignIn = async () => {
    setSyncingAuth(true);
    try {
      await signInAdminWithGoogle();
      setNotice({ kind: 'ok', text: 'Connected to online cloud database.' });
    } catch (err) {
      setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
    } finally {
      setSyncingAuth(false);
    }
  };

  const handleGoogleSignOut = async () => {
    setSyncingAuth(true);
    try {
      await signOutAdmin();
      setNotice({ kind: 'ok', text: 'Signed out of Google sync account.' });
    } catch (err) {
      setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
    } finally {
      setSyncingAuth(false);
    }
  };

  const requireCloudAdmin = (): string | null => {
    if (!authUser || !isAdminUser) {
      setNotice({
        kind: 'error',
        text: `Please click "Sign in with Google" (${ADMIN_EMAIL}) above to save changes online.`,
      });
      return null;
    }
    return authUser.uid;
  };

  const handleSyncExistingToCloud = async () => {
    const uid = requireCloudAdmin();
    if (!uid) return;
    setBusy(true);
    try {
      const synced = await syncFullStateToCloud(state, uid, null, (label) => {
        setUploadProgressText(label);
      });
      await onStateChange(synced);
      setChannelDirty(false);
      setNotice({ kind: 'ok', text: 'All posts and channel info are now synced live online.' });
    } catch (err) {
      setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
    } finally {
      setUploadProgressText('');
      setBusy(false);
    }
  };

  const getMediaSrc = (item: MediaItem) => {
    if (item.mediaId && previewUrls[item.mediaId]) return previewUrls[item.mediaId];
    if (item.mediaId && resolvedUrls[item.mediaId]) return resolvedUrls[item.mediaId];
    if (item.blobKey && previewUrls[item.blobKey]) return previewUrls[item.blobKey];
    if (item.blobKey && resolvedUrls[item.blobKey]) return resolvedUrls[item.blobKey];
    return sanitizeMediaSrc(item.src);
  };

  const handleAddMediaUrl = () => {
    if (!draft) return;
    const raw = mediaUrlInput.trim();
    if (!raw) return;
    let parsed: URL;
    try {
      parsed = new URL(raw);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Link must start with https:// or http://');
      }
    } catch {
      setNotice({ kind: 'error', text: 'Please paste a valid https:// image or video link.' });
      return;
    }

    const lower = parsed.pathname.toLowerCase();
    const isVideo = /\.(mp4|webm|mov|m4v|ogv|ogg|mkv)$/i.test(lower);
    const name = parsed.pathname.split('/').pop() || (isVideo ? 'video.mp4' : 'image.jpg');

    setDraft((prev) =>
      prev
        ? {
            ...prev,
            media: [
              ...prev.media,
              {
                id: createId('media'),
                type: isVideo ? 'video' : 'image',
                src: parsed.toString(),
                mimeType: isVideo ? 'video/mp4' : 'image/jpeg',
                name,
              },
            ],
          }
        : prev,
    );
    setMediaUrlInput('');
    setNotice({ kind: 'ok', text: `Attached ${isVideo ? 'video' : 'image'} link.` });
  };

  const handleFilesSelected = async (files: FileList | File[]) => {
    if (!draft) return;
    const uid = requireCloudAdmin();
    if (!uid) return;

    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    const added: MediaItem[] = [];
    const newPreviews: Record<string, string> = {};
    const errors: string[] = [];

    setBusy(true);
    setUploadingMedia(true);
    try {
      for (let i = 0; i < fileArray.length; i++) {
        const file = fileArray[i];
        const detected = detectMediaFileInfo(file);
        if (!detected) {
          errors.push(`"${file.name}" is not a supported image or video.`);
          continue;
        }
        if (detected.type === 'video' && file.size > FREE_MAX_VIDEO_BYTES) {
          errors.push(
            `"${file.name}" is ${formatBytes(file.size)} (free direct video upload max is 5 MB). Trim it shorter or paste a link below.`,
          );
          continue;
        }
        if (file.size > MAX_MEDIA_FILE_BYTES) {
          errors.push(
            `"${file.name}" exceeds the 20 MB per-file limit (${formatBytes(file.size)}).`,
          );
          continue;
        }

        setUploadProgressText(`Uploading ${i + 1}/${fileArray.length}: ${file.name} (0%)`);
        const uploaded = await uploadMediaToCloud(file, {
          folder: 'posts',
          fileName: file.name,
          mimeType: detected.mimeType,
          type: detected.type,
          uid,
          onProgress: (pct) => {
            setUploadProgressText(`Uploading ${i + 1}/${fileArray.length}: ${file.name} (${pct}%)`);
          },
        });

        newPreviews[uploaded.mediaId] = uploaded.previewUrl;
        added.push({
          id: createId('media'),
          type: detected.type,
          src: '',
          mediaId: uploaded.mediaId,
          chunkCount: uploaded.chunkCount,
          mimeType: uploaded.mimeType,
          name: file.name,
          size: uploaded.size,
        });
      }

      if (Object.keys(newPreviews).length > 0) {
        setPreviewUrls((prev) => ({ ...prev, ...newPreviews }));
      }
      if (added.length > 0) {
        setDraft((prev) => (prev ? { ...prev, media: [...prev.media, ...added] } : prev));
        setNotice({
          kind: errors.length > 0 ? 'error' : 'ok',
          text:
            errors.length > 0
              ? `Uploaded ${added.length} file${added.length === 1 ? '' : 's'} online. Skipped: ${errors[0]}`
              : `Uploaded ${added.length} file${added.length === 1 ? '' : 's'} online (free cloud sync).`,
        });
      } else if (errors.length > 0) {
        setNotice({ kind: 'error', text: errors.join(' ') });
      }
    } catch (err) {
      setNotice({
        kind: 'error',
        text: formatFriendlyFirebaseError(err),
      });
    } finally {
      setUploadProgressText('');
      setUploadingMedia(false);
      setBusy(false);
    }
  };

  const moveMedia = (idx: number, direction: -1 | 1) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const target = idx + direction;
      if (target < 0 || target >= prev.media.length) return prev;
      const next = [...prev.media];
      const [moved] = next.splice(idx, 1);
      next.splice(target, 0, moved);
      return { ...prev, media: next };
    });
  };

  const removeMedia = (idx: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      return { ...prev, media: prev.media.filter((_, i) => i !== idx) };
    });
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    const uid = requireCloudAdmin();
    if (!uid) return;

    if (!draft.text.trim() && draft.media.length === 0) {
      setNotice({ kind: 'error', text: 'Add a caption or at least one photo/video.' });
      return;
    }

    const cleanReactions: ReactionCounts = {};
    for (const emoji of ALLOWED_REACTIONS) {
      const val = Math.max(0, Math.floor(Number(draft.reactions[emoji] ?? 0)));
      if (val > 0) cleanReactions[emoji] = val;
    }

    const savedPost: Post = {
      id: draft.id,
      text: draft.text.trim(),
      media: draft.media,
      timestamp: fromDatetimeLocalValue(draft.timestampLocal),
      views: Math.max(0, Math.floor(Number(draft.views || 0))),
      reactions: cleanReactions,
      pinned: draft.pinned,
    };

    setBusy(true);
    try {
      // Ensure channel/main exists in Firestore first only when confirmed synced and missing
      if (cloudSynced && !hasCloudChannelDoc) {
        await saveChannelCloud(state.channel, state.settings, uid, false);
      }

      await savePostCloud(savedPost, draft.isNew, uid, state.posts);

      let nextPosts: Post[];
      if (draft.isNew) {
        nextPosts = [...state.posts, savedPost];
      } else {
        nextPosts = state.posts.map((p) => (p.id === savedPost.id ? savedPost : p));
      }
      if (savedPost.pinned) {
        nextPosts = nextPosts.map((p) =>
          p.id === savedPost.id ? { ...p, pinned: true } : { ...p, pinned: false },
        );
      }

      const nextState: ChannelState = { ...state, posts: nextPosts };
      await onStateChange(nextState);
      await onRefreshBlobUrls(nextState);
      setNotice({
        kind: 'ok',
        text: draft.isNew ? 'Post published live across all devices.' : 'Post updated live across all devices.',
      });
      setDraft(null);
      setMediaUrlInput('');
    } catch (err) {
      setNotice({
        kind: 'error',
        text: formatFriendlyFirebaseError(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleTogglePin = async (postId: string) => {
    const uid = requireCloudAdmin();
    if (!uid) return;
    const target = state.posts.find((p) => p.id === postId);
    if (!target) return;
    const willPin = !target.pinned;
    setBusy(true);
    try {
      if (cloudSynced && !hasCloudChannelDoc) {
        await saveChannelCloud(state.channel, state.settings, uid, false);
      }
      await togglePinPostCloud(postId, willPin, state.posts, uid);
      const nextPosts = state.posts.map((p) => {
        if (p.id === postId) return { ...p, pinned: willPin };
        if (willPin) return { ...p, pinned: false };
        return p;
      });
      await onStateChange({ ...state, posts: nextPosts });
      setNotice({ kind: 'ok', text: willPin ? 'Post pinned live.' : 'Post unpinned live.' });
    } catch (err) {
      setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePost = async (postId: string) => {
    const uid = requireCloudAdmin();
    if (!uid) return;
    const target = state.posts.find((p) => p.id === postId);
    if (!target) return;
    setBusy(true);
    try {
      await deletePostCloud(target);
      const nextPosts = state.posts.filter((p) => p.id !== postId);
      await onStateChange({ ...state, posts: nextPosts });
      setConfirmDeleteId(null);
      setNotice({ kind: 'ok', text: 'Post deleted from all devices.' });
    } catch (err) {
      setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleAvatarUpload = async (file: File | undefined) => {
    if (!file) return;
    const uid = requireCloudAdmin();
    if (!uid) return;

    const detected = detectMediaFileInfo(file);
    if (!detected || detected.type !== 'image') {
      setNotice({ kind: 'error', text: 'Profile photo must be an image file.' });
      return;
    }
    if (file.size > MAX_MEDIA_FILE_BYTES) {
      setNotice({ kind: 'error', text: 'Profile photo must be 20 MB or smaller.' });
      return;
    }

    setBusy(true);
    setUploadingAvatar(true);
    try {
      // Compress non-GIF images to crisp 512px max before uploading online for fast loading on every device
      let uploadBlob: Blob = file;
      let uploadMime = detected.mimeType;
      const compactDataUrl = await createAvatarDataUrl(file, detected.mimeType);
      if (compactDataUrl) {
        const res = await fetch(compactDataUrl);
        uploadBlob = await res.blob();
        uploadMime = uploadBlob.type || detected.mimeType;
      }

      const oldMediaId = state.channel.avatarMediaId;
      const uploaded = await uploadMediaToCloud(uploadBlob, {
        folder: 'avatars',
        fileName: file.name || 'avatar.jpg',
        mimeType: uploadMime,
        type: 'image',
        uid,
        onProgress: (pct) => setUploadProgressText(`Uploading profile photo (${pct}%)`),
      });

      setPreviewUrls((prev) => ({ ...prev, [uploaded.mediaId]: uploaded.previewUrl }));

      const updatedChannel: ChannelInfo = {
        ...state.channel,
        name: channelForm.name.trim() || state.channel.name,
        description: channelForm.description,
        subscribers: Math.max(0, Math.floor(Number(channelForm.subscribers ?? state.channel.subscribers))),
        telegramUrl: channelForm.telegramUrl.trim() || state.channel.telegramUrl,
        avatarSrc: '',
        avatarMediaId: uploaded.mediaId,
        avatarStoragePath: undefined,
        avatarBlobKey: undefined,
      };

      await saveChannelCloud(updatedChannel, settingsForm, uid, hasCloudChannelDoc);
      if (oldMediaId && oldMediaId !== uploaded.mediaId) {
        void deleteCloudMedia(oldMediaId, 0);
      }

      setChannelForm(updatedChannel);
      const nextState: ChannelState = { ...state, channel: updatedChannel };
      await onStateChange(nextState);
      await onRefreshBlobUrls(nextState);
      setNotice({ kind: 'ok', text: 'Profile photo updated globally across all devices.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: formatFriendlyFirebaseError(err),
      });
    } finally {
      setUploadProgressText('');
      setUploadingAvatar(false);
      setBusy(false);
    }
  };

  const handleSaveChannel = async (e: React.FormEvent) => {
    e.preventDefault();
    const uid = requireCloudAdmin();
    if (!uid) return;
    setBusy(true);
    try {
      const updatedChannel: ChannelInfo = {
        ...channelForm,
        name: channelForm.name.trim() || 'La Flavor Hub',
        description: channelForm.description.trim(),
        subscribers: Math.max(0, Math.floor(Number(channelForm.subscribers || 0))),
        telegramUrl: channelForm.telegramUrl.trim() || 'https://t.me/laflavorhub',
      };
      await saveChannelCloud(updatedChannel, settingsForm, uid, hasCloudChannelDoc);
      const nextState: ChannelState = { ...state, channel: updatedChannel };
      await onStateChange(nextState);
      await onRefreshBlobUrls(nextState);
      setChannelDirty(false);
      setNotice({ kind: 'ok', text: 'Channel info synced globally across all devices.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: formatFriendlyFirebaseError(err),
      });
    } finally {
      setBusy(false);
    }
  };

  const handleToggleReactionsEnabled = async () => {
    const uid = requireCloudAdmin();
    if (!uid) return;
    const nextEnabled = !settingsForm.reactionsEnabled;
    const nextSettings: ChannelSettings = { ...settingsForm, reactionsEnabled: nextEnabled };
    setBusy(true);
    try {
      await saveChannelCloud(state.channel, nextSettings, uid, hasCloudChannelDoc);
      setSettingsForm(nextSettings);
      await onStateChange({
        ...state,
        settings: nextSettings,
      });
      setNotice({
        kind: 'ok',
        text: nextEnabled ? 'Reactions enabled for everyone.' : 'Reactions disabled for everyone.',
      });
    } catch (err) {
      setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
    } finally {
      setBusy(false);
    }
  };

  const handleExportBackup = async () => {
    setBusy(true);
    try {
      const payload = await exportFullBackup(state);
      const json = JSON.stringify(payload);
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `la-flavor-hub-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice({
        kind: 'ok',
        text: `Backup exported (${formatBytes(blob.size)}).`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to export backup.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleImportBackup = async (file: File | undefined) => {
    if (!file) return;
    const uid = requireCloudAdmin();
    if (!uid) return;
    setBusy(true);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const restored = await importFullBackup(parsed);
      const cloudSyncedState = await syncFullStateToCloud(
        restored,
        uid,
        state.posts,
        (label) => setUploadProgressText(label),
      );
      await onStateChange(cloudSyncedState);
      await onRefreshBlobUrls(cloudSyncedState);
      setChannelDirty(false);
      setNotice({
        kind: 'ok',
        text: `Backup imported & synced online (${cloudSyncedState.posts.length} posts).`,
      });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: formatFriendlyFirebaseError(err),
      });
    } finally {
      setUploadProgressText('');
      setBusy(false);
    }
  };

  const handleResetDefaults = async () => {
    const uid = requireCloudAdmin();
    if (!uid) return;
    setBusy(true);
    try {
      await clearAllMediaBlobs();
      const seed = createSeedState();
      const cloudSeeded = await syncFullStateToCloud(seed, uid, state.posts);
      await onStateChange(cloudSeeded);
      await onRefreshBlobUrls(cloudSeeded);
      setChannelDirty(false);
      setConfirmReset(false);
      setNotice({ kind: 'ok', text: 'Channel restored to default sample posts across all devices.' });
    } catch (err) {
      setNotice({
        kind: 'error',
        text: formatFriendlyFirebaseError(err),
      });
    } finally {
      setBusy(false);
    }
  };

  // Sorted newest first inside admin for quick management
  const adminPosts = [...state.posts].sort(
    (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
  );

  if (!unlocked) {
    return (
      <div
        className="fixed inset-0 z-50 bg-black/55 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-slide-up"
        role="dialog"
        aria-modal="true"
        aria-label="Protected access"
      >
        <div
          className="w-full max-w-sm rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-6"
          style={{ boxShadow: 'var(--tg-shadow-pop)' }}
        >
          <div className="flex items-center justify-between mb-5">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[var(--tg-accent-soft)] text-[var(--tg-accent)] flex items-center justify-center">
                <Lock className="w-4 h-4" />
              </div>
              <h2 className="font-display text-lg font-semibold text-[var(--tg-text)]">
                Channel Access
              </h2>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--tg-text-muted)] hover:text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer"
              aria-label="Close"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleUnlock} className="space-y-4">
            <div>
              <label
                htmlFor="admin-passcode-input"
                className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
              >
                Enter password
              </label>
              <input
                id="admin-passcode-input"
                type="password"
                autoFocus
                value={passwordInput}
                onChange={(e) => {
                  setPasswordInput(e.target.value);
                  setAuthError('');
                }}
                placeholder="Password"
                className="w-full h-11 px-3.5 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-[var(--tg-text)] text-sm focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
              />
              {authError && (
                <p className="mt-2 text-xs font-medium text-[var(--tg-danger)]">
                  {authError}
                </p>
              )}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 h-11 rounded-xl border border-[var(--tg-border)] text-sm font-medium text-[var(--tg-text-secondary)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="flex-1 h-11 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                Unlock
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-[var(--tg-bg)] flex flex-col animate-fade-slide-up pl-safe pr-safe"
      role="dialog"
      aria-modal="true"
      aria-label="Channel Management Dashboard"
    >
      {/* Top Dashboard Header */}
      <header className="sticky top-0 z-20 bg-[var(--tg-surface)] border-b border-[var(--tg-border)] px-3 sm:px-6 pt-safe min-h-[64px] flex items-center justify-between gap-2 sm:gap-4 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => {
              if (draft) {
                setDraft(null);
                setMediaUrlInput('');
              } else {
                onClose();
              }
            }}
            className="w-10 h-10 rounded-full flex items-center justify-center text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer shrink-0"
            aria-label={draft ? 'Back to posts' : 'Back to channel'}
          >
            <ArrowLeft className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-base sm:text-lg font-semibold text-[var(--tg-text)] truncate flex items-center gap-1.5">
              {draft ? (draft.isNew ? 'New Post' : 'Edit Post') : state.channel.name}
              {!draft && state.channel.verified && <VerifiedBadge className="w-4 h-4" />}
            </h1>
            <p className="text-xs text-[var(--tg-text-muted)] truncate">
              {draft
                ? 'Changes appear immediately with no edited label'
                : `${state.posts.length} posts · ${formatCount(state.channel.subscribers)} subscribers`}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-3.5 rounded-xl border border-[var(--tg-border)] text-xs sm:text-sm font-medium text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer whitespace-nowrap"
          >
            View Channel
          </button>
          <button
            type="button"
            onClick={handleSignOut}
            className="h-9 px-3 rounded-xl text-[var(--tg-text-secondary)] hover:text-[var(--tg-danger)] hover:bg-[var(--tg-danger-soft)] transition-colors flex items-center gap-1.5 text-xs sm:text-sm font-medium cursor-pointer whitespace-nowrap"
            aria-label="Lock and exit"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">Lock</span>
          </button>
        </div>
      </header>

      {/* Cloud Sync Auth Bar (inside hidden admin only — never visible on public site) */}
      <div className="bg-[var(--tg-surface-subtle)] border-b border-[var(--tg-border)] px-3 sm:px-6 py-2.5 shrink-0">
        <div className="max-w-5xl mx-auto flex flex-wrap items-center justify-between gap-2 text-xs sm:text-sm">
          {!authUser ? (
            <>
              <span className="flex items-center gap-2 text-[var(--tg-text-secondary)] font-medium">
                <CloudOff className="w-4 h-4 text-[var(--tg-danger)] shrink-0" />
                Sign in with Google ({ADMIN_EMAIL}) to publish changes globally across all devices
              </span>
              <button
                type="button"
                disabled={syncingAuth}
                onClick={() => void handleGoogleSignIn()}
                className="h-8 px-3.5 rounded-lg bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                {syncingAuth ? 'Signing in…' : 'Sign in with Google'}
              </button>
            </>
          ) : !isAdminUser ? (
            <>
              <span className="flex items-center gap-2 text-[var(--tg-danger)] font-medium">
                <CloudOff className="w-4 h-4 shrink-0" />
                Signed in as {authUser.email} — switch to {ADMIN_EMAIL} to edit globally
              </span>
              <button
                type="button"
                disabled={syncingAuth}
                onClick={() => void handleGoogleSignIn()}
                className="h-8 px-3 rounded-lg border border-[var(--tg-border)] bg-[var(--tg-surface)] text-xs font-semibold text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] cursor-pointer whitespace-nowrap"
              >
                Switch Account
              </button>
            </>
          ) : cloudError && !cloudSynced ? (
            <>
              <span className="flex items-center gap-2 text-[var(--tg-danger)] font-medium">
                <CloudOff className="w-4 h-4 shrink-0" />
                {cloudError}
              </span>
              <button
                type="button"
                disabled={syncingAuth}
                onClick={() => void handleGoogleSignOut()}
                className="text-xs font-medium text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)] cursor-pointer whitespace-nowrap"
              >
                Sign out
              </button>
            </>
          ) : cloudSynced && !hasCloudChannelDoc ? (
            <>
              <span className="flex items-center gap-2 text-[var(--tg-text)] font-medium">
                <Cloud className="w-4 h-4 text-[var(--tg-accent)] shrink-0" />
                Connected as {authUser.email} — push current posts to initialize the online database
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSyncExistingToCloud()}
                className="h-8 px-3.5 rounded-lg bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-xs font-semibold cursor-pointer whitespace-nowrap disabled:opacity-60"
              >
                {busy ? uploadProgressText || 'Syncing…' : 'Sync Existing Posts to Cloud'}
              </button>
            </>
          ) : (
            <>
              <span className="flex items-center gap-2 text-[var(--tg-success)] font-medium">
                <Cloud className="w-4 h-4 shrink-0" />
                {cloudSynced ? `Live cloud sync active · ${authUser.email}` : `Connecting to cloud · ${authUser.email}`}
              </span>
              <button
                type="button"
                disabled={syncingAuth}
                onClick={() => void handleGoogleSignOut()}
                className="text-xs font-medium text-[var(--tg-text-muted)] hover:text-[var(--tg-text)] cursor-pointer whitespace-nowrap"
              >
                Sign out
              </button>
            </>
          )}
        </div>
      </div>

      {/* Notice Banner */}
      {notice && (
        <div
          className={`px-4 sm:px-6 py-2.5 text-sm font-medium flex items-center justify-between gap-3 border-b border-[var(--tg-border)] shrink-0 ${
            notice.kind === 'ok'
              ? 'bg-[var(--tg-success-soft)] text-[var(--tg-success)]'
              : 'bg-[var(--tg-danger-soft)] text-[var(--tg-danger)]'
          }`}
          role="status"
        >
          <span className="flex items-center gap-2 min-w-0 truncate">
            {notice.kind === 'ok' ? <Check className="w-4 h-4 shrink-0" /> : <X className="w-4 h-4 shrink-0" />}
            {notice.text}
          </span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Navigation Tabs (hidden when inside post editor) */}
      {!draft && (
        <div className="bg-[var(--tg-surface)] border-b border-[var(--tg-border)] px-3 sm:px-6 shrink-0">
          <div className="max-w-5xl mx-auto flex items-center gap-1 sm:gap-2 overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'posts', label: 'Posts' },
                { id: 'channel', label: 'Channel Info' },
                { id: 'settings', label: 'Settings & Backup' },
              ] as { id: AdminTab; label: string }[]
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`relative px-3.5 py-3 text-sm font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  tab === item.id
                    ? 'text-[var(--tg-accent)]'
                    : 'text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)]'
                }`}
              >
                {item.label}
                {tab === item.id && (
                  <span className="absolute left-2 right-2 bottom-0 h-0.5 rounded-full bg-[var(--tg-accent)]" />
                )}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Scrollable Body */}
      <main className="flex-1 overflow-y-auto tg-scroll p-3 sm:p-6 pb-safe">
        <div className="max-w-5xl mx-auto pb-12">
          {/* POST EDITOR */}
          {draft ? (
            <form onSubmit={handleSaveDraft} className="space-y-6">
              <div className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-5 space-y-5">
                {/* Post Text */}
                <div>
                  <label
                    htmlFor="post-text-editor"
                    className="block text-sm font-semibold text-[var(--tg-text)] mb-2"
                  >
                    Message Text / Caption
                  </label>
                  <textarea
                    id="post-text-editor"
                    rows={6}
                    value={draft.text}
                    onChange={(e) => setDraft({ ...draft, text: e.target.value })}
                    placeholder="Write your channel update..."
                    className="w-full p-3.5 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-[var(--tg-text)] text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)] resize-y"
                  />
                </div>

                {/* Multi-file Media Uploader (unlimited files, up to 20MB per file) */}
                <div>
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <label className="text-sm font-semibold text-[var(--tg-text)]">
                      Photos &amp; Videos
                    </label>
                    <span className="text-xs text-[var(--tg-text-muted)]">
                      Unlimited photos · Videos ≤ 5 MB (or paste link)
                    </span>
                  </div>

                  <label
                    htmlFor="post-media-file-input"
                    onDragOver={(e) => {
                      e.preventDefault();
                      setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragging(false);
                      if (e.dataTransfer.files?.length) {
                        void handleFilesSelected(e.dataTransfer.files);
                      }
                    }}
                    className={`block rounded-xl border-2 border-dashed p-5 text-center transition-colors cursor-pointer ${
                      isDragging
                        ? 'border-[var(--tg-accent)] bg-[var(--tg-accent-soft)]'
                        : 'border-[var(--tg-border)] bg-[var(--tg-surface-subtle)] hover:border-[var(--tg-accent)]/60'
                    }`}
                  >
                    <input
                      id="post-media-file-input"
                      type="file"
                      multiple
                      accept="image/*,video/*,.heic,.heif,.mov,.mp4,.webm,.m4v,.mkv"
                      className="sr-only"
                      disabled={uploadingMedia}
                      onChange={(e) => {
                        const selected = e.target.files ? Array.from(e.target.files) : [];
                        e.target.value = '';
                        if (selected.length > 0) {
                          void handleFilesSelected(selected);
                        }
                      }}
                    />
                    <ImagePlus className="w-7 h-7 mx-auto mb-2 text-[var(--tg-accent)]" />
                    <p className="text-sm font-medium text-[var(--tg-text)] mb-1">
                      {uploadingMedia
                        ? uploadProgressText || 'Uploading files online…'
                        : 'Drop photos or videos here'}
                    </p>
                    <p className="text-xs text-[var(--tg-text-muted)] mb-3">
                      Synced free online across every device · Photos auto-compressed for instant loading
                    </p>
                    <span className="inline-flex items-center gap-2 h-9 px-4 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-xs font-semibold transition-colors">
                      <Upload className="w-3.5 h-3.5" />
                      {uploadingMedia ? 'Uploading…' : 'Choose Files'}
                    </span>
                  </label>

                  {/* Optional paste link for large videos or external images */}
                  <div className="mt-3 flex items-center gap-2">
                    <input
                      type="url"
                      value={mediaUrlInput}
                      onChange={(e) => setMediaUrlInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleAddMediaUrl();
                        }
                      }}
                      placeholder="Or paste an https:// photo or video link (great for large videos)"
                      className="flex-1 h-10 px-3 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-xs sm:text-sm text-[var(--tg-text)] placeholder:text-[var(--tg-text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                    />
                    <button
                      type="button"
                      onClick={handleAddMediaUrl}
                      className="h-10 px-3.5 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-surface-subtle)] hover:bg-[var(--tg-accent-soft)] hover:text-[var(--tg-accent)] text-xs font-semibold text-[var(--tg-text)] cursor-pointer whitespace-nowrap"
                    >
                      Add Link
                    </button>
                  </div>

                  {/* Attached media list */}
                  {draft.media.length > 0 && (
                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 mt-4">
                      {draft.media.map((item, idx) => {
                        const src = getMediaSrc(item);
                        const thumbFailed = failedThumbIds[item.id] || !src;
                        return (
                          <div
                            key={item.id}
                            className="rounded-xl border border-[var(--tg-border)] bg-[var(--tg-surface-subtle)] overflow-hidden flex flex-col"
                          >
                            <div className="relative aspect-square bg-black/10 overflow-hidden flex items-center justify-center">
                              {thumbFailed ? (
                                <div className="flex flex-col items-center justify-center gap-1 p-2 text-center text-[var(--tg-text-muted)]">
                                  {item.type === 'video' ? (
                                    <Film className="w-6 h-6 opacity-60" />
                                  ) : (
                                    <ImagePlus className="w-6 h-6 opacity-60" />
                                  )}
                                  <span className="text-[11px] truncate max-w-full">
                                    {item.name}
                                  </span>
                                </div>
                              ) : item.type === 'video' ? (
                                <video
                                  src={src}
                                  className="w-full h-full object-cover"
                                  muted
                                  playsInline
                                  preload="metadata"
                                  onError={() =>
                                    setFailedThumbIds((prev) => ({ ...prev, [item.id]: true }))
                                  }
                                />
                              ) : (
                                <img
                                  src={src}
                                  alt={item.name}
                                  referrerPolicy="no-referrer"
                                  className="w-full h-full object-cover"
                                  onError={() =>
                                    setFailedThumbIds((prev) => ({ ...prev, [item.id]: true }))
                                  }
                                />
                              )}
                              {item.type === 'video' && (
                                <span className="absolute top-1.5 left-1.5 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-medium">
                                  <Film className="w-3 h-3" /> Video
                                </span>
                              )}
                            </div>
                            <div className="p-2 flex items-center justify-between gap-1">
                              <span className="text-[11px] text-[var(--tg-text-muted)] truncate flex-1">
                                #{idx + 1} {item.size ? `· ${formatBytes(item.size)}` : ''}
                              </span>
                              <div className="flex items-center gap-0.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={idx === 0}
                                  onClick={() => moveMedia(idx, -1)}
                                  className="p-1 rounded hover:bg-[var(--tg-surface)] text-[var(--tg-text-secondary)] disabled:opacity-30 cursor-pointer"
                                  aria-label="Move left"
                                >
                                  <ArrowLeft className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={idx === draft.media.length - 1}
                                  onClick={() => moveMedia(idx, 1)}
                                  className="p-1 rounded hover:bg-[var(--tg-surface)] text-[var(--tg-text-secondary)] disabled:opacity-30 cursor-pointer"
                                  aria-label="Move right"
                                >
                                  <ArrowRight className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => removeMedia(idx)}
                                  className="p-1 rounded hover:bg-[var(--tg-danger-soft)] text-[var(--tg-danger)] cursor-pointer"
                                  aria-label="Remove file"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Date/Time, Views, Pin */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[var(--tg-border)]">
                  <div>
                    <label
                      htmlFor="post-datetime"
                      className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
                    >
                      Date &amp; Time
                    </label>
                    <input
                      id="post-datetime"
                      type="datetime-local"
                      value={draft.timestampLocal}
                      onChange={(e) => setDraft({ ...draft, timestampLocal: e.target.value })}
                      className="w-full h-11 px-3 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-[var(--tg-text)] text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="post-views"
                      className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
                    >
                      View Count
                    </label>
                    <input
                      id="post-views"
                      type="number"
                      min={0}
                      value={draft.views}
                      onChange={(e) =>
                        setDraft({ ...draft, views: Math.max(0, Number(e.target.value || 0)) })
                      }
                      className="w-full h-11 px-3 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-[var(--tg-text)] text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                    />
                  </div>

                  <div className="flex flex-col justify-end">
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, pinned: !draft.pinned })}
                      className={`h-11 px-4 rounded-xl border text-sm font-medium flex items-center justify-center gap-2 transition-colors cursor-pointer ${
                        draft.pinned
                          ? 'bg-[var(--tg-accent-soft)] border-[var(--tg-accent)] text-[var(--tg-accent)]'
                          : 'bg-[var(--tg-surface-subtle)] border-[var(--tg-border)] text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)]'
                      }`}
                    >
                      {draft.pinned ? <Pin className="w-4 h-4" /> : <PinOff className="w-4 h-4" />}
                      {draft.pinned ? 'Pinned Post' : 'Pin this Post'}
                    </button>
                  </div>
                </div>

                {/* Manual Reaction Count Controls */}
                <div className="pt-2 border-t border-[var(--tg-border)]">
                  <div className="flex items-center justify-between mb-3">
                    <label className="text-sm font-semibold text-[var(--tg-text)]">
                      Reaction Counts
                    </label>
                    <button
                      type="button"
                      onClick={() => setDraft({ ...draft, reactions: {} })}
                      className="text-xs font-medium text-[var(--tg-text-muted)] hover:text-[var(--tg-danger)] cursor-pointer"
                    >
                      Clear all
                    </button>
                  </div>
                  <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5">
                    {ALLOWED_REACTIONS.map((emoji) => (
                      <label
                        key={emoji}
                        className="flex items-center gap-2 px-2.5 py-2 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)]"
                      >
                        <span className="text-lg leading-none select-none">{emoji}</span>
                        <input
                          type="number"
                          min={0}
                          value={draft.reactions[emoji] ?? 0}
                          onChange={(e) => {
                            const nextVal = Math.max(0, Math.floor(Number(e.target.value || 0)));
                            setDraft({
                              ...draft,
                              reactions: { ...draft.reactions, [emoji]: nextVal },
                            });
                          }}
                          className="w-full bg-transparent text-sm text-[var(--tg-text)] tabular-nums focus:outline-none text-right"
                          aria-label={`${emoji} count`}
                        />
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Action buttons */}
              <div className="flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setDraft(null);
                    setMediaUrlInput('');
                  }}
                  className="h-11 px-5 rounded-xl border border-[var(--tg-border)] text-sm font-medium text-[var(--tg-text-secondary)] hover:bg-[var(--tg-surface)] transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="h-11 px-6 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Save className="w-4 h-4" />
                  {draft.isNew ? 'Publish Post' : 'Save Changes'}
                </button>
              </div>
            </form>
          ) : tab === 'posts' ? (
            /* POSTS LIST */
            <div className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-lg font-semibold text-[var(--tg-text)]">
                    Published Posts
                  </h2>
                  <p className="text-xs text-[var(--tg-text-muted)]">
                    Public feed orders oldest at the top and newest at the bottom.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setDraft(emptyDraft())}
                  className="h-10 px-4 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  New Post
                </button>
              </div>

              {adminPosts.length === 0 ? (
                <div className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-10 text-center">
                  <p className="text-sm text-[var(--tg-text-secondary)] mb-4">
                    No posts published yet.
                  </p>
                  <button
                    type="button"
                    onClick={() => setDraft(emptyDraft())}
                    className="h-10 px-5 rounded-xl bg-[var(--tg-accent)] text-white text-sm font-semibold cursor-pointer"
                  >
                    Create First Post
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {adminPosts.map((post) => {
                    const thumb = post.media[0];
                    const thumbSrc = thumb ? getMediaSrc(thumb) : '';
                    const reactionTotal = Object.values(post.reactions).reduce(
                      (sum, v) => sum + (v ?? 0),
                      0,
                    );
                    return (
                      <div
                        key={post.id}
                        className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-4 flex flex-col sm:flex-row sm:items-center gap-4"
                      >
                        {thumb && (
                          <div className="w-full sm:w-20 h-36 sm:h-20 rounded-xl overflow-hidden bg-[var(--tg-surface-subtle)] shrink-0">
                            {!thumbSrc && Boolean(thumb.mediaId || thumb.blobKey) ? (
                              <div className="w-full h-full tg-shimmer" aria-hidden="true" />
                            ) : thumb.type === 'video' ? (
                              <video
                                src={thumbSrc}
                                className="w-full h-full object-cover"
                                muted
                                playsInline
                                preload="metadata"
                              />
                            ) : (
                              <img
                                src={thumbSrc}
                                alt=""
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            )}
                          </div>
                        )}

                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 text-xs text-[var(--tg-text-muted)] mb-1">
                            {post.pinned && (
                              <span className="inline-flex items-center gap-1 text-[var(--tg-accent)] font-medium">
                                <Pin className="w-3 h-3" /> Pinned
                              </span>
                            )}
                            {post.pinned && <span aria-hidden="true">·</span>}
                            <span className="tabular-nums">{formatFullDateTime12h(post.timestamp)}</span>
                          </div>
                          <p className="text-sm text-[var(--tg-text)] line-clamp-2 mb-1.5">
                            {post.text || `${post.media.length} media attachment${post.media.length === 1 ? '' : 's'}`}
                          </p>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--tg-text-muted)] tabular-nums">
                            <span className="inline-flex items-center gap-1">
                              <Eye className="w-3.5 h-3.5" /> {formatCount(post.views)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{formatCount(reactionTotal)} reactions</span>
                            {post.media.length > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>
                                  {post.media.length} file{post.media.length === 1 ? '' : 's'}
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 pt-2 sm:pt-0 border-t sm:border-t-0 border-[var(--tg-border)]">
                          <button
                            type="button"
                            onClick={() => void handleTogglePin(post.id)}
                            className={`h-9 px-3 rounded-xl border text-xs font-medium inline-flex items-center gap-1.5 transition-colors cursor-pointer ${
                              post.pinned
                                ? 'border-[var(--tg-accent)] bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]'
                                : 'border-[var(--tg-border)] text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)]'
                            }`}
                            title={post.pinned ? 'Unpin' : 'Pin'}
                          >
                            {post.pinned ? <PinOff className="w-3.5 h-3.5" /> : <Pin className="w-3.5 h-3.5" />}
                            <span>{post.pinned ? 'Unpin' : 'Pin'}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setDraft(postToDraft(post))}
                            className="h-9 px-3 rounded-xl border border-[var(--tg-border)] text-xs font-medium text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                          {confirmDeleteId === post.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => void handleDeletePost(post.id)}
                                className="h-9 px-2.5 rounded-xl bg-[var(--tg-danger)] text-white text-xs font-semibold cursor-pointer"
                              >
                                Delete
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="h-9 px-2.5 rounded-xl border border-[var(--tg-border)] text-xs text-[var(--tg-text-secondary)] cursor-pointer"
                              >
                                No
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(post.id)}
                              className="h-9 w-9 rounded-xl border border-[var(--tg-border)] text-[var(--tg-text-muted)] hover:text-[var(--tg-danger)] hover:bg-[var(--tg-danger-soft)] hover:border-transparent flex items-center justify-center transition-colors cursor-pointer"
                              aria-label="Delete post"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : tab === 'channel' ? (
            /* CHANNEL INFO EDITOR */
            <form
              onSubmit={handleSaveChannel}
              className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-5 sm:p-6 space-y-6"
            >
              <h2 className="font-display text-lg font-semibold text-[var(--tg-text)]">
                Channel Profile
              </h2>

              <div className="flex flex-col sm:flex-row sm:items-center gap-5">
                <div className="w-20 h-20 rounded-full overflow-hidden bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] shrink-0">
                  {avatarPreview ? (
                    <img
                      src={avatarPreview}
                      alt={channelForm.name}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[var(--tg-accent)] font-display font-bold text-2xl">
                      {(channelForm.name || 'L').charAt(0).toUpperCase()}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <label
                    htmlFor="channel-avatar-file-input"
                    className={`h-9 px-4 rounded-xl bg-[var(--tg-accent-soft)] text-[var(--tg-accent)] hover:bg-[var(--tg-accent-soft-hover)] text-xs font-semibold transition-colors inline-flex items-center gap-1.5 cursor-pointer ${
                      uploadingAvatar ? 'opacity-60 pointer-events-none' : ''
                    }`}
                  >
                    <input
                      id="channel-avatar-file-input"
                      type="file"
                      accept="image/*,.heic,.heif,.webp,.avif,.png,.jpg,.jpeg,.gif"
                      className="sr-only"
                      disabled={uploadingAvatar}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void handleAvatarUpload(file);
                      }}
                    />
                    <Upload className="w-3.5 h-3.5" />
                    <span>{uploadingAvatar ? 'Updating…' : 'Upload Photo'}</span>
                  </label>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      void (async () => {
                        const uid = requireCloudAdmin();
                        if (!uid) return;
                        setBusy(true);
                        try {
                          const oldMediaId = state.channel.avatarMediaId;
                          const updatedChannel: ChannelInfo = {
                            ...channelForm,
                            avatarSrc: DEFAULT_AVATAR_URL,
                            avatarMediaId: undefined,
                            avatarStoragePath: undefined,
                            avatarBlobKey: undefined,
                          };
                          await saveChannelCloud(updatedChannel, settingsForm, uid, hasCloudChannelDoc);
                          if (oldMediaId) {
                            void deleteCloudMedia(oldMediaId, 0);
                          }
                          setChannelForm(updatedChannel);
                          setChannelDirty(false);
                          await onStateChange({ ...state, channel: updatedChannel });
                          await onRefreshBlobUrls({ ...state, channel: updatedChannel });
                          setNotice({ kind: 'ok', text: 'Default profile photo restored globally.' });
                        } catch (err) {
                          setNotice({ kind: 'error', text: formatFriendlyFirebaseError(err) });
                        } finally {
                          setBusy(false);
                        }
                      })();
                    }}
                    className="h-9 px-3.5 rounded-xl border border-[var(--tg-border)] text-xs font-medium text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)] transition-colors cursor-pointer disabled:opacity-60"
                  >
                    Reset Default
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label
                    htmlFor="channel-name"
                    className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
                  >
                    Channel Name
                  </label>
                  <input
                    id="channel-name"
                    type="text"
                    required
                    value={channelForm.name}
                    onChange={(e) => {
                      setChannelDirty(true);
                      setChannelForm({ ...channelForm, name: e.target.value });
                    }}
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-sm text-[var(--tg-text)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                  />
                </div>

                <div>
                  <label
                    htmlFor="channel-subscribers"
                    className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
                  >
                    Subscribers
                  </label>
                  <input
                    id="channel-subscribers"
                    type="number"
                    min={0}
                    value={channelForm.subscribers}
                    onChange={(e) => {
                      setChannelDirty(true);
                      setChannelForm({
                        ...channelForm,
                        subscribers: Math.max(0, Math.floor(Number(e.target.value || 0))),
                      });
                    }}
                    className="w-full h-11 px-3.5 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-sm text-[var(--tg-text)] tabular-nums focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="channel-telegram-url"
                  className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
                >
                  Telegram Channel Link
                </label>
                <input
                  id="channel-telegram-url"
                  type="url"
                  required
                  value={channelForm.telegramUrl}
                  onChange={(e) => {
                    setChannelDirty(true);
                    setChannelForm({ ...channelForm, telegramUrl: e.target.value });
                  }}
                  placeholder="https://t.me/yourchannel"
                  className="w-full h-11 px-3.5 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-sm text-[var(--tg-text)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                />
              </div>

              <div>
                <label
                  htmlFor="channel-description"
                  className="block text-sm font-medium text-[var(--tg-text-secondary)] mb-1.5"
                >
                  Short Description
                </label>
                <textarea
                  id="channel-description"
                  rows={3}
                  value={channelForm.description}
                  onChange={(e) => {
                    setChannelDirty(true);
                    setChannelForm({ ...channelForm, description: e.target.value });
                  }}
                  className="w-full p-3.5 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-sm text-[var(--tg-text)] leading-relaxed focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)] resize-y"
                />
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={busy}
                  className="h-11 px-6 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                >
                  <Save className="w-4 h-4" />
                  Save Channel Info
                </button>
              </div>
            </form>
          ) : (
            /* SETTINGS & BACKUP */
            <div className="space-y-5">
              {/* Reactions toggle */}
              <div className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-5 sm:p-6 flex items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-base font-semibold text-[var(--tg-text)] flex items-center gap-2">
                    <Settings className="w-4 h-4 text-[var(--tg-accent)]" />
                    Channel Reactions
                  </h3>
                  <p className="text-sm text-[var(--tg-text-secondary)] mt-1">
                    Allow visitors to react using {ALLOWED_REACTIONS.join(' ')}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settingsForm.reactionsEnabled}
                  onClick={() => void handleToggleReactionsEnabled()}
                  className={`relative w-12 h-7 rounded-full transition-colors cursor-pointer shrink-0 ${
                    settingsForm.reactionsEnabled ? 'bg-[var(--tg-accent)]' : 'bg-[var(--tg-border)]'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-6 h-6 rounded-full bg-white shadow transition-transform ${
                      settingsForm.reactionsEnabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {/* Export / Import Backup */}
              <div className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-5 sm:p-6 space-y-4">
                <div>
                  <h3 className="font-display text-base font-semibold text-[var(--tg-text)]">
                    Export &amp; Import Backup
                  </h3>
                  <p className="text-sm text-[var(--tg-text-secondary)] mt-1">
                    Posts, settings, and uploaded photos/videos sync online automatically across every device and browser. Export a JSON backup anytime for an extra copy.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleExportBackup()}
                    className="h-10 px-4 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer disabled:opacity-60"
                  >
                    <Download className="w-4 h-4" />
                    Export Backup
                  </button>

                  <label
                    htmlFor="import-backup-file-input"
                    className={`h-10 px-4 rounded-xl border border-[var(--tg-border)] text-sm font-medium text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] inline-flex items-center gap-2 transition-colors cursor-pointer ${
                      busy ? 'opacity-60 pointer-events-none' : ''
                    }`}
                  >
                    <input
                      id="import-backup-file-input"
                      type="file"
                      accept="application/json,.json"
                      className="sr-only"
                      disabled={busy}
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        e.target.value = '';
                        if (file) void handleImportBackup(file);
                      }}
                    />
                    <Upload className="w-4 h-4" />
                    Import Backup
                  </label>
                </div>
              </div>

              {/* Reset Default Sample Content */}
              <div className="rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="font-display text-base font-semibold text-[var(--tg-text)]">
                    Reset Sample Content
                  </h3>
                  <p className="text-sm text-[var(--tg-text-secondary)] mt-1">
                    Restore the original La Flavor Hub sample posts and channel details.
                  </p>
                </div>
                {confirmReset ? (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleResetDefaults()}
                      className="h-9 px-4 rounded-xl bg-[var(--tg-danger)] text-white text-xs font-semibold cursor-pointer"
                    >
                      Confirm Reset
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmReset(false)}
                      className="h-9 px-3 rounded-xl border border-[var(--tg-border)] text-xs text-[var(--tg-text-secondary)] cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="h-10 px-4 rounded-xl border border-[var(--tg-border)] text-sm font-medium text-[var(--tg-danger)] hover:bg-[var(--tg-danger-soft)] hover:border-transparent inline-flex items-center gap-2 transition-colors cursor-pointer shrink-0"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Reset Defaults
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
