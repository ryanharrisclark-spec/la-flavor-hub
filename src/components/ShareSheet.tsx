import { useEffect, useState } from 'react';
import { Check, Copy, Link2, Share2, X } from 'lucide-react';
import type { Post } from '../types/channel';
import { formatFullDateTime12h } from '../lib/formatters';

interface ShareSheetProps {
  post: Post;
  channelName: string;
  onClose: () => void;
}

function buildPostShareUrl(postId: string): string {
  if (typeof window === 'undefined') return '';
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = `post-${postId}`;
  return url.toString();
}

export function ShareSheet({ post, channelName, onClose }: ShareSheetProps) {
  const [copied, setCopied] = useState(false);

  const shareUrl = buildPostShareUrl(post.id);
  const rawSnippet = post.text.replace(/\s+/g, ' ').trim();
  const excerpt = rawSnippet
    ? rawSnippet.length > 160
      ? `${rawSnippet.slice(0, 157)}…`
      : rawSnippet
    : `Check out this post on ${channelName}`;
  const shareText = `${channelName}: ${excerpt}`;
  const fullTextWithUrl = `${shareText}\n${shareUrl}`;

  const encodedUrl = encodeURIComponent(shareUrl);
  const encodedText = encodeURIComponent(shareText);
  const encodedFull = encodeURIComponent(fullTextWithUrl);

  const supportsNativeShare =
    typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2200);
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = shareUrl;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setCopied(true);
        window.setTimeout(() => setCopied(false), 2200);
      } catch {
        // Ignore clipboard errors
      }
    }
  };

  const handleNativeShare = async () => {
    try {
      await navigator.share({
        title: channelName,
        text: shareText,
        url: shareUrl,
      });
      onClose();
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') return;
      void handleCopyLink();
    }
  };

  const platforms = [
    {
      name: 'Telegram',
      href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`,
      bg: 'bg-[#229ED9]',
      icon: (
        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" aria-hidden="true">
          <path d="M21.93 4.24c.3-.99-.55-1.69-1.4-1.36L2.95 9.66c-.89.35-.86 1.63.04 1.93l4.53 1.48 1.74 5.5c.26.82 1.32 1.03 1.88.37l2.53-2.99 4.78 3.53c.72.53 1.74.14 1.93-.74l2.55-14.5zM9.2 13.02l8.18-5.13c.26-.16.53.19.31.4l-6.64 6.13-.26 3.09-1.59-4.49z" />
        </svg>
      ),
    },
    {
      name: 'WhatsApp',
      href: `https://wa.me/?text=${encodedFull}`,
      bg: 'bg-[#25D366]',
      icon: (
        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" aria-hidden="true">
          <path d="M12.04 2C6.58 2 2.13 6.45 2.13 11.91c0 1.75.46 3.45 1.32 4.95L2 22l5.25-1.38a9.87 9.87 0 004.79 1.22h.01c5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.83 9.83 0 0012.04 2zm5.8 14.12c-.24.68-1.41 1.31-1.95 1.39-.5.08-1.13.11-1.82-.11-.42-.13-.96-.31-1.65-.61-2.91-1.26-4.8-4.22-4.95-4.42-.14-.2-1.18-1.57-1.18-3 0-1.42.75-2.12 1.02-2.41.27-.29.58-.36.78-.36h.56c.18 0 .42-.07.66.5.24.58.82 2 .89 2.15.07.15.12.32.02.51-.09.2-.14.32-.29.49-.15.17-.31.38-.44.51-.15.15-.3.3-.13.6.17.29.76 1.25 1.63 2.02 1.12 1 2.06 1.31 2.35 1.46.29.15.46.12.63-.07.17-.2.73-.85.92-1.14.2-.29.39-.24.66-.15.27.1 1.7.8 1.99.95.29.14.48.22.55.34.07.12.07.69-.17 1.37z" />
        </svg>
      ),
    },
    {
      name: 'X',
      href: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`,
      bg: 'bg-[#111827] dark:bg-[#2C3E50]',
      icon: (
        <svg viewBox="0 0 24 24" className="w-4 h-4 fill-white" aria-hidden="true">
          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
        </svg>
      ),
    },
    {
      name: 'Facebook',
      href: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`,
      bg: 'bg-[#1877F2]',
      icon: (
        <svg viewBox="0 0 24 24" className="w-5 h-5 fill-white" aria-hidden="true">
          <path d="M22 12c0-5.52-4.48-10-10-10S2 6.48 2 12c0 4.99 3.66 9.12 8.44 9.88v-6.99H7.9v-2.89h2.54V9.8c0-2.5 1.49-3.89 3.77-3.89 1.09 0 2.23.2 2.23.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56v1.87h2.78l-.44 2.89h-2.34v6.99C18.34 21.12 22 16.99 22 12z" />
        </svg>
      ),
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label="Share post"
    >
      <div
        className="w-full sm:max-w-md rounded-t-3xl sm:rounded-2xl bg-[var(--tg-surface)] border-t sm:border border-[var(--tg-border)] overflow-hidden pb-safe animate-sheet-up sm:animate-pop-in"
        style={{ boxShadow: 'var(--tg-shadow-pop)' }}
      >
        {/* Mobile grab handle */}
        <div className="sm:hidden pt-3 pb-1 flex justify-center">
          <span className="w-10 h-1.5 rounded-full bg-[var(--tg-border)]" />
        </div>

        {/* Header */}
        <div className="px-5 py-3 flex items-center justify-between border-b border-[var(--tg-border)]">
          <h2 className="font-display text-base font-semibold text-[var(--tg-text)]">
            Share Post
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close share menu"
            className="w-9 h-9 rounded-full flex items-center justify-center text-[var(--tg-text-muted)] hover:text-[var(--tg-text)] hover:bg-[var(--tg-surface-subtle)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Post preview */}
        <div className="px-5 pt-4 pb-3">
          <div className="p-3 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)]">
            <div className="flex items-center justify-between gap-2 text-xs text-[var(--tg-text-muted)] mb-1">
              <span className="font-semibold text-[var(--tg-accent)] truncate">
                {channelName}
              </span>
              <span className="tabular-nums whitespace-nowrap">
                {formatFullDateTime12h(post.timestamp)}
              </span>
            </div>
            <p className="text-xs leading-relaxed text-[var(--tg-text-secondary)] line-clamp-2">
              {excerpt}
            </p>
          </div>
        </div>

        {/* Social platforms grid */}
        <div className="px-5 py-2 grid grid-cols-4 gap-3">
          {platforms.map((p) => (
            <a
              key={p.name}
              href={p.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onClose}
              className="flex flex-col items-center gap-1.5 py-2 rounded-xl hover:bg-[var(--tg-surface-subtle)] transition-colors"
            >
              <span
                className={`w-12 h-12 rounded-2xl ${p.bg} flex items-center justify-center shadow-xs transition-transform active:scale-95`}
              >
                {p.icon}
              </span>
              <span className="text-xs font-medium text-[var(--tg-text-secondary)] whitespace-nowrap">
                {p.name}
              </span>
            </a>
          ))}
        </div>

        {/* Copy link + More Apps */}
        <div className="px-5 pt-2 pb-5 space-y-2.5">
          <div className="flex items-center gap-2">
            <div className="flex-1 min-w-0 h-11 px-3 rounded-xl bg-[var(--tg-surface-subtle)] border border-[var(--tg-border)] flex items-center gap-2 text-xs text-[var(--tg-text-muted)]">
              <Link2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{shareUrl}</span>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className={`h-11 px-4 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                copied
                  ? 'bg-[var(--tg-success)] text-white'
                  : 'bg-[var(--tg-accent)] hover:bg-[var(--tg-accent-hover)] text-white'
              }`}
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy Link'}</span>
            </button>
          </div>

          {supportsNativeShare && (
            <button
              type="button"
              onClick={() => void handleNativeShare()}
              className="w-full h-11 rounded-xl border border-[var(--tg-border)] hover:bg-[var(--tg-surface-subtle)] text-sm font-medium text-[var(--tg-text)] inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <Share2 className="w-4 h-4 text-[var(--tg-accent)]" />
              <span>More sharing options</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
