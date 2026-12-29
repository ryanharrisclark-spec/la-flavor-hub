import { useEffect, useRef, useState } from 'react';
import { Film, ImageOff, Loader2, Maximize2, Play } from 'lucide-react';
import type { MediaItem } from '../types/channel';
import { sanitizeMediaSrc } from '../lib/formatters';

interface MediaGridProps {
  items: MediaItem[];
  resolvedUrls: Record<string, string>;
  onOpenViewer: (index: number) => void;
  onRequestMedia?: (item: MediaItem) => void;
}

function getItemSrc(item: MediaItem, resolvedUrls: Record<string, string>): string {
  if (item.mediaId && resolvedUrls[item.mediaId]) {
    return sanitizeMediaSrc(resolvedUrls[item.mediaId]);
  }
  if (item.blobKey && resolvedUrls[item.blobKey]) {
    return sanitizeMediaSrc(resolvedUrls[item.blobKey]);
  }
  return sanitizeMediaSrc(item.src);
}

interface TileProps {
  item: MediaItem;
  src: string;
  aspectClass: string;
  onClick: () => void;
  onRequestMedia?: (item: MediaItem) => void;
  roundedClass?: string;
}

function MediaTile({
  item,
  src,
  aspectClass,
  onClick,
  onRequestMedia,
  roundedClass = '',
}: TileProps) {
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [requestingVideo, setRequestingVideo] = useState(false);
  const pendingRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFailed(false);
    setLoaded(false);
    setRequestingVideo(false);
  }, [src]);

  // Cloud or local media blob still downloading — render sleek shimmer and lazily request images when near viewport.
  // Videos wait for an explicit tap so scrolling past large chunked videos doesn't burn Firestore read units.
  const isPending = !src && Boolean(item.mediaId || item.blobKey);

  useEffect(() => {
    if (!isPending || !onRequestMedia || item.type === 'video') return;
    const node = pendingRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') {
      onRequestMedia(item);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          onRequestMedia(item);
          observer.disconnect();
        }
      },
      { rootMargin: '200px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [isPending, item, onRequestMedia]);

  if (isPending) {
    if (item.type === 'video') {
      return (
        <button
          type="button"
          onClick={() => {
            if (!onRequestMedia || requestingVideo) return;
            setRequestingVideo(true);
            onRequestMedia(item);
            window.setTimeout(() => setRequestingVideo(false), 12000);
          }}
          className={`relative w-full overflow-hidden bg-[#121B24] hover:bg-[#17232F] transition-colors ${aspectClass} ${roundedClass} flex flex-col items-center justify-center gap-2 text-white cursor-pointer group focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]`}
          aria-label={`Load video ${item.name || ''}`}
        >
          <div className="w-12 h-12 rounded-full bg-white/15 group-hover:bg-[var(--tg-accent)]/90 transition-colors flex items-center justify-center backdrop-blur-xs">
            {requestingVideo ? (
              <Loader2 className="w-5 h-5 animate-spin" />
            ) : (
              <Play className="w-5 h-5 ml-0.5 fill-current" />
            )}
          </div>
          <span className="text-xs font-medium text-white/85 px-3 truncate max-w-full">
            {requestingVideo ? 'Loading video…' : item.name || 'Tap to load video'}
          </span>
        </button>
      );
    }

    return (
      <div
        ref={pendingRef}
        className={`relative w-full overflow-hidden tg-shimmer ${aspectClass} ${roundedClass} flex items-center justify-center`}
        aria-label={`Loading ${item.type}`}
      />
    );
  }

  if (!src || failed) {
    return (
      <div
        className={`relative w-full overflow-hidden bg-[var(--tg-surface-subtle)] ${aspectClass} ${roundedClass} flex flex-col items-center justify-center gap-1.5 text-[var(--tg-text-muted)]`}
      >
        {item.type === 'video' ? (
          <Film className="w-6 h-6 opacity-60" />
        ) : (
          <ImageOff className="w-6 h-6 opacity-60" />
        )}
        <span className="text-xs px-3 text-center truncate max-w-full">
          {item.name || 'Media unavailable'}
        </span>
      </div>
    );
  }

  if (item.type === 'video') {
    return (
      <div
        className={`relative w-full overflow-hidden bg-black ${aspectClass} ${roundedClass} group`}
      >
        <video
          src={src}
          controls
          playsInline
          preload="none"
          className="w-full h-full object-cover"
          onError={() => setFailed(true)}
        />
        <button
          type="button"
          onClick={onClick}
          aria-label={`Open ${item.name || 'video'} full screen`}
          className="absolute top-2 right-2 w-9 h-9 rounded-full bg-black/55 text-white flex items-center justify-center opacity-90 hover:opacity-100 hover:bg-black/75 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
        >
          <Maximize2 className="w-4 h-4" />
        </button>
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onClick}
      className={`relative block w-full overflow-hidden bg-[var(--tg-surface-subtle)] ${aspectClass} ${roundedClass} group cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]`}
      aria-label={`View ${item.name || 'photo'} full screen`}
    >
      {!loaded && <div className="absolute inset-0 tg-shimmer" aria-hidden="true" />}
      <img
        src={src}
        alt={item.name || 'La Flavor Hub media'}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
        className={`w-full h-full object-cover transition-all duration-300 ease-out group-hover:scale-[1.02] ${
          loaded ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </button>
  );
}

/**
 * Telegram-style adaptive photo/video collage grid supporting unlimited media items.
 * Never truncates or limits posts to 2 files.
 */
export function MediaGrid({
  items,
  resolvedUrls,
  onOpenViewer,
  onRequestMedia,
}: MediaGridProps) {
  if (!items || items.length === 0) return null;

  const count = items.length;

  // Single media item: full width natural framing
  if (count === 1) {
    const item = items[0];
    const src = getItemSrc(item, resolvedUrls);
    return (
      <div className="overflow-hidden rounded-t-[15px]">
        <MediaTile
          item={item}
          src={src}
          aspectClass={item.type === 'video' ? 'aspect-video' : 'max-h-[460px] aspect-[4/3]'}
          onClick={() => onOpenViewer(0)}
          onRequestMedia={onRequestMedia}
        />
      </div>
    );
  }

  // Two items: clean side-by-side split
  if (count === 2) {
    return (
      <div className="grid grid-cols-2 gap-[2px] overflow-hidden rounded-t-[15px]">
        {items.map((item, idx) => (
          <MediaTile
            key={item.id}
            item={item}
            src={getItemSrc(item, resolvedUrls)}
            aspectClass="aspect-[4/4]"
            onClick={() => onOpenViewer(idx)}
            onRequestMedia={onRequestMedia}
          />
        ))}
      </div>
    );
  }

  // Three items: classic Telegram asymmetric album (1 large left, 2 stacked right)
  if (count === 3) {
    return (
      <div className="grid grid-cols-2 grid-rows-2 gap-[2px] overflow-hidden rounded-t-[15px] h-[300px] sm:h-[360px]">
        <div className="row-span-2 h-full">
          <MediaTile
            item={items[0]}
            src={getItemSrc(items[0], resolvedUrls)}
            aspectClass="h-full"
            onClick={() => onOpenViewer(0)}
            onRequestMedia={onRequestMedia}
          />
        </div>
        <MediaTile
          item={items[1]}
          src={getItemSrc(items[1], resolvedUrls)}
          aspectClass="h-full"
          onClick={() => onOpenViewer(1)}
          onRequestMedia={onRequestMedia}
        />
        <MediaTile
          item={items[2]}
          src={getItemSrc(items[2], resolvedUrls)}
          aspectClass="h-full"
          onClick={() => onOpenViewer(2)}
          onRequestMedia={onRequestMedia}
        />
      </div>
    );
  }

  // Four items: crisp Telegram 2x2 album grid
  if (count === 4) {
    return (
      <div className="grid grid-cols-2 gap-[2px] overflow-hidden rounded-t-[15px]">
        {items.map((item, idx) => (
          <MediaTile
            key={item.id}
            item={item}
            src={getItemSrc(item, resolvedUrls)}
            aspectClass="aspect-[4/3]"
            onClick={() => onOpenViewer(idx)}
            onRequestMedia={onRequestMedia}
          />
        ))}
      </div>
    );
  }

  // Five or more items: show ALL media items in balanced Telegram multi-row collage (no cap!)
  const rows: { startIdx: number; items: MediaItem[]; cols: number }[] = [];
  let cursor = 0;

  // Lead row of 2 for cinematic Telegram rhythm
  rows.push({ startIdx: 0, items: items.slice(0, 2), cols: 2 });
  cursor = 2;

  while (cursor < count) {
    const remaining = count - cursor;
    if (remaining === 4) {
      rows.push({ startIdx: cursor, items: items.slice(cursor, cursor + 2), cols: 2 });
      cursor += 2;
    } else if (remaining >= 3) {
      rows.push({ startIdx: cursor, items: items.slice(cursor, cursor + 3), cols: 3 });
      cursor += 3;
    } else if (remaining === 2) {
      rows.push({ startIdx: cursor, items: items.slice(cursor, cursor + 2), cols: 2 });
      cursor += 2;
    } else {
      rows.push({ startIdx: cursor, items: items.slice(cursor, cursor + 1), cols: 1 });
      cursor += 1;
    }
  }

  return (
    <div className="flex flex-col gap-[2px] overflow-hidden rounded-t-[14px]">
      {rows.map((row) => (
        <div
          key={row.startIdx}
          className={`grid gap-[2px] ${
            row.cols === 1
              ? 'grid-cols-1'
              : row.cols === 2
              ? 'grid-cols-2'
              : 'grid-cols-3'
          }`}
        >
          {row.items.map((item, offset) => {
            const globalIdx = row.startIdx + offset;
            return (
              <MediaTile
                key={item.id}
                item={item}
                src={getItemSrc(item, resolvedUrls)}
                aspectClass={
                  row.cols === 1
                    ? 'aspect-[16/9]'
                    : row.cols === 2
                    ? 'aspect-[4/3]'
                    : 'aspect-square'
                }
                onClick={() => onOpenViewer(globalIdx)}
                onRequestMedia={onRequestMedia}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}
