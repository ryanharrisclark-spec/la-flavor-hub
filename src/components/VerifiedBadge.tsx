interface VerifiedBadgeProps {
  className?: string;
}

export function VerifiedBadge({ className = 'w-4 h-4' }: VerifiedBadgeProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      className={`${className} shrink-0`}
      aria-label="Verified channel"
      role="img"
    >
      <path
        d="M12 1.75l2.53 1.94 3.16-.31 1.15 2.97 2.86 1.38-.52 3.13L22.75 13.5l-1.94 2.53.31 3.16-2.97 1.15-1.38 2.86-3.13-.52L11 24.25l-2.53-1.94-3.16.31-1.15-2.97-2.86-1.38.52-3.13L.25 11.5l1.94-2.53-.31-3.16 2.97-1.15 1.38-2.86 3.13.52L12 1.75z"
        fill="var(--tg-accent)"
        transform="translate(0.5 -1) scale(0.95)"
      />
      <path
        d="M8.4 12.2l2.35 2.35 4.85-5.1"
        stroke="#FFFFFF"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
