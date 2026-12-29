import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  Info,
  Pin,
  RefreshCw,
  Search,
  Send,
  Share2,
  X,
} from 'lucide-react';
import type {
  ChannelState,
  MediaItem,
  Post,
  ReactionEmoji,
  VisitorReactionsMap,
} from './types/channel';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  getMediaBlob,
  isCloudCacheFresh,
  loadChannelState,
  loadVerifiedCloudCacheMetaSync,
  loadVisitorReactions,
  saveChannelState,
  saveVisitorReactions,
} from './lib/db';
import {
  applyVisitorReactionCloud,
  fetchCloudMediaAsBlob,
  fetchLatestChannelPage,
  fetchOlderPostsPage,
  isCloudQuotaBackoffActive,
  markCloudQuotaBackoff,
  resetMediaQuotaBackoff,
} from './lib/cloudStore';
import {
  ADMIN_EMAIL,
  auth,
  checkIsAdminUser,
  formatFriendlyFirebaseError,
  isQuotaExceededError,
} from './lib/firebase';
import {
  formatCount,
  formatDateDivider,
  getDateKey,
  sanitizeHref,
  sanitizeMediaSrc,
} from './lib/formatters';
import { VerifiedBadge } from './components/VerifiedBadge';
import { PostBubble } from './components/PostBubble';
import { Lightbox } from './components/Lightbox';
import { ShareSheet } from './components/ShareSheet';
import { AdminDashboard } from './components/AdminDashboard';

type FeedFilter = 'all' | 'photos' | 'videos';

function shouldOpenAdminFromUrl(): boolean {
  if (typeof window === 'undefined') return false;
  const hash = window.location.hash.toLowerCase();
  const params = new URLSearchParams(window.location.search);
  return hash === '#admin' || hash.startsWith('#admin/') || params.has('admin');
}

const EMPTY_ADMIN_STATE: ChannelState = {
  channel: {
    name: 'La Flavor Hub',
    avatarSrc: '',
    description: '',
    subscribers: 0,
    telegramUrl: 'https://t.me/Laflavorhubshop',
    verified: true,
  },
  settings: { reactionsEnabled: true },
  posts: [],
};

