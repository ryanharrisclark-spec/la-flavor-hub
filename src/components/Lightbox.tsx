import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { MediaItem } from '../types/channel';
import { sanitizeMediaSrc } from '../lib/formatters';

interface LightboxProps {
  items: MediaItem[];
  index: number;
  resolvedUrls: Record<string, string>;
  onClose: () => void;
  onChangeIndex: (nextIndex: number) => void;
}

export function Lightbox({
  items,
  index,
  resolvedUrls,
  onClose,
  onChangeIndex,
}: LightboxProps) {
  const [zoomed, setZoomed] = useState(false);
  const [dragOffsetX, setDragOffsetX] = useState(0);
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const activeThumbRef = useRef<HTMLButtonElement>(null);

  const current = items[index];
  const rawSrc = current
    ? current.mediaId && resolvedUrls[current.mediaId]
      ? resolvedUrls[current.mediaId]
      : current.blobKey && resolvedUrls[current.blobKey]
      ? resolvedUrls[current.blobKey]
      : current.src
    : '';
  const src = sanitizeMediaSrc(rawSrc);

  useEffect(() => {
    setZoomed(false);
    setDragOffsetX(0);
    setDragOffsetY(0);
    activeThumbRef.current?.scrollIntoView({
      behavior: 'smooth',
      inline: 'center',
      block: 'nearest',
    });
  }, [index]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && items.length > 1) {
        onChangeIndex((index - 1 + items.length) % items.length);
      } else if (e.key === 'ArrowRight' && items.length > 1) {
        onChangeIndex((index + 1) % items.length);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = prevOverflow;
    };
  }, [index, items.length, onChangeIndex, onClose]);

  if (!current) return null;

  const hasMultiple = items.length > 1;

  // Smooth native touch gestures: swipe left/right to navigate, swipe down to close
  const handleTouchStart = (e: React.TouchEvent) => {
    if (zoomed || e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
      time: Date.now(),
    };
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (!touchStartRef.current || zoomed || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - touchStartRef.current.x;
    const dy = e.touches[0].clientY - touchStartRef.current.y;
    if (Math.abs(dx) > Math.abs(dy) && hasMultiple) {
      setDragOffsetX(dx * 0.45);
      setDragOffsetY(0);
    } else if (dy > 0) {
      setDragOffsetY(dy * 0.55);
      setDragOffsetX(0);
    }
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || zoomed) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    const dt = Math.max(1, Date.now() - touchStartRef.current.time);
    touchStartRef.current = null;

    setDragOffsetX(0);
    setDragOffsetY(0);

    // Swipe down to dismiss
    if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.4) {
      onClose();
      return;
    }

    // Swipe left/right to browse album
    const velocity = Math.abs(dx) / dt;
    if (hasMultiple && (Math.abs(dx) > 60 || (velocity > 0.45 && Math.abs(dx) > 25))) {
      if (dx < 0) {
        onChangeIndex((index + 1) % items.length);
      } else {
        onChangeIndex((index - 1 + items.length) % items.length);
      }
    }
  };

  const stageOpacity = dragOffsetY > 0 ? Math.max(0.45, 1 - dragOffsetY / 320) : 1;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/94 backdrop-blur-sm flex flex-col animate-fade-in pl-safe pr-safe"
      style={{ opacity: stageOpacity }}
      role="dialog"
      aria-modal="true"
      aria-label="Media viewer"
    >
      {/* Top bar with safe-area padding for notched iPhones */}
      <div className="flex items-center justify-between px-3 sm:px-5 pt-safe min-h-[56px] py-2 text-white shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <span className="text-sm font-medium tabular-nums whitespace-nowrap">
            {index + 1} / {items.length}
          </span>
          {current.name && (
            <span className="text-sm text-white/70 truncate hidden sm:inline">
              {current.name}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {current.type === 'image' && (
            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              className="w-11 h-11 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
              aria-label={zoomed ? 'Zoom out' : 'Zoom in'}
            >
              {zoomed ? <ZoomOut className="w-5 h-5" /> : <ZoomIn className="w-5 h-5" />}
            </button>
          )}
          {src && (
            <a
              href={src}
              download={current.name || `la-flavor-hub-${index + 1}`}
              className="w-11 h-11 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/10 transition-colors"
              aria-label="Download media"
            >
              <Download className="w-5 h-5" />
            </a>
          )}
          <button
            type="button"
            onClick={onClose}
            className="w-11 h-11 rounded-full flex items-center justify-center text-white/85 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            aria-label="Close viewer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Center media stage with touch swipe */}
      <div
        className="relative flex-1 flex items-center justify-center overflow-auto px-3 sm:px-6 pb-4 select-none"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        {hasMultiple && (
          <button
            type="button"
            onClick={() => onChangeIndex((index - 1 + items.length) % items.length)}
            className="hidden sm:flex fixed left-4 lg:left-6 top-1/2 -translate-y-1/2 z-10 w-12 h-12 rounded-full bg-black/55 hover:bg-black/80 text-white items-center justify-center transition-colors cursor-pointer"
            aria-label="Previous media"
          >
            <ChevronLeft className="w-6 h-6" />
          </button>
        )}

        <div
          className="flex items-center justify-center max-h-full max-w-full transition-transform duration-150 ease-out"
          style={{
            transform:
              dragOffsetX || dragOffsetY
                ? `translate3d(${dragOffsetX}px, ${dragOffsetY}px, 0)`
                : undefined,
          }}
        >
          {!src ? (
            <div className="flex flex-col items-center gap-3 text-white/75 py-16">
              <div className="w-9 h-9 rounded-full border-2 border-white/80 border-t-transparent animate-spin" />
              <span className="text-sm font-medium">Loading media…</span>
            </div>
          ) : current.type === 'video' ? (
            <video
              key={current.id}
              src={src}
              controls
              autoPlay
              playsInline
              className="max-h-[75dvh] max-w-full rounded-lg shadow-2xl"
            />
          ) : (
            <img
              key={current.id}
              src={src}
              alt={current.name || 'La Flavor Hub photo'}
              referrerPolicy="no-referrer"
              onClick={() => setZoomed((z) => !z)}
              draggable={false}
              className={`rounded-lg shadow-2xl transition-transform duration-200 ease-out select-none ${
                zoomed
                  ? 'scale-150 cursor-zoom-out max-w-none max-h-none'
                  : 'max-h-[76dvh] max-w-full object-contain cursor-zoom-in'
              }`}
            />
          )}
        </div>

        {hasMultiple && (
          <button
            type="button"
            onClick={() => onChangeIndex((index + 1) % items.length)}
            className="hidden sm:flex fixed right-4 lg:right-6 top-1/2 -translate-y-1/2 z-10 w-12 h-12 rounded-full bg-black/55 hover:bg-black/80 text-white items-center justify-center transition-colors cursor-pointer"
            aria-label="Next media"
          >
            <ChevronRight className="w-6 h-6" />
          </button>
        )}
      </div>

      {/* Bottom thumbnail strip for albums */}
      {hasMultiple && (
        <div className="flex items-center justify-center gap-2 px-4 pb-safe overflow-x-auto no-scrollbar shrink-0">
          {items.map((item, i) => {
            const thumbSrc = sanitizeMediaSrc(
              item.mediaId && resolvedUrls[item.mediaId]
                ? resolvedUrls[item.mediaId]
                : item.blobKey && resolvedUrls[item.blobKey]
                ? resolvedUrls[item.blobKey]
                : item.src,
            );
            return (
              <button
                key={item.id}
                ref={i === index ? activeThumbRef : undefined}
                type="button"
                onClick={() => onChangeIndex(i)}
                aria-label={`Jump to media ${i + 1}`}
                className={`w-12 h-12 rounded-lg overflow-hidden shrink-0 border-2 transition-all cursor-pointer ${
                  i === index
                    ? 'border-[var(--tg-accent)] opacity-100 scale-105'
                    : 'border-transparent opacity-55 hover:opacity-85'
                }`}
              >
                {item.type === 'video' ? (
                  <video src={thumbSrc} className="w-full h-full object-cover" muted playsInline />
                ) : (
                  <img
                    src={thumbSrc}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
