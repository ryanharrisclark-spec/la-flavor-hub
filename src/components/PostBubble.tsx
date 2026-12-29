import { Eye, Pin, Share2 } from 'lucide-react';
import type { MediaItem, Post, ReactionEmoji } from '../types/channel';
import { formatCount, formatTime12h, sanitizeHref } from '../lib/formatters';
import { MediaGrid } from './MediaGrid';
import { ReactionBar } from './ReactionBar';

interface PostBubbleProps {
  post: Post;
  channelName: string;
  resolvedUrls: Record<string, string>;
  reactionsEnabled: boolean;
  visitorSelected: ReactionEmoji[];
  isHighlighted: boolean;
  onSelectReaction: (postId: string, emoji: ReactionEmoji) => void;
  onOpenMedia: (post: Post, index: number) => void;
  onRequestMedia?: (item: MediaItem) => void;
  onSharePost: (post: Post) => void;
}

const URL_REGEX = /(https?:\/\/[^\s<]+)/gi;

function renderLinkedText(text: string) {
  const lines = text.split('\n');
  return lines.map((line, lineIdx) => {
    const parts = line.split(URL_REGEX);
    return (
      <span key={lineIdx}>
        {parts.map((part, partIdx) => {
          if (/^https?:\/\//i.test(part)) {
            const safe = sanitizeHref(part);
            return (
              <a
                key={partIdx}
                href={safe}
                target="_blank"
                rel="noopener noreferrer"
                className="text-[var(--tg-accent)] hover:underline break-all"
              >
                {part}
              </a>
            );
          }
          return part;
        })}
        {lineIdx < lines.length - 1 && <br />}
      </span>
    );
  });
}

export function PostBubble({
  post,
  channelName,
  resolvedUrls,
  reactionsEnabled,
  visitorSelected,
  isHighlighted,
  onSelectReaction,
  onOpenMedia,
  onRequestMedia,
  onSharePost,
}: PostBubbleProps) {
  const hasMedia = post.media && post.media.length > 0;
  const hasText = post.text.trim().length > 0;

  return (
    <article
      id={`post-${post.id}`}
      className={`relative w-full min-w-0 max-w-[560px] rounded-[16px] bg-[var(--tg-bubble)] text-[var(--tg-text)] tg-bubble-tail transition-shadow duration-200 ${
        isHighlighted ? 'animate-pin-pulse' : ''
      }`}
      style={{
        boxShadow: 'var(--tg-shadow-bubble)',
        border: '1px solid var(--tg-bubble-border)',
      }}
    >
      {/* Media Collage */}
      {hasMedia && (
        <MediaGrid
          items={post.media}
          resolvedUrls={resolvedUrls}
          onOpenViewer={(idx) => onOpenMedia(post, idx)}
          onRequestMedia={onRequestMedia}
        />
      )}

      {/* Body content */}
      <div className="px-3.5 sm:px-4 pt-2.5 pb-2.5">
        {/* Quiet channel sender line on text-first posts */}
        {!hasMedia && (
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="font-display text-[13px] font-semibold text-[var(--tg-accent)]">
              {channelName}
            </span>
            {post.pinned && (
              <span className="inline-flex items-center gap-1 text-[11px] text-[var(--tg-text-muted)]">
                <Pin className="w-3 h-3" />
                Pinned
              </span>
            )}
          </div>
        )}

        {hasMedia && post.pinned && (
          <div className="flex items-center gap-1 text-[11px] text-[var(--tg-text-muted)] mb-1">
            <Pin className="w-3 h-3" />
            <span>Pinned message</span>
          </div>
        )}

        {hasText && (
          <div className="text-[15px] leading-[1.54] text-[var(--tg-text)] whitespace-normal break-words">
            {renderLinkedText(post.text)}
          </div>
        )}

        {/* Reactions + Footer metadata row */}
        <div className="flex flex-col gap-1">
          <ReactionBar
            postId={post.id}
            reactions={post.reactions}
            visitorSelected={visitorSelected}
            enabled={reactionsEnabled}
            onSelectReaction={onSelectReaction}
          />

          {/* Share action + Views & 12-hour AM/PM timestamp (never shows any Edited label) */}
          <div className="flex items-center justify-between gap-2 pt-1.5 text-[12px] text-[var(--tg-text-muted)] select-none">
            <button
              type="button"
              onClick={() => onSharePost(post)}
              aria-label="Share this post"
              className="inline-flex items-center gap-1.5 h-8 sm:h-7 -ml-1.5 px-2.5 rounded-lg text-[var(--tg-text-muted)] hover:text-[var(--tg-accent)] hover:bg-[var(--tg-accent-soft)] transition-colors cursor-pointer active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tg-accent)]"
            >
              <Share2 className="w-3.5 h-3.5" aria-hidden="true" />
              <span className="text-[12px] font-medium">Share</span>
            </button>

            <div className="flex items-center gap-2.5">
              <span
                className="inline-flex items-center gap-1 tabular-nums"
                aria-label={`${post.views} views`}
              >
                <Eye className="w-3.5 h-3.5 opacity-80" aria-hidden="true" />
                {formatCount(post.views)}
              </span>
              <time dateTime={post.timestamp} className="tabular-nums whitespace-nowrap">
                {formatTime12h(post.timestamp)}
              </time>
            </div>
          </div>
        </div>
      </div>
    </article>
  );
}