export default function App() {
  const initialCacheMeta = useMemo(() => loadVerifiedCloudCacheMetaSync(), []);
  const [channelState, setChannelState] = useState<ChannelState | null>(
    () => initialCacheMeta?.state ?? null,
  );
  const [hasMoreOlder, setHasMoreOlder] = useState<boolean>(
    () => initialCacheMeta?.hasMoreOlder ?? false,
  );
  const [loadingOlder, setLoadingOlder] = useState<boolean>(false);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [resolvedUrls, setResolvedUrls] = useState<Record<string, string>>({});
  const [visitorReactions, setVisitorReactions] = useState<VisitorReactionsMap>(() =>
    loadVisitorReactions(),
  );
  const [lightboxState, setLightboxState] = useState<{ post: Post; index: number } | null>(
    null,
  );
  const [sharingPost, setSharingPost] = useState<Post | null>(null);
  const [highlightedPostId, setHighlightedPostId] = useState<string | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [infoDrawerOpen, setInfoDrawerOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [feedFilter, setFeedFilter] = useState<FeedFilter>('all');
  const [shareCopied, setShareCopied] = useState(false);
  const [toastText, setToastText] = useState<string | null>(null);
  const [adminOpen, setAdminOpen] = useState<boolean>(() => shouldOpenAdminFromUrl());
  const [hasCloudChannelDoc, setHasCloudChannelDoc] = useState<boolean>(
    () => Boolean(initialCacheMeta?.state),
  );
  const [cloudSynced, setCloudSynced] = useState<boolean>(
    () => Boolean(initialCacheMeta && isCloudCacheFresh(initialCacheMeta.syncedAt)),
  );
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [syncAttempt, setSyncAttempt] = useState<number>(0);
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [isAdminUser, setIsAdminUser] = useState<boolean>(false);
  const cacheSyncedAtRef = useRef<number>(initialCacheMeta?.syncedAt ?? 0);
  const isManualRefreshRef = useRef<boolean>(false);

  const showToast = useCallback((text: string) => {
    setToastText(text);
  }, []);

  useEffect(() => {
    if (!toastText) return;
    const t = window.setTimeout(() => setToastText(null), 2000);
    return () => window.clearTimeout(t);
  }, [toastText]);

  const feedScrollRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const bottomAnchorRef = useRef<HTMLDivElement>(null);
  const hasAutoScrolledRef = useRef(false);
  const objectUrlsRef = useRef<Map<string, string>>(new Map());
  const headerTapRef = useRef<{ count: number; lastTime: number }>({
    count: 0,
    lastTime: 0,
  });

  const cloudSettledRef = useRef(false);

  // Fetch a single media item on demand (used by IntersectionObserver lazy loader, click-to-load videos, and lightbox)
  const requestMediaItem = useCallback(async (item: MediaItem) => {
    const cache = objectUrlsRef.current;
    const key = item.mediaId || item.blobKey;
    if (!key || cache.has(key)) return;

    if (item.mediaId && isCloudQuotaBackoffActive()) {
      const localFallback = await getMediaBlob(item.mediaId);
      if (localFallback && !cache.has(key)) {
        cache.set(key, URL.createObjectURL(localFallback));
        setResolvedUrls(Object.fromEntries(cache.entries()));
        return;
      }
      if (item.type === 'video') {
        showToast(
          'Daily free traffic limit reached. Videos will load after midnight Pacific time.',
        );
      }
      return;
    }

    const blob = item.mediaId
      ? await fetchCloudMediaAsBlob(item.mediaId, item.chunkCount)
      : item.blobKey
      ? await getMediaBlob(item.blobKey)
      : null;

    if (blob && !cache.has(key)) {
      cache.set(key, URL.createObjectURL(blob));
      setResolvedUrls(Object.fromEntries(cache.entries()));
    }
  }, [showToast]);

  // Resolve channel avatar + newest visible posts immediately so above-the-fold renders fast
  // while older off-screen posts lazy-load automatically via IntersectionObserver.
  const refreshBlobUrls = useCallback(async (state: ChannelState, loadAll = false) => {
    const referencedKeys = new Set<string>();
    const priorityCloud = new Map<string, number | undefined>();
    const priorityLocal = new Set<string>();

    if (state.channel.avatarMediaId) {
      referencedKeys.add(state.channel.avatarMediaId);
      priorityCloud.set(state.channel.avatarMediaId, 0);
    } else if (state.channel.avatarBlobKey) {
      referencedKeys.add(state.channel.avatarBlobKey);
      priorityLocal.add(state.channel.avatarBlobKey);
    }

    const sortedByNewest = [...state.posts].sort(
      (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );
    const immediateLimit = loadAll ? sortedByNewest.length : 4;

    sortedByNewest.forEach((post, idx) => {
      for (const m of post.media) {
        if (m.mediaId) {
          referencedKeys.add(m.mediaId);
          // Check IndexedDB cache for all media (zero Firestore reads);
          // only eagerly fetch uncached IMAGES for the newest posts — videos load on click.
          priorityLocal.add(m.mediaId);
          if (idx < immediateLimit && m.type !== 'video') {
            priorityCloud.set(m.mediaId, m.chunkCount);
          }
        } else if (m.blobKey) {
          referencedKeys.add(m.blobKey);
          if (idx < immediateLimit) {
            priorityLocal.add(m.blobKey);
          }
        }
      }
    });

    const cache = objectUrlsRef.current;
    let changed = false;

    for (const [key, url] of cache.entries()) {
      if (!referencedKeys.has(key)) {
        URL.revokeObjectURL(url);
        cache.delete(key);
        changed = true;
      }
    }

    const missingLocal = Array.from(priorityLocal).filter((key) => !cache.has(key));
    if (missingLocal.length > 0) {
      await Promise.all(
        missingLocal.map(async (key) => {
          const blob = await getMediaBlob(key);
          if (blob && !cache.has(key)) {
            cache.set(key, URL.createObjectURL(blob));
            changed = true;
          }
        }),
      );
    }

    const missingCloud = Array.from(priorityCloud.entries()).filter(
      ([mediaId]) => !cache.has(mediaId),
    );
    if (missingCloud.length > 0) {
      await Promise.all(
        missingCloud.map(async ([mediaId, chunkCount]) => {
          const blob = await fetchCloudMediaAsBlob(mediaId, chunkCount);
          if (blob && !cache.has(mediaId)) {
            cache.set(mediaId, URL.createObjectURL(blob));
            changed = true;
          }
        }),
      );
    }

    if (changed) {
      setResolvedUrls(Object.fromEntries(cache.entries()));
    }
  }, []);

  // Track Firebase Auth readiness & admin role for the hidden dashboard
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      if (!user) {
        setIsAdminUser(false);
        return;
      }
      if (user.emailVerified && user.email?.toLowerCase() === ADMIN_EMAIL.toLowerCase()) {
        setIsAdminUser(true);
        return;
      }
      void checkIsAdminUser(user).then((ok) => {
        setIsAdminUser(ok);
      });
    });
    return unsub;
  }, []);

  // Render cached posts immediately on load and only query Firestore when:
  // 1) No verified cache exists yet, 2) Cache is older than 15 minutes, or 3) User taps Refresh.
  useEffect(() => {
    let mounted = true;
    const manual = isManualRefreshRef.current;
    isManualRefreshRef.current = false;
    cloudSettledRef.current = false;

    const currentCache = loadVerifiedCloudCacheMetaSync();
    const hasLocalState = Boolean(currentCache?.state || channelState);

    if (currentCache?.state) {
      void refreshBlobUrls(currentCache.state);
    } else if (!channelState) {
      void (async () => {
        const cached = await loadChannelState();
        if (!mounted || cloudSettledRef.current || !cached) return;
        setChannelState((curr) => curr ?? cached);
        await refreshBlobUrls(cached);
      })();
    }

    // Zero Firestore reads when returning visitors still have a fresh (< 15 min) cache
    if (!manual && currentCache && isCloudCacheFresh(currentCache.syncedAt)) {
      cloudSettledRef.current = true;
      setHasCloudChannelDoc(true);
      setCloudSynced(true);
      setCloudError(null);
      return () => {
        mounted = false;
      };
    }

    // Skip automatic network call while a known daily quota cooldown is active
    if (!manual && isCloudQuotaBackoffActive()) {
      cloudSettledRef.current = true;
      if (!hasLocalState) {
        setCloudError(
          'This channel has temporarily reached its daily free traffic limit. It resets automatically at midnight Pacific time.',
        );
      }
      return () => {
        mounted = false;
      };
    }

    if (manual) {
      resetMediaQuotaBackoff();
      setRefreshing(true);
    }

    let timeoutId: number | undefined;
    if (!hasLocalState) {
      // Safety net: never leave first-time visitors stuck on an endless loading screen
      timeoutId = window.setTimeout(() => {
        if (!mounted || cloudSettledRef.current) return;
        setCloudError((curr) =>
          curr ??
          'The channel is taking longer than expected to respond. Please check your connection and try again.',
        );
      }, 5000);
    }

    void (async () => {
      try {
        const snap = await fetchLatestChannelPage();
        if (!mounted) return;
        cloudSettledRef.current = true;
        if (timeoutId !== undefined) window.clearTimeout(timeoutId);
        cacheSyncedAtRef.current = snap.syncedAt ?? Date.now();
        setHasCloudChannelDoc(snap.hasChannelDoc);
        setHasMoreOlder(Boolean(snap.hasMoreOlder));
        setCloudSynced(true);
        setCloudError(null);
        setChannelState(snap.state);
        void refreshBlobUrls(snap.state);
        if (manual) showToast('Feed updated');
      } catch (err) {
        if (!mounted) return;
        cloudSettledRef.current = true;
        if (timeoutId !== undefined) window.clearTimeout(timeoutId);
        if (isQuotaExceededError(err)) {
          markCloudQuotaBackoff();
          console.warn('Channel fetch paused: daily free Firestore read limit reached.');
        } else {
          console.error('Channel fetch error:', err);
        }
        const friendly = formatFriendlyFirebaseError(err, 'visitor');
        if (hasLocalState) {
          // Keep showing cached posts seamlessly — never replace them with an error screen
          if (manual) showToast(friendly);
        } else {
          // Only show a non-blocking notice when no cached data exists
          setCloudError(friendly);
        }
      } finally {
        if (mounted) setRefreshing(false);
      }
    })();

    return () => {
      mounted = false;
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshBlobUrls, syncAttempt]);

  const handleManualRefresh = useCallback(() => {
    if (refreshing) return;
    isManualRefreshRef.current = true;
    setCloudError(null);
    setSyncAttempt((n) => n + 1);
  }, [refreshing]);

  const handleLoadOlderPosts = useCallback(async () => {
    if (!channelState || loadingOlder || !hasMoreOlder) return;
    const sorted = [...channelState.posts].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
    );
    const oldest = sorted[0];
    if (!oldest) {
      setHasMoreOlder(false);
      return;
    }

    const scroller = feedScrollRef.current;
    const prevScrollHeight = scroller?.scrollHeight ?? 0;
    const prevScrollTop = scroller?.scrollTop ?? 0;

    setLoadingOlder(true);
    try {
      const page = await fetchOlderPostsPage(oldest.timestamp);
      const seenIds = new Set(channelState.posts.map((p) => p.id));
      const uniqueOlder = page.posts.filter((p) => !seenIds.has(p.id));
      const mergedPosts = [...uniqueOlder, ...channelState.posts];
      const nextState: ChannelState = { ...channelState, posts: mergedPosts };

      setChannelState(nextState);
      setHasMoreOlder(page.hasMoreOlder);
      await saveChannelState(nextState, {
        hasMoreOlder: page.hasMoreOlder,
        syncedAt: cacheSyncedAtRef.current || Date.now(),
      });

      // Preserve reading position when prepending older posts above the fold
      requestAnimationFrame(() => {
        if (scroller) {
          const delta = scroller.scrollHeight - prevScrollHeight;
          scroller.scrollTop = prevScrollTop + delta;
        }
      });

      if (uniqueOlder.length === 0 && !page.hasMoreOlder) {
        showToast('All posts loaded');
      }
    } catch (err) {
      showToast(formatFriendlyFirebaseError(err, 'visitor'));
    } finally {
      setLoadingOlder(false);
    }
  }, [channelState, hasMoreOlder, loadingOlder, showToast]);

  // Revoke object URLs strictly on full unmount so retries keep loaded media intact
  useEffect(() => {
    const urls = objectUrlsRef.current;
    return () => {
      for (const url of urls.values()) {
        URL.revokeObjectURL(url);
      }
      urls.clear();
    };
  }, []);

  // Listen to URL hash changes (#admin, #post-<id>), Ctrl+Shift+A / Cmd+Shift+A, and '/' quick search
  useEffect(() => {
    const onHashChange = () => {
      if (shouldOpenAdminFromUrl()) {
        setAdminOpen(true);
        return;
      }
      const hash = window.location.hash;
      if (hash.startsWith('#post-')) {
        const postId = hash.slice(6);
        const node = document.getElementById(`post-${postId}`);
        if (node) {
          node.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setHighlightedPostId(postId);
          window.setTimeout(() => {
            setHighlightedPostId((curr) => (curr === postId ? null : curr));
          }, 1500);
        }
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setAdminOpen(true);
        return;
      }

      if (adminOpen || lightboxState) return;

      const target = e.target as HTMLElement | null;
      const isTypingField =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable);

      if (e.key === '/' && !isTypingField) {
        e.preventDefault();
        setSearchOpen(true);
        requestAnimationFrame(() => searchInputRef.current?.focus());
      } else if (e.key === 'Escape') {
        if (infoDrawerOpen) {
          setInfoDrawerOpen(false);
        } else if (searchOpen) {
          setSearchOpen(false);
          setSearchQuery('');
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('hashchange', onHashChange);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [adminOpen, lightboxState, infoDrawerOpen, searchOpen]);

  // Focus search input when toggled open
  useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [searchOpen]);

  // Secret triple-tap / triple-click on channel header
  const handleHeaderSecretTap = () => {
    const now = Date.now();
    if (now - headerTapRef.current.lastTime > 700) {
      headerTapRef.current = { count: 1, lastTime: now };
    } else {
      const nextCount = headerTapRef.current.count + 1;
      headerTapRef.current = { count: nextCount, lastTime: now };
      if (nextCount >= 3) {
        headerTapRef.current = { count: 0, lastTime: 0 };
        setAdminOpen(true);
      }
    }
  };

  // Close admin cleanly and clear #admin / ?admin from URL
  const handleCloseAdmin = useCallback(() => {
    setAdminOpen(false);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      let changed = false;
      if (url.hash.toLowerCase().startsWith('#admin')) {
        url.hash = '';
        changed = true;
      }
      if (url.searchParams.has('admin')) {
        url.searchParams.delete('admin');
        changed = true;
      }
      if (changed) {
        window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      }
    }
  }, []);

  // Chronological order: oldest posts at top, newest posts at bottom (just like Telegram)
  const orderedPosts = useMemo(() => {
    if (!channelState) return [];
    return [...channelState.posts].sort(
      (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
    );
  }, [channelState]);

  const pinnedPost = useMemo(() => {
    const pinnedList = orderedPosts.filter((p) => p.pinned);
    return pinnedList.length > 0 ? pinnedList[pinnedList.length - 1] : null;
  }, [orderedPosts]);

  // Filtered view for All / Photos / Videos + Search
  const visiblePosts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return orderedPosts.filter((post) => {
      if (feedFilter === 'photos' && !post.media.some((m) => m.type === 'image')) {
        return false;
      }
      if (feedFilter === 'videos' && !post.media.some((m) => m.type === 'video')) {
        return false;
      }
      if (q) {
        const textMatch = post.text.toLowerCase().includes(q);
        const mediaMatch = post.media.some((m) => m.name.toLowerCase().includes(q));
        return textMatch || mediaMatch;
      }
      return true;
    });
  }, [orderedPosts, feedFilter, searchQuery]);

  // Auto-scroll to a shared #post-<id> link if present, otherwise to the latest post on open
  useEffect(() => {
    if (!channelState || hasAutoScrolledRef.current) return;
    hasAutoScrolledRef.current = true;
    requestAnimationFrame(() => {
      const hash = window.location.hash;
      if (hash.startsWith('#post-')) {
        const targetId = hash.slice(6);
        const targetNode = document.getElementById(`post-${targetId}`);
        if (targetNode) {
          targetNode.scrollIntoView({ behavior: 'auto', block: 'center' });
          setHighlightedPostId(targetId);
          window.setTimeout(() => {
            setHighlightedPostId((curr) => (curr === targetId ? null : curr));
          }, 1800);
          return;
        }
      }
      const scroller = feedScrollRef.current;
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
      }
    });
  }, [channelState]);

  // Track scroll position for floating navigation buttons
  const handleFeedScroll = () => {
    const el = feedScrollRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distFromBottom > 220);
    setShowScrollTop(el.scrollTop > 420 && distFromBottom <= 220);
  };

  const scrollToLatest = (smooth = true) => {
    const el = feedScrollRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  };

  const scrollToTop = () => {
    const el = feedScrollRef.current;
    if (!el) return;
    el.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const scrollToPinnedPost = () => {
    if (!pinnedPost) return;
    const isHiddenByFilter = !visiblePosts.some((p) => p.id === pinnedPost.id);
    if (isHiddenByFilter) {
      setFeedFilter('all');
      setSearchQuery('');
      setSearchOpen(false);
    }
    setInfoDrawerOpen(false);

    window.setTimeout(
      () => {
        const node = document.getElementById(`post-${pinnedPost.id}`);
        if (node) {
          node.scrollIntoView({ behavior: 'smooth', block: 'center' });
          setHighlightedPostId(pinnedPost.id);
          window.setTimeout(() => {
            setHighlightedPostId((curr) => (curr === pinnedPost.id ? null : curr));
          }, 1500);
        }
      },
      isHiddenByFilter ? 80 : 0,
    );
  };

  const handleShareChannel = async () => {
    if (!channelState) return;
    const shareUrl = sanitizeHref(channelState.channel.telegramUrl) !== '#'
      ? sanitizeHref(channelState.channel.telegramUrl)
      : window.location.href;
    const shareData = {
      title: channelState.channel.name,
      text: channelState.channel.description,
      url: shareUrl,
    };

    try {
      if (navigator.share) {
        await navigator.share(shareData);
        return;
      }
    } catch (err) {
      // User dismissed share sheet; avoid showing error
      if (err instanceof Error && err.name === 'AbortError') return;
    }

    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareCopied(true);
      showToast('Channel link copied');
      window.setTimeout(() => setShareCopied(false), 2000);
    } catch {
      // Fallback copy method for older browsers/iframes
      try {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setShareCopied(true);
        showToast('Channel link copied');
        window.setTimeout(() => setShareCopied(false), 2000);
      } catch {
        // Silently ignore if clipboard is blocked
      }
    }
  };

  // Persist changes made from Admin Dashboard & refresh blob URLs immediately
  const handlePersistState = useCallback(
    async (next: ChannelState) => {
      const now = Date.now();
      cacheSyncedAtRef.current = now;
      setChannelState(next);
      await saveChannelState(next, { hasMoreOlder, syncedAt: now });
      await refreshBlobUrls(next);
    },
    [hasMoreOlder, refreshBlobUrls],
  );

  // Allow visitors to add, remove, or change their reaction anytime (1 active reaction per post per visitor)
  // Updates optimistically locally and commits atomically to Firestore so all devices update in real time
  const handleSelectReaction = useCallback(
    async (postId: string, emoji: ReactionEmoji) => {
      if (!channelState || !channelState.settings.reactionsEnabled) return;

      const prevState = channelState;
      const prevVisitorMap = visitorReactions;
      const currentSelected = visitorReactions[postId] ?? [];
      const previousEmoji = currentSelected.length > 0 ? currentSelected[0] : null;
      const isRemoving = previousEmoji === emoji;

      const nextVisitorMap: VisitorReactionsMap = {
        ...visitorReactions,
        [postId]: isRemoving ? [] : [emoji],
      };
      setVisitorReactions(nextVisitorMap);
      saveVisitorReactions(nextVisitorMap);

      const nextPosts = channelState.posts.map((post) => {
        if (post.id !== postId) return post;
        const nextReactions = { ...post.reactions };

        if (previousEmoji) {
          const prevCount = Math.max(0, (nextReactions[previousEmoji] ?? 0) - 1);
          if (prevCount > 0) {
            nextReactions[previousEmoji] = prevCount;
          } else {
            delete nextReactions[previousEmoji];
          }
        }

        if (!isRemoving) {
          nextReactions[emoji] = (nextReactions[emoji] ?? 0) + 1;
        }

        return {
          ...post,
          reactions: nextReactions,
        };
      });

      const nextState: ChannelState = { ...channelState, posts: nextPosts };
      setChannelState(nextState);
      await saveChannelState(nextState, {
        hasMoreOlder,
        syncedAt: cacheSyncedAtRef.current || Date.now(),
      });

      try {
        await applyVisitorReactionCloud(postId, previousEmoji, emoji, isRemoving);
      } catch (err) {
        // Roll back optimistic change if server rejected it
        setChannelState(prevState);
        void saveChannelState(prevState, {
          hasMoreOlder,
          syncedAt: cacheSyncedAtRef.current || Date.now(),
        });
        setVisitorReactions(prevVisitorMap);
        saveVisitorReactions(prevVisitorMap);
        showToast(formatFriendlyFirebaseError(err, 'visitor'));
      }
    },
    [channelState, visitorReactions, hasMoreOlder, showToast],
  );

  // Sync document title dynamically with channel name
  useEffect(() => {
    if (channelState?.channel.name) {
      document.title = channelState.channel.name;
    }
  }, [channelState?.channel.name]);

  const renderAdminOverlay = () =>
    adminOpen ? (
      <AdminDashboard
        state={channelState ?? EMPTY_ADMIN_STATE}
        resolvedUrls={resolvedUrls}
        hasCloudChannelDoc={hasCloudChannelDoc}
        cloudSynced={cloudSynced}
        cloudError={cloudError}
        authUser={authUser}
        isAdminUser={isAdminUser}
        onStateChange={handlePersistState}
        onRefreshBlobUrls={refreshBlobUrls}
        onClose={handleCloseAdmin}
      />
    ) : null;

  if (!channelState) {
    if (cloudError) {
      return (
        <>
          <div className="h-[100dvh] w-full flex items-center justify-center bg-[var(--tg-bg)] p-6 text-center">
            <div
              className="w-full max-w-sm rounded-2xl bg-[var(--tg-surface)] border border-[var(--tg-border)] p-6 space-y-3"
              style={{ boxShadow: 'var(--tg-shadow-bubble)' }}
            >
              <h1
                onClick={handleHeaderSecretTap}
                className="font-display text-lg font-bold text-[var(--tg-text)] select-none"
              >
                Unable to load channel
              </h1>
              <p className="text-sm text-[var(--tg-text-secondary)] leading-relaxed">
                {cloudError}
              </p>
              <button
                type="button"
                onClick={() => {
                  resetMediaQuotaBackoff();
                  setCloudError(null);
                  setSyncAttempt((n) => n + 1);
                }}
                className="mt-2 h-11 px-6 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-sm font-semibold transition-colors cursor-pointer active:scale-[0.98]"
              >
                Try Again
              </button>
            </div>
          </div>
          {renderAdminOverlay()}
        </>
      );
    }

    return (
      <div
        className="h-[100dvh] w-full flex bg-[var(--tg-bg)] text-[var(--tg-text)] overflow-hidden pl-safe pr-safe"
        aria-busy="true"
        aria-label="Loading channel"
      >
        {/* Desktop Sidebar Skeleton */}
        <aside className="hidden lg:flex lg:w-[320px] xl:w-[360px] 2xl:w-[392px] shrink-0 flex-col bg-[var(--tg-surface)] border-r border-[var(--tg-border)] h-full p-7 items-center gap-4 pt-safe">
          <div className="w-28 h-28 rounded-full tg-shimmer" />
          <div className="h-5 w-40 rounded-lg tg-shimmer" />
          <div className="h-3.5 w-24 rounded-md tg-shimmer" />
          <div className="w-full h-11 rounded-xl tg-shimmer mt-2" />
          <div className="w-full border-t border-[var(--tg-border)] pt-5 mt-2 space-y-2.5">
            <div className="h-3 w-20 rounded tg-shimmer" />
            <div className="h-3.5 w-full rounded tg-shimmer" />
            <div className="h-3.5 w-5/6 rounded tg-shimmer" />
            <div className="h-3.5 w-2/3 rounded tg-shimmer" />
          </div>
        </aside>

        {/* Main Column Skeleton */}
        <div className="flex-1 flex flex-col min-w-0 h-full">
          <header className="h-14 sm:h-16 bg-[var(--tg-surface)] border-b border-[var(--tg-border)] px-3 sm:px-5 flex items-center justify-between gap-3 pt-safe shrink-0">
            <div className="flex items-center gap-3 min-w-0 flex-1">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full tg-shimmer shrink-0 lg:hidden" />
              <div className="space-y-1.5 min-w-0">
                <div className="h-4 w-32 rounded tg-shimmer" />
                <div className="h-3 w-20 rounded tg-shimmer" />
              </div>
            </div>
            <div className="w-9 h-9 rounded-full tg-shimmer shrink-0" />
          </header>

          <main className="flex-1 overflow-hidden tg-wallpaper">
            <div className="max-w-[780px] mx-auto px-3 sm:px-6 lg:px-8 pt-6 space-y-4">
              <div className="flex justify-center">
                <div className="h-6 w-24 rounded-full tg-shimmer opacity-70" />
              </div>
              <div className="w-full max-w-[460px] rounded-[16px] bg-[var(--tg-bubble)] border border-[var(--tg-bubble-border)] p-4 space-y-3">
                <div className="h-44 w-full rounded-xl tg-shimmer" />
                <div className="h-3.5 w-4/5 rounded tg-shimmer" />
                <div className="h-3.5 w-3/5 rounded tg-shimmer" />
              </div>
              <div className="w-full max-w-[380px] rounded-[16px] bg-[var(--tg-bubble)] border border-[var(--tg-bubble-border)] p-4 space-y-2.5">
                <div className="h-3.5 w-1/3 rounded tg-shimmer" />
                <div className="h-3.5 w-full rounded tg-shimmer" />
                <div className="h-3.5 w-2/3 rounded tg-shimmer" />
              </div>
            </div>
          </main>
        </div>
        {renderAdminOverlay()}
      </div>
    );
  }

  const { channel, settings } = channelState;
  const avatarMediaPending = Boolean(
    channel.avatarMediaId && !resolvedUrls[channel.avatarMediaId],
  );
  const avatarSrc = sanitizeMediaSrc(
    channel.avatarMediaId && resolvedUrls[channel.avatarMediaId]
      ? resolvedUrls[channel.avatarMediaId]
      : channel.avatarBlobKey && resolvedUrls[channel.avatarBlobKey]
      ? resolvedUrls[channel.avatarBlobKey]
      : channel.avatarSrc,
  );
  const telegramHref = sanitizeHref(channel.telegramUrl);

  const totalPhotos = orderedPosts.reduce(
    (sum, p) => sum + p.media.filter((m) => m.type === 'image').length,
    0,
  );
  const totalVideos = orderedPosts.reduce(
    (sum, p) => sum + p.media.filter((m) => m.type === 'video').length,
    0,
  );

  const pinnedPreviewText = pinnedPost
    ? pinnedPost.text.replace(/\s+/g, ' ').trim() ||
      (pinnedPost.media.length > 0
        ? `${pinnedPost.media.length} media attachment${pinnedPost.media.length === 1 ? '' : 's'}`
        : 'Pinned message')
    : '';

  const filterTabs: { id: FeedFilter; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: orderedPosts.length },
    { id: 'photos', label: 'Photos', count: orderedPosts.filter((p) => p.media.some((m) => m.type === 'image')).length },
    { id: 'videos', label: 'Videos', count: orderedPosts.filter((p) => p.media.some((m) => m.type === 'video')).length },
  ];

  const handleSelectFilter = (next: FeedFilter) => {
    setFeedFilter(next);
    setInfoDrawerOpen(false);
    requestAnimationFrame(() => {
      if (feedScrollRef.current) {
        feedScrollRef.current.scrollTo({
          top: next === 'all' ? feedScrollRef.current.scrollHeight : 0,
          behavior: 'smooth',
        });
      }
    });
  };

  // Shared sidebar/drawer info body for seamless parity across mobile sheet, tablet drawer, and desktop sidebar
  const renderChannelInfoContent = (compact = false) => (
    <>
      <div
        onClick={handleHeaderSecretTap}
        className={`${compact ? 'px-5 pt-2 pb-5' : 'p-7'} flex flex-col items-center text-center select-none`}
      >
        <div
          className={`${compact ? 'w-20 h-20 mb-3' : 'w-28 h-28 mb-4'} rounded-full overflow-hidden bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] shadow-sm shrink-0`}
        >
          {avatarSrc ? (
            <img
              src={avatarSrc}
              alt={channel.name}
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          ) : avatarMediaPending ? (
            <div className="w-full h-full tg-shimmer" aria-hidden="true" />
          ) : (
            <div className="w-full h-full flex items-center justify-center font-display font-bold text-3xl text-[var(--tg-accent)]">
              {channel.name.charAt(0).toUpperCase()}
            </div>
          )}
        </div>

        <h1 className="font-display text-xl font-bold text-[var(--tg-text)] flex items-center justify-center gap-1.5 leading-tight">
          <span>{channel.name}</span>
          {channel.verified && <VerifiedBadge className="w-[19px] h-[19px]" />}
        </h1>

        <p className="mt-1 text-sm text-[var(--tg-text-muted)] tabular-nums">
          {formatCount(channel.subscribers)} subscribers
        </p>
      </div>

      {/* Primary CTA + Share */}
      <div className={`${compact ? 'px-5 pb-4' : 'px-7 pb-6'} flex items-center gap-2`}>
        <a
          href={telegramHref}
          target="_blank"
          rel="noopener noreferrer"
          className="flex-1 h-11 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white font-semibold text-sm flex items-center justify-center gap-2 transition-colors active:scale-[0.99] whitespace-nowrap"
        >
          <Send className="w-4 h-4" />
          <span>Join Channel</span>
        </a>
        <button
          type="button"
          onClick={() => void handleShareChannel()}
          aria-label="Share channel"
          title="Share channel"
          className="w-11 h-11 rounded-xl border border-[var(--tg-border)] bg-[var(--tg-surface-subtle)] hover:bg-[var(--tg-accent-soft)] hover:text-[var(--tg-accent)] text-[var(--tg-text-secondary)] flex items-center justify-center transition-colors cursor-pointer shrink-0"
        >
          {shareCopied ? <Check className="w-4 h-4 text-[var(--tg-success)]" /> : <Share2 className="w-4 h-4" />}
        </button>
      </div>

      <div className={`${compact ? 'px-5 py-4' : 'px-7 py-5'} border-t border-[var(--tg-border)] space-y-5 flex-1 overflow-y-auto tg-scroll`}>
        <div>
          <p className="text-xs font-medium text-[var(--tg-text-muted)] mb-1.5">
            Description
          </p>
          <p className="text-sm leading-relaxed text-[var(--tg-text)]">
            {channel.description}
          </p>
        </div>

        {/* Interactive Feed Navigation Tabs */}
        <div>
          <p className="text-xs font-medium text-[var(--tg-text-muted)] mb-2">
            Browse Channel
          </p>
          <div className="grid grid-cols-3 gap-1 p-1 rounded-xl bg-[var(--tg-surface-subtle)]">
            {filterTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => handleSelectFilter(tab.id)}
                className={`h-9 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 ${
                  feedFilter === tab.id
                    ? 'bg-[var(--tg-surface)] text-[var(--tg-accent)] shadow-xs'
                    : 'text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)]'
                }`}
              >
                <span>{tab.label}</span>
                <span className="text-[10px] opacity-70 tabular-nums">{tab.count}</span>
              </button>
            ))}
          </div>
        </div>

        <div>
          <p className="text-xs font-medium text-[var(--tg-text-muted)] mb-1.5">
            Channel Media
          </p>
          <p className="text-sm text-[var(--tg-text-secondary)] tabular-nums">
            {orderedPosts.length} {orderedPosts.length === 1 ? 'post' : 'posts'}
            {totalPhotos > 0 && (
              <>
                {' '}
                <span aria-hidden="true">·</span> {totalPhotos}{' '}
                {totalPhotos === 1 ? 'photo' : 'photos'}
              </>
            )}
            {totalVideos > 0 && (
              <>
                {' '}
                <span aria-hidden="true">·</span> {totalVideos}{' '}
                {totalVideos === 1 ? 'video' : 'videos'}
              </>
            )}
          </p>
        </div>

        {pinnedPost && (
          <div>
            <p className="text-xs font-medium text-[var(--tg-text-muted)] mb-1.5">
              Pinned Message
            </p>
            <button
              type="button"
              onClick={scrollToPinnedPost}
              className="w-full text-left p-3 rounded-xl bg-[var(--tg-surface-subtle)] hover:bg-[var(--tg-accent-soft)] transition-colors cursor-pointer"
            >
              <p className="text-xs font-semibold text-[var(--tg-accent)] flex items-center gap-1 mb-0.5">
                <Pin className="w-3 h-3" /> Jump to pinned post
              </p>
              <p className="text-xs text-[var(--tg-text-secondary)] line-clamp-2">
                {pinnedPreviewText}
              </p>
            </button>
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className="h-[100dvh] w-full flex bg-[var(--tg-bg)] text-[var(--tg-text)] overflow-hidden pl-safe pr-safe">
      {/* Desktop / iPad Landscape Persistent Telegram Channel Sidebar */}
      <aside className="hidden lg:flex lg:w-[320px] xl:w-[360px] 2xl:w-[392px] shrink-0 flex-col bg-[var(--tg-surface)] border-r border-[var(--tg-border)] h-full pt-safe">
        {renderChannelInfoContent(false)}
      </aside>

      {/* Main Channel Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full relative">
        {/* Sticky Responsive Header */}
        <header className="sticky top-0 z-20 bg-[var(--tg-surface)]/95 backdrop-blur-md border-b border-[var(--tg-border)] pt-safe shrink-0">
          <div className="h-14 sm:h-16 px-3 sm:px-5 flex items-center justify-between gap-2 sm:gap-3">
            {/* Avatar + Name + Subscribers (triple-tap opens hidden admin) */}
            <div
              onClick={handleHeaderSecretTap}
              className="flex items-center gap-2.5 sm:gap-3 min-w-0 flex-1 select-none"
            >
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-full overflow-hidden bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] shrink-0 lg:hidden">
                {avatarSrc ? (
                  <img
                    src={avatarSrc}
                    alt={channel.name}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : avatarMediaPending ? (
                  <div className="w-full h-full tg-shimmer" aria-hidden="true" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center font-display font-bold text-base text-[var(--tg-accent)]">
                    {channel.name.charAt(0).toUpperCase()}
                  </div>
                )}
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="font-display text-[15px] sm:text-base font-bold text-[var(--tg-text)] truncate">
                    {channel.name}
                  </span>
                  {channel.verified && <VerifiedBadge className="w-4 h-4" />}
                </div>
                <p className="text-[11px] sm:text-xs text-[var(--tg-text-muted)] tabular-nums truncate">
                  {formatCount(channel.subscribers)} subscribers
                </p>
              </div>
            </div>

            {/* Header actions (ergonomic 40px–44px touch targets) */}
            <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleManualRefresh}
                disabled={refreshing}
                aria-label="Refresh posts"
                title="Refresh posts"
                className="w-10 h-10 rounded-full flex items-center justify-center text-[var(--tg-text-secondary)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer disabled:opacity-60"
              >
                <RefreshCw className={`w-[17px] h-[17px] ${refreshing ? 'animate-spin text-[var(--tg-accent)]' : ''}`} />
              </button>

              <button
                type="button"
                onClick={() => setSearchOpen((o) => !o)}
                aria-label="Search posts"
                aria-expanded={searchOpen}
                title="Search (/)"
                className={`w-10 h-10 rounded-full flex items-center justify-center transition-colors cursor-pointer ${
                  searchOpen || searchQuery
                    ? 'bg-[var(--tg-accent-soft)] text-[var(--tg-accent)]'
                    : 'text-[var(--tg-text-secondary)] hover:bg-[var(--tg-surface-subtle)]'
                }`}
              >
                <Search className="w-[18px] h-[18px]" />
              </button>

              <button
                type="button"
                onClick={() => void handleShareChannel()}
                aria-label="Share channel"
                title={shareCopied ? 'Link copied' : 'Share channel'}
                className="hidden sm:flex w-10 h-10 rounded-full items-center justify-center text-[var(--tg-text-secondary)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer"
              >
                {shareCopied ? (
                  <Check className="w-[18px] h-[18px] text-[var(--tg-success)]" />
                ) : (
                  <Share2 className="w-[18px] h-[18px]" />
                )}
              </button>

              <button
                type="button"
                onClick={() => setInfoDrawerOpen(true)}
                aria-label="Channel info"
                aria-expanded={infoDrawerOpen}
                className="lg:hidden w-10 h-10 rounded-full flex items-center justify-center text-[var(--tg-text-secondary)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer"
              >
                <Info className="w-5 h-5" />
              </button>

              <a
                href={telegramHref}
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Join Channel"
                className="h-9 min-w-[36px] px-2.5 sm:px-4 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap shrink-0 active:scale-[0.98]"
              >
                <Send className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Join Channel</span>
              </a>
            </div>
          </div>

          {/* Collapsible In-Channel Search Bar */}
          {searchOpen && (
            <div className="px-3 sm:px-5 py-2 border-t border-[var(--tg-border)] bg-[var(--tg-surface)] flex items-center gap-2 animate-fade-slide-up">
              <div className="relative flex-1 flex items-center">
                <Search className="w-4 h-4 text-[var(--tg-text-muted)] absolute left-3 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="search"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search posts or media…"
                  className="w-full h-10 sm:h-9 pl-9 pr-8 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] text-base sm:text-sm text-[var(--tg-text)] placeholder:text-[var(--tg-text-muted)] focus:outline-none focus:ring-2 focus:ring-[var(--tg-accent)]"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label="Clear search"
                    className="absolute right-2 p-1 text-[var(--tg-text-muted)] hover:text-[var(--tg-text)] cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              {searchQuery && (
                <span className="text-xs text-[var(--tg-text-muted)] tabular-nums whitespace-nowrap shrink-0">
                  {visiblePosts.length} found
                </span>
              )}
              <button
                type="button"
                onClick={() => {
                  setSearchOpen(false);
                  setSearchQuery('');
                }}
                className="h-9 px-2.5 text-xs font-medium text-[var(--tg-accent)] hover:bg-[var(--tg-accent-soft)] rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                Done
              </button>
            </div>
          )}

          {/* Compact Filter Indicator Bar on Mobile/Tablet when filtered */}
          {feedFilter !== 'all' && (
            <div className="lg:hidden px-3 sm:px-5 py-1.5 border-t border-[var(--tg-border)] bg-[var(--tg-surface-subtle)] flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--tg-text-secondary)]">
                Showing <strong className="text-[var(--tg-text)]">{feedFilter}</strong> ({visiblePosts.length})
              </span>
              <button
                type="button"
                onClick={() => handleSelectFilter('all')}
                className="text-[var(--tg-accent)] font-semibold hover:underline cursor-pointer"
              >
                Show all
              </button>
            </div>
          )}

          {/* Sticky Pinned Message Banner */}
          {pinnedPost && (
            <button
              type="button"
              onClick={scrollToPinnedPost}
              className="w-full px-3 sm:px-5 py-1.5 sm:py-2 border-t border-[var(--tg-border)] bg-[var(--tg-surface)] hover:bg-[var(--tg-surface-subtle)] transition-colors flex items-center gap-2.5 text-left cursor-pointer"
              aria-label="Scroll to pinned message"
            >
              <div className="w-7 h-7 rounded-lg bg-[var(--tg-accent-soft)] text-[var(--tg-accent)] flex items-center justify-center shrink-0">
                <Pin className="w-3.5 h-3.5" />
              </div>
              <div className="min-w-0 flex-1">
                <p className="text-[11px] font-semibold text-[var(--tg-accent)] leading-tight">
                  Pinned Message
                </p>
                <p className="text-xs text-[var(--tg-text-secondary)] truncate leading-snug">
                  {pinnedPreviewText}
                </p>
              </div>
            </button>
          )}
          {/* Subtle cached-mode banner if live sync paused while returning visitor keeps browsing */}
          {cloudError && !cloudSynced && (
            <div className="px-3 sm:px-5 py-1.5 border-t border-[var(--tg-border)] bg-[var(--tg-surface-subtle)] flex items-center justify-between gap-2 text-xs text-[var(--tg-text-secondary)]">
              <span className="truncate">{cloudError}</span>
              <button
                type="button"
                onClick={() => {
                  resetMediaQuotaBackoff();
                  setCloudError(null);
                  setSyncAttempt((n) => n + 1);
                }}
                className="text-[var(--tg-accent)] font-semibold hover:underline whitespace-nowrap shrink-0 cursor-pointer"
              >
                Retry
              </button>
            </div>
          )}
        </header>

        {/* Scrollable Chronological Feed */}
        <main
          ref={feedScrollRef}
          onScroll={handleFeedScroll}
          className="flex-1 overflow-y-auto tg-scroll tg-wallpaper"
        >
          <div className="max-w-[780px] mx-auto px-3 sm:px-6 lg:px-8 pt-4 sm:pt-5 pb-6 space-y-3">
            {/* Quick Mobile / Tablet Browse Switcher */}
            <div className="lg:hidden flex items-center justify-center gap-1 p-1 rounded-xl bg-[var(--tg-surface)]/85 backdrop-blur-sm border border-[var(--tg-bubble-border)] w-full max-w-[340px] mx-auto mb-2">
              {filterTabs.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleSelectFilter(tab.id)}
                  className={`flex-1 h-8 px-2 rounded-lg text-xs font-semibold transition-all cursor-pointer whitespace-nowrap flex items-center justify-center gap-1 ${
                    feedFilter === tab.id
                      ? 'bg-[var(--tg-accent)] text-white'
                      : 'text-[var(--tg-text-secondary)] hover:text-[var(--tg-text)]'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className="text-[10px] opacity-80 tabular-nums">{tab.count}</span>
                </button>
              ))}
            </div>

            {/* On-demand pagination: load older posts only when requested */}
            {hasMoreOlder && feedFilter === 'all' && !searchQuery.trim() && (
              <div className="flex justify-center pt-1 pb-2">
                <button
                  type="button"
                  onClick={() => void handleLoadOlderPosts()}
                  disabled={loadingOlder}
                  className="h-9 px-4 rounded-full bg-[var(--tg-surface)]/95 hover:bg-[var(--tg-accent-soft)] border border-[var(--tg-bubble-border)] text-xs font-semibold text-[var(--tg-accent)] transition-colors cursor-pointer disabled:opacity-60 inline-flex items-center gap-2 shadow-xs"
                >
                  {loadingOlder ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                      <span>Loading older posts…</span>
                    </>
                  ) : (
                    <span>Load older posts</span>
                  )}
                </button>
              </div>
            )}

            {visiblePosts.length === 0 ? (
              <div className="py-16 text-center px-4">
                <div className="inline-block rounded-2xl bg-[var(--tg-bubble)] px-6 py-5 border border-[var(--tg-bubble-border)] max-w-sm">
                  <p className="font-display text-base font-semibold text-[var(--tg-text)]">
                    {searchQuery || feedFilter !== 'all'
                      ? 'No matching posts'
                      : 'No posts yet'}
                  </p>
                  <p className="text-sm text-[var(--tg-text-muted)] mt-1">
                    {searchQuery || feedFilter !== 'all'
                      ? 'Try clearing your search or switching back to all posts.'
                      : `Check back soon for new updates from ${channel.name}.`}
                  </p>
                  {(searchQuery || feedFilter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setSearchOpen(false);
                        setFeedFilter('all');
                      }}
                      className="mt-3 h-9 px-4 rounded-xl bg-[var(--tg-accent-soft)] text-[var(--tg-accent)] text-xs font-semibold cursor-pointer hover:bg-[var(--tg-accent-soft-hover)] transition-colors"
                    >
                      Show all posts
                    </button>
                  )}
                </div>
              </div>
            ) : (
              visiblePosts.map((post, idx) => {
                const dateKey = getDateKey(post.timestamp);
                const prevDateKey = idx > 0 ? getDateKey(visiblePosts[idx - 1].timestamp) : null;
                const showDateDivider = dateKey !== prevDateKey;

                return (
                  <Fragment key={post.id}>
                    {showDateDivider && (
                      <div className="flex justify-center py-2 sticky top-2 z-10 pointer-events-none">
                        <span className="px-3 py-1 rounded-full text-xs font-medium bg-[var(--tg-divider-bg)] text-[var(--tg-divider-text)] backdrop-blur-sm">
                          {formatDateDivider(post.timestamp)}
                        </span>
                      </div>
                    )}
                    <div className="flex justify-start pl-1.5 sm:pl-2 animate-fade-slide-up">
                      <PostBubble
                        post={post}
                        channelName={channel.name}
                        resolvedUrls={resolvedUrls}
                        reactionsEnabled={settings.reactionsEnabled}
                        visitorSelected={visitorReactions[post.id] ?? []}
                        isHighlighted={highlightedPostId === post.id}
                        onSelectReaction={(id, emoji) => void handleSelectReaction(id, emoji)}
                        onOpenMedia={(targetPost, mediaIdx) => {
                          const targetItem = targetPost.media[mediaIdx];
                          if (targetItem) void requestMediaItem(targetItem);
                          setLightboxState({ post: targetPost, index: mediaIdx });
                        }}
                        onRequestMedia={requestMediaItem}
                        onSharePost={(targetPost) => setSharingPost(targetPost)}
                      />
                    </div>
                  </Fragment>
                );
              })
            )}

            <div ref={bottomAnchorRef} className="h-1" />
          </div>
        </main>

        {/* Floating Scroll to Latest / Top Navigation Button */}
        {(showScrollBottom || showScrollTop) && (
          <button
            type="button"
            onClick={() => (showScrollBottom ? scrollToLatest(true) : scrollToTop())}
            aria-label={showScrollBottom ? 'Scroll to latest post' : 'Scroll to top'}
            title={showScrollBottom ? 'Jump to latest' : 'Back to top'}
            className="fixed lg:absolute right-3.5 sm:right-6 bottom-[74px] z-20 w-11 h-11 rounded-full bg-[var(--tg-surface-elevated)] border border-[var(--tg-border)] text-[var(--tg-text-secondary)] hover:text-[var(--tg-accent)] flex items-center justify-center transition-all cursor-pointer animate-pop-in active:scale-95"
            style={{ boxShadow: 'var(--tg-shadow-pop)' }}
          >
            {showScrollBottom ? (
              <ChevronDown className="w-5 h-5" />
            ) : (
              <ArrowUp className="w-5 h-5" />
            )}
          </button>
        )}

        {/* Compact Sticky Bottom Join Channel Bar */}
        <footer className="sticky bottom-0 z-20 bg-[var(--tg-surface)]/95 backdrop-blur-md border-t border-[var(--tg-border)] px-3 sm:px-5 pt-2 pb-safe shrink-0">
          <div className="max-w-[780px] mx-auto">
            <a
              href={telegramHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full h-10 sm:h-11 rounded-xl bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white font-display font-semibold text-sm flex items-center justify-center gap-2 transition-colors active:scale-[0.99]"
            >
              <Send className="w-4 h-4" />
              <span className="truncate">Join {channel.name}</span>
            </a>
          </div>
        </footer>
      </div>

      {/* Responsive Channel Info Bottom Sheet (Phones) / Slide-Over Drawer (Tablets) */}
      {infoDrawerOpen && (
        <div
          className="fixed inset-0 z-40 lg:hidden bg-black/50 backdrop-blur-xs flex items-end md:items-stretch md:justify-start animate-fade-in"
          onClick={(e) => {
            if (e.target === e.currentTarget) setInfoDrawerOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-label="Channel information"
        >
          <div
            className="w-full md:w-[360px] max-h-[85dvh] md:max-h-full rounded-t-3xl md:rounded-t-none md:rounded-r-2xl bg-[var(--tg-surface)] border-t md:border-t-0 md:border-r border-[var(--tg-border)] flex flex-col overflow-hidden pb-safe md:pt-safe animate-sheet-up md:animate-drawer-left"
            style={{ boxShadow: 'var(--tg-shadow-pop)' }}
          >
            {/* Mobile Drag Handle */}
            <div className="md:hidden pt-3 pb-1 flex justify-center shrink-0">
              <span className="w-10 h-1.5 rounded-full bg-[var(--tg-border)]" />
            </div>
            {/* Close button */}
            <div className="flex justify-end px-3 pt-1 md:pt-3 shrink-0">
              <button
                type="button"
                onClick={() => setInfoDrawerOpen(false)}
                aria-label="Close channel info"
                className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--tg-text-muted)] hover:text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderChannelInfoContent(true)}
          </div>
        </div>
      )}

      {/* Full-Screen Swipe-Enabled Image / Video Viewer */}
      {lightboxState && (
        <Lightbox
          items={lightboxState.post.media}
          index={lightboxState.index}
          resolvedUrls={resolvedUrls}
          onClose={() => setLightboxState(null)}
          onChangeIndex={(nextIndex) => {
            const nextItem = lightboxState.post.media[nextIndex];
            if (nextItem) void requestMediaItem(nextItem);
            setLightboxState((curr) => (curr ? { ...curr, index: nextIndex } : null));
          }}
        />
      )}

      {/* Post Share Sheet (Telegram, WhatsApp, X, Facebook, Copy Link, Native Share) */}
      {sharingPost && (
        <ShareSheet
          post={sharingPost}
          channelName={channel.name}
          onClose={() => setSharingPost(null)}
        />
      )}

      {/* Subtle floating confirmation toast (positioned cleanly clear of scroll button) */}
      {toastText && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed left-1/2 z-[70] px-4 py-2 rounded-full bg-[#17212B]/92 dark:bg-[#243447]/95 text-white text-xs font-medium backdrop-blur-md whitespace-nowrap animate-toast-in pointer-events-none transition-[bottom] duration-150 ${
            showScrollBottom || showScrollTop ? 'bottom-[130px]' : 'bottom-[74px]'
          }`}
          style={{ boxShadow: 'var(--tg-shadow-pop)' }}
        >
          {toastText}
        </div>
      )}

      {/* Hidden Password-Protected Admin Dashboard (no public button or link anywhere) */}
      {renderAdminOverlay()}
    </div>
  );
}
