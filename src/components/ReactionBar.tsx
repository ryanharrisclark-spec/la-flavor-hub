import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ALLOWED_REACTIONS,
  type ReactionCounts,
  type ReactionEmoji,
} from '../types/channel';
import { formatCount } from '../lib/formatters';

interface ReactionBarProps {
  postId: string;
  reactions: ReactionCounts;
  visitorSelected: ReactionEmoji[];
  enabled: boolean;
  onSelectReaction: (postId: string, emoji: ReactionEmoji) => void;
}

interface PickerPosition {
  top: number;
  left: number;
  ready: boolean;
}

export function ReactionBar({
  postId,
  reactions,
  visitorSelected,
  enabled,
  onSelectReaction,
}: ReactionBarProps) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pos, setPos] = useState<PickerPosition>({ top: 0, left: 0, ready: false });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);

  const chosenEmoji = visitorSelected.length > 0 ? visitorSelected[0] : null;

  // Clamp picker strictly inside visible viewport (even on 320px phones, split-screen, or full desktop)
  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current;
    const picker = pickerRef.current;
    if (!trigger || !picker) return;

    const vw = window.visualViewport?.width ?? window.innerWidth;
    const vh = window.visualViewport?.height ?? window.innerHeight;
    const offsetLeft = window.visualViewport?.offsetLeft ?? 0;
    const offsetTop = window.visualViewport?.offsetTop ?? 0;
    const margin = 12;

    const triggerRect = trigger.getBoundingClientRect();
    const pickerRect = picker.getBoundingClientRect();
    const pw = Math.min(pickerRect.width, vw - margin * 2);
    const ph = Math.min(pickerRect.height, vh - margin * 2);

    // Prefer opening above trigger; flip below if insufficient space above
    const spaceAbove = triggerRect.top - (offsetTop + margin);
    const spaceBelow = offsetTop + vh - margin - triggerRect.bottom;
    let top: number;
    if (spaceAbove >= ph + 8) {
      top = triggerRect.top - ph - 8;
    } else if (spaceBelow >= ph + 8) {
      top = triggerRect.bottom + 8;
    } else {
      // Short landscape screens: center vertically safely inside viewport
      top = offsetTop + Math.max(margin, (vh - ph) / 2);
    }

    // Center roughly over trigger horizontally, then clamp strictly within viewport edges
    let left = triggerRect.left + triggerRect.width / 2 - pw / 2;
    const minLeft = offsetLeft + margin;
    const maxLeft = offsetLeft + vw - margin - pw;
    left = Math.min(Math.max(left, minLeft), Math.max(minLeft, maxLeft));

    const minTop = offsetTop + margin;
    const maxTop = offsetTop + vh - margin - ph;
    top = Math.min(Math.max(top, minTop), Math.max(minTop, maxTop));

    setPos({ top: Math.round(top), left: Math.round(left), ready: true });
  }, []);

  useLayoutEffect(() => {
    if (!pickerOpen) {
      setPos((p) => (p.ready ? { ...p, ready: false } : p));
      return;
    }
    updatePosition();
    const raf = requestAnimationFrame(updatePosition);
    return () => cancelAnimationFrame(raf);
  }, [pickerOpen, updatePosition]);

  useEffect(() => {
    if (!pickerOpen) return;

    const handleOutside = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target)) return;
      if (pickerRef.current?.contains(target)) return;
      setPickerOpen(false);
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickerOpen(false);
    };
    const handleScrollOrResize = () => {
      setPickerOpen(false);
    };

    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside, { passive: true });
    document.addEventListener('keydown', handleKey);
    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('orientationchange', handleScrollOrResize);
    // Close cleanly if user scrolls the feed so picker never floats orphaned
    window.addEventListener('scroll', handleScrollOrResize, true);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('orientationchange', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
    };
  }, [pickerOpen]);

  if (!enabled) return null;

  const activeReactions = ALLOWED_REACTIONS.filter((emoji) => {
    const count = reactions[emoji] ?? 0;
    return count > 0 || emoji === chosenEmoji;
  });

  const handleSelect = (emoji: ReactionEmoji) => {
    onSelectReaction(postId, emoji);
    setPickerOpen(false);
  };

  return (
    <div className="relative flex flex-wrap items-center gap-1.5 mt-2.5">
      {activeReactions.map((emoji) => {
        const count = reactions[emoji] ?? 0;
        const selectedByMe = emoji === chosenEmoji;
        return (
          <button
            key={emoji}
            type="button"
            onClick={() => handleSelect(emoji)}
            aria-pressed={selectedByMe}
            title={selectedByMe ? 'Tap to remove reaction' : 'Tap to react'}
            aria-label={
              selectedByMe
                ? `${emoji} ${count} reactions (selected — tap to remove)`
                : `React with ${emoji}, currently ${count}`
            }
            className={`inline-flex items-center gap-1.5 h-8 sm:h-7 px-2.5 rounded-full text-xs font-medium transition-all duration-150 cursor-pointer active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] ${
              selectedByMe
                ? 'bg-[var(--tg-accent)] text-white shadow-xs hover:bg-[var(--tg-accent-hover)]'
                : 'bg-[var(--tg-accent-soft)] text-[var(--tg-accent)] hover:bg-[var(--tg-accent-soft-hover)]'
            }`}
          >
            <span className="text-[14px] leading-none" aria-hidden="true">
              {emoji}
            </span>
            <span className="tabular-nums font-semibold leading-none">
              {formatCount(count)}
            </span>
          </button>
        );
      })}

      {/* Simple uncolored smile icon (☺︎) always available to add, change, or remove reaction */}
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setPickerOpen((o) => !o)}
        aria-expanded={pickerOpen}
        aria-haspopup="menu"
        aria-label={chosenEmoji ? 'Change or remove reaction' : 'Add reaction'}
        className={`inline-flex items-center justify-center w-8 h-8 sm:w-7 sm:h-7 rounded-full transition-colors cursor-pointer text-[17px] leading-none select-none focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)] ${
          pickerOpen
            ? 'bg-[var(--tg-surface-subtle)] text-[var(--tg-text)]'
            : 'text-[var(--tg-text-muted)] hover:text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)]'
        }`}
        title={chosenEmoji ? 'Change reaction' : 'React'}
      >
        <span aria-hidden="true">☺︎</span>
      </button>

      {/* Portal-mounted, viewport-clamped reaction picker (never overflows any screen size) */}
      {pickerOpen &&
        createPortal(
          <div
            ref={pickerRef}
            role="menu"
            aria-label="Choose a reaction"
            className={`fixed z-[60] p-1.5 rounded-2xl bg-[var(--tg-surface-elevated)]/98 backdrop-blur-md border border-[var(--tg-border)] max-w-[calc(100vw-24px)] max-h-[calc(100dvh-24px)] overflow-y-auto no-scrollbar ${
              pos.ready ? 'animate-pop-in opacity-100' : 'opacity-0 pointer-events-none'
            }`}
            style={{
              top: `${pos.top}px`,
              left: `${pos.left}px`,
              boxShadow: 'var(--tg-shadow-pop)',
            }}
          >
            <div className="grid grid-cols-6 sm:flex sm:flex-wrap items-center justify-items-center gap-0.5 sm:gap-1">
              {ALLOWED_REACTIONS.map((emoji) => {
                const selected = emoji === chosenEmoji;
                return (
                  <button
                    key={emoji}
                    type="button"
                    role="menuitem"
                    onClick={() => handleSelect(emoji)}
                    aria-label={
                      selected
                        ? `Remove ${emoji} reaction`
                        : chosenEmoji
                        ? `Change reaction to ${emoji}`
                        : `React with ${emoji}`
                    }
                    className={`w-10 h-10 sm:w-9 sm:h-9 rounded-xl flex items-center justify-center text-[21px] sm:text-[20px] leading-none transition-all duration-150 cursor-pointer active:scale-90 ${
                      selected
                        ? 'bg-[var(--tg-accent-soft)] ring-2 ring-[var(--tg-accent)] scale-105'
                        : 'hover:bg-[var(--tg-surface-subtle)] hover:scale-115'
                    }`}
                  >
                    {emoji}
                  </button>
                );
              })}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}
