export function formatTime12h(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '12:00 PM';
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function formatDateDivider(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Today';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';

  const sameYear = d.getFullYear() === now.getFullYear();
  return d.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  });
}

export function getDateKey(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'unknown';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

export function formatCount(num: number): string {
  const n = Math.max(0, Math.floor(num || 0));
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (n >= 10_000) return `${(n / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return n.toLocaleString('en-US');
}

export function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (v: number) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

export function fromDatetimeLocalValue(val: string): string {
  if (!val) return new Date().toISOString();
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return new Date().toISOString();
  return d.toISOString();
}

export function formatFullDateTime12h(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

export function sanitizeHref(url: string): string {
  const trimmed = (url || '').trim();
  if (!trimmed) return '#';
  if (trimmed.startsWith('/')) return trimmed;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    // Allow shorthand t.me links or domain links
    if (/^t\.me\//i.test(trimmed)) {
      return `https://${trimmed}`;
    }
  }
  return '#';
}

export function sanitizeMediaSrc(src: string): string {
  const trimmed = (src || '').trim();
  if (!trimmed) return '';
  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('data:video/')
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

export function createId(prefix = 'id'): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  jpe: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  heic: 'image/heic',
  heif: 'image/heif',
  jfif: 'image/jpeg',
  tif: 'image/tiff',
  tiff: 'image/tiff',
};

const VIDEO_EXTENSIONS: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  ogv: 'video/ogg',
  ogg: 'video/ogg',
  '3gp': 'video/3gpp',
  '3g2': 'video/3gpp2',
  mpeg: 'video/mpeg',
  mpg: 'video/mpeg',
};

export function detectMediaFileInfo(
  file: File,
): { type: 'image' | 'video'; mimeType: string } | null {
  const rawMime = (file.type || '').toLowerCase().trim();
  if (rawMime.startsWith('image/')) {
    return { type: 'image', mimeType: rawMime };
  }
  if (rawMime.startsWith('video/')) {
    return { type: 'video', mimeType: rawMime };
  }

  // Fallback by file extension (handles empty MIME types from iOS/Android/Finder)
  const parts = (file.name || '').toLowerCase().split('.');
  const ext = parts.length > 1 ? parts[parts.length - 1] : '';
  if (ext && IMAGE_EXTENSIONS[ext]) {
    return { type: 'image', mimeType: IMAGE_EXTENSIONS[ext] };
  }
  if (ext && VIDEO_EXTENSIONS[ext]) {
    return { type: 'video', mimeType: VIDEO_EXTENSIONS[ext] };
  }

  return null;
}

function encodeCanvasBestFormat(
  canvas: HTMLCanvasElement,
  quality: number,
  preferAlpha: boolean,
): { dataUrl: string; mimeType: string } {
  // Prefer WebP (~30-45% smaller at identical visual sharpness on phones & desktop)
  try {
    const webp = canvas.toDataURL('image/webp', quality);
    if (webp.startsWith('data:image/webp')) {
      return { dataUrl: webp, mimeType: 'image/webp' };
    }
  } catch {
    // Browser lacks WebP canvas encoder; fall through to PNG/JPEG
  }
  if (preferAlpha) {
    return { dataUrl: canvas.toDataURL('image/png'), mimeType: 'image/png' };
  }
  return { dataUrl: canvas.toDataURL('image/jpeg', quality), mimeType: 'image/jpeg' };
}

/**
 * Generates a crisp, compact square-friendly data URL for channel avatars so
 * profile pictures always display instantly and consume minimal bandwidth.
 */
export function createAvatarDataUrl(file: File, mimeType: string): Promise<string | null> {
  return new Promise((resolve) => {
    // Preserve small animated GIFs directly
    if (mimeType === 'image/gif' && file.size <= 300_000) {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(file);
      return;
    }

    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSize = 256;
        const scale = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
        const width = Math.max(1, Math.round((img.width || maxSize) * scale));
        const height = Math.max(1, Math.round((img.height || maxSize) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objUrl);
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, width, height);
        URL.revokeObjectURL(objUrl);
        const encoded = encodeCanvasBestFormat(canvas, 0.84, mimeType === 'image/png');
        resolve(encoded.dataUrl.startsWith('data:image/') ? encoded.dataUrl : null);
      } catch {
        URL.revokeObjectURL(objUrl);
        resolve(null);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve(null);
    };
    img.src = objUrl;
  });
}

/**
 * Resizes and compresses any image into crisp WebP (with JPEG fallback) so it loads
 * almost instantaneously on slow mobile networks while keeping free database reads low.
 * Preserves small animated GIFs directly when they already fit.
 */
export function compressImageForCloud(
  file: Blob,
  mimeType: string,
  opts?: { maxDimension?: number; maxChars?: number },
): Promise<{ dataUrl: string; mimeType: string }> {
  const maxDimension = opts?.maxDimension ?? 1080;
  const maxChars = opts?.maxChars ?? 220_000;

  return new Promise((resolve, reject) => {
    const readAsDataUrl = (blob: Blob) =>
      new Promise<string>((res, rej) => {
        const reader = new FileReader();
        reader.onload = () => res(String(reader.result || ''));
        reader.onerror = () => rej(reader.error || new Error('Could not read image.'));
        reader.readAsDataURL(blob);
      });

    // Keep animated GIFs intact if small enough
    if (mimeType === 'image/gif' && file.size <= Math.floor(maxChars * 0.72)) {
      readAsDataUrl(file)
        .then((dataUrl) => resolve({ dataUrl, mimeType: 'image/gif' }))
        .catch(reject);
      return;
    }

    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const attempts = [
          { dim: maxDimension, q: 0.8 },
          { dim: Math.min(maxDimension, 960), q: 0.74 },
          { dim: Math.min(maxDimension, 840), q: 0.68 },
          { dim: Math.min(maxDimension, 720), q: 0.6 },
          { dim: Math.min(maxDimension, 600), q: 0.52 },
          { dim: Math.min(maxDimension, 480), q: 0.46 },
        ];

        for (const attempt of attempts) {
          const scale = Math.min(1, attempt.dim / Math.max(img.width || 1, img.height || 1));
          const width = Math.max(1, Math.round((img.width || attempt.dim) * scale));
          const height = Math.max(1, Math.round((img.height || attempt.dim) * scale));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            URL.revokeObjectURL(objUrl);
            reject(new Error('Could not process image on this device.'));
            return;
          }
          // Fill white behind transparent images when converting to non-alpha formats
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, width, height);
          ctx.drawImage(img, 0, 0, width, height);

          const encoded = encodeCanvasBestFormat(canvas, attempt.q, false);
          if (encoded.dataUrl.length <= maxChars) {
            URL.revokeObjectURL(objUrl);
            resolve(encoded);
            return;
          }
        }

        // Last resort compact output
        const finalScale = Math.min(1, 420 / Math.max(img.width || 1, img.height || 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((img.width || 420) * finalScale));
        canvas.height = Math.max(1, Math.round((img.height || 420) * finalScale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          URL.revokeObjectURL(objUrl);
          reject(new Error('Could not compress image.'));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const encoded = encodeCanvasBestFormat(canvas, 0.42, false);
        URL.revokeObjectURL(objUrl);
        if (encoded.dataUrl.length <= 600_000) {
          resolve(encoded);
        } else {
          reject(new Error('Image is still too large after compression.'));
        }
      } catch (err) {
        URL.revokeObjectURL(objUrl);
        reject(err instanceof Error ? err : new Error('Could not process image.'));
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      reject(new Error('Could not decode this image file.'));
    };
    img.src = objUrl;
  });
}
