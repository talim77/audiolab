/**
 * Social Video Downloader Service (YouTube & Instagram)
 * Supports:
 * - Instant URL detection & platform parsing (YouTube Videos/Shorts, Instagram Reels/Posts)
 * - Instant client-side YouTube preview via official YouTube oEmbed API (zero backend needed)
 * - Full metadata, format/quality list, and streaming MP4/MP3 download via VocalCut FastAPI backend (yt-dlp)
 */

export type SocialPlatform = 'youtube' | 'instagram';
export type SocialContentType = 'video' | 'short' | 'reel' | 'post';

export interface ParsedSocialLink {
  platform: SocialPlatform;
  contentType: SocialContentType;
  id: string;
  normalizedUrl: string;
}

export interface VideoFormatOption {
  height: number;
  label: string;
  ext: string;
  filesize_bytes: number | null;
  has_audio: boolean;
}

export interface AudioFormatOption {
  bitrate: number;
  label: string;
  ext: 'mp3' | 'm4a';
  filesize_bytes: number | null;
}

export interface SocialVideoInfo {
  platform: SocialPlatform;
  contentType: SocialContentType;
  id: string;
  url: string;
  title: string;
  uploader: string;
  thumbnail: string;
  duration: number;
  view_count: number | null;
  upload_date: string | null;
  preview_url: string | null;
  ffmpeg_available: boolean;
  video_formats: VideoFormatOption[];
  audio_formats: AudioFormatOption[];
  source: 'backend' | 'oembed' | 'parsed';
}

export interface DownloaderHealth {
  online: boolean;
  ytDlpAvailable: boolean;
  ffmpegAvailable: boolean;
  service?: string;
}

export interface DownloadRequestOptions {
  url: string;
  mode: 'video' | 'audio';
  height?: number;
  audio_format?: 'mp3' | 'm4a';
  bitrate?: number;
}

export const DEFAULT_DOWNLOADER_URL = 'http://localhost:7860';
const STORAGE_KEY = 'vocalcut_downloader_url';

const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'music.youtube.com',
  'youtu.be'
]);

const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com'
]);

function isBlockedMetadataHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return (
    host === '169.254.169.254' ||
    host === 'metadata.google.internal' ||
    host === '0.0.0.0' ||
    /^169\.254\.\d+\.\d+$/.test(host)
  );
}

export function isValidDownloaderServerUrl(rawUrl: string): boolean {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (isBlockedMetadataHost(host)) return false;
    if (parsed.protocol === 'https:') return true;
    if (parsed.protocol === 'http:') {
      return host === 'localhost' || host === '127.0.0.1';
    }
    return false;
  } catch {
    return false;
  }
}

export function getDefaultDownloaderUrl(): string {
  if (typeof window !== 'undefined') {
    const host = window.location.hostname.toLowerCase();
    const isLocal = host === 'localhost' || host === '127.0.0.1';
    if (isLocal && window.location.pathname.startsWith('/audio')) {
      return `${window.location.origin}/audio`;
    }
  }
  return DEFAULT_DOWNLOADER_URL;
}

export function getSavedDownloaderUrl(): string {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && isValidDownloaderServerUrl(stored)) {
      return stored.replace(/\/+$/, '');
    }
  } catch {
    // ignore storage errors
  }
  return getDefaultDownloaderUrl();
}

export function saveDownloaderUrl(url: string): string {
  const clean = url.trim().replace(/\/+$/, '');
  try {
    if (isValidDownloaderServerUrl(clean)) {
      localStorage.setItem(STORAGE_KEY, clean);
    }
  } catch {
    // ignore storage errors
  }
  return clean;
}

/**
 * Parses and validates a pasted YouTube or Instagram URL.
 * Returns null if the string is not a recognized YouTube/Instagram media link.
 */
export function detectSocialVideo(rawInput: string): ParsedSocialLink | null {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return null;

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    if (/^(www\.|m\.|music\.)?(youtube\.com|youtu\.be|instagram\.com)\//i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const pathParts = parsed.pathname.split('/').filter(Boolean);

  // YouTube parsing
  if (YOUTUBE_HOSTS.has(host)) {
    if (host === 'youtu.be' && pathParts[0]) {
      const id = pathParts[0];
      if (/^[a-zA-Z0-9_-]{6,15}$/.test(id)) {
        return {
          platform: 'youtube',
          contentType: 'video',
          id,
          normalizedUrl: `https://www.youtube.com/watch?v=${id}`
        };
      }
      return null;
    }

    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{6,15}$/.test(vParam)) {
      return {
        platform: 'youtube',
        contentType: 'video',
        id: vParam,
        normalizedUrl: `https://www.youtube.com/watch?v=${vParam}`
      };
    }

    if ((pathParts[0] === 'shorts' || pathParts[0] === 'embed' || pathParts[0] === 'live') && pathParts[1]) {
      const id = pathParts[1];
      if (/^[a-zA-Z0-9_-]{6,15}$/.test(id)) {
        return {
          platform: 'youtube',
          contentType: pathParts[0] === 'shorts' ? 'short' : 'video',
          id,
          normalizedUrl:
            pathParts[0] === 'shorts'
              ? `https://www.youtube.com/shorts/${id}`
              : `https://www.youtube.com/watch?v=${id}`
        };
      }
    }

    return null;
  }

  // Instagram parsing
  if (INSTAGRAM_HOSTS.has(host)) {
    const marker = pathParts[0];
    if ((marker === 'reel' || marker === 'reels' || marker === 'p' || marker === 'tv') && pathParts[1]) {
      const shortcode = pathParts[1];
      if (/^[a-zA-Z0-9_-]{5,30}$/.test(shortcode)) {
        const contentType: SocialContentType =
          marker === 'reel' || marker === 'reels'
            ? 'reel'
            : marker === 'tv'
            ? 'video'
            : 'post';
        const cleanMarker = marker === 'reels' ? 'reel' : marker;
        return {
          platform: 'instagram',
          contentType,
          id: shortcode,
          normalizedUrl: `https://www.instagram.com/${cleanMarker}/${shortcode}/`
        };
      }
    }

    // Handle /username/reel/shortcode/ or /username/p/shortcode/
    if (
      pathParts.length >= 3 &&
      (pathParts[1] === 'reel' || pathParts[1] === 'p' || pathParts[1] === 'tv') &&
      /^[a-zA-Z0-9_-]{5,30}$/.test(pathParts[2])
    ) {
      const marker2 = pathParts[1];
      return {
        platform: 'instagram',
        contentType: marker2 === 'reel' ? 'reel' : marker2 === 'tv' ? 'video' : 'post',
        id: pathParts[2],
        normalizedUrl: `https://www.instagram.com/${marker2}/${pathParts[2]}/`
      };
    }

    return null;
  }

  return null;
}

export const DEFAULT_VIDEO_FORMATS: VideoFormatOption[] = [
  { height: 1080, label: '1080p HD', ext: 'mp4', filesize_bytes: null, has_audio: true },
  { height: 720, label: '720p HD', ext: 'mp4', filesize_bytes: null, has_audio: true },
  { height: 480, label: '480p', ext: 'mp4', filesize_bytes: null, has_audio: true },
  { height: 360, label: '360p', ext: 'mp4', filesize_bytes: null, has_audio: true }
];

export const DEFAULT_AUDIO_FORMATS: AudioFormatOption[] = [
  { bitrate: 320, label: '320 kbps', ext: 'mp3', filesize_bytes: null },
  { bitrate: 256, label: '256 kbps', ext: 'm4a', filesize_bytes: null },
  { bitrate: 192, label: '192 kbps', ext: 'mp3', filesize_bytes: null },
  { bitrate: 128, label: '128 kbps', ext: 'm4a', filesize_bytes: null }
];

/**
 * Checks whether the VocalCut yt-dlp backend is reachable.
 */
export async function checkDownloaderHealth(serverUrl: string): Promise<DownloaderHealth> {
  if (!isValidDownloaderServerUrl(serverUrl)) {
    return { online: false, ytDlpAvailable: false, ffmpegAvailable: false };
  }
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3500);
  try {
    const res = await fetch(`${cleanUrl}/api/health`, {
      method: 'GET',
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) {
      return { online: false, ytDlpAvailable: false, ffmpegAvailable: false };
    }
    const data = await res.json();
    return {
      online: true,
      ytDlpAvailable: Boolean(data.yt_dlp_available),
      ffmpegAvailable: Boolean(data.ffmpeg_available),
      service: typeof data.service === 'string' ? data.service : undefined
    };
  } catch {
    clearTimeout(timer);
    return { online: false, ytDlpAvailable: false, ffmpegAvailable: false };
  }
}

/**
 * Fetches an instant client-side preview for YouTube videos using YouTube's public oEmbed endpoint.
 */
export async function fetchYouTubeOEmbedPreview(parsed: ParsedSocialLink): Promise<SocialVideoInfo> {
  const fallbackThumb = `https://i.ytimg.com/vi/${parsed.id}/hqdefault.jpg`;
  const baseInfo: SocialVideoInfo = {
    platform: 'youtube',
    contentType: parsed.contentType,
    id: parsed.id,
    url: parsed.normalizedUrl,
    title: parsed.contentType === 'short' ? 'YouTube Short' : 'YouTube Video',
    uploader: 'YouTube Creator',
    thumbnail: fallbackThumb,
    duration: 0,
    view_count: null,
    upload_date: null,
    preview_url: null,
    ffmpeg_available: true,
    video_formats: DEFAULT_VIDEO_FORMATS,
    audio_formats: DEFAULT_AUDIO_FORMATS,
    source: 'oembed'
  };

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(parsed.normalizedUrl)}&format=json`,
      { signal: controller.signal }
    );
    clearTimeout(timer);
    if (!res.ok) return baseInfo;
    const data = await res.json();
    return {
      ...baseInfo,
      title: data.title || baseInfo.title,
      uploader: data.author_name || baseInfo.uploader,
      thumbnail: data.thumbnail_url || fallbackThumb
    };
  } catch {
    return baseInfo;
  }
}

/**
 * Builds a proxied thumbnail URL when the backend is online (avoids Instagram CDN hotlink issues).
 */
export function buildProxiedThumbnailUrl(serverUrl: string, rawThumbnail: string): string {
  if (!rawThumbnail) return '';
  if (!isValidDownloaderServerUrl(serverUrl)) return rawThumbnail;
  try {
    const parsed = new URL(rawThumbnail);
    const host = parsed.hostname.toLowerCase();
    const allowedSuffixes = ['.ytimg.com', '.ggpht.com', '.cdninstagram.com', '.fbcdn.net', '.googleusercontent.com'];
    if (parsed.protocol === 'https:' && allowedSuffixes.some((s) => host.endsWith(s))) {
      const cleanServer = serverUrl.trim().replace(/\/+$/, '');
      return `${cleanServer}/api/video/thumbnail?url=${encodeURIComponent(rawThumbnail)}`;
    }
  } catch {
    // ignore
  }
  return rawThumbnail;
}

/**
 * Fetches rich metadata and downloadable formats from the backend yt-dlp server.
 */
export async function fetchVideoInfoFromBackend(
  serverUrl: string,
  parsed: ParsedSocialLink
): Promise<SocialVideoInfo> {
  if (!isValidDownloaderServerUrl(serverUrl)) {
    throw new Error('Invalid backend server URL.');
  }
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/api/video/info`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: parsed.normalizedUrl })
  });

  if (!res.ok) {
    let detail = `Server returned HTTP ${res.status}`;
    try {
      const errData = await res.json();
      if (errData?.detail) detail = String(errData.detail);
    } catch {
      // ignore json parse error
    }
    throw new Error(detail);
  }

  const data = await res.json();
  return {
    platform: data.platform || parsed.platform,
    contentType: data.content_type || parsed.contentType,
    id: data.id || parsed.id,
    url: data.url || parsed.normalizedUrl,
    title: data.title || `${parsed.platform === 'youtube' ? 'YouTube' : 'Instagram'} Media`,
    uploader: data.uploader || (parsed.platform === 'youtube' ? 'YouTube Creator' : 'Instagram Creator'),
    thumbnail: data.thumbnail || (parsed.platform === 'youtube' ? `https://i.ytimg.com/vi/${parsed.id}/hqdefault.jpg` : ''),
    duration: Number(data.duration) || 0,
    view_count: typeof data.view_count === 'number' ? data.view_count : null,
    upload_date: typeof data.upload_date === 'string' ? data.upload_date : null,
    preview_url: typeof data.preview_url === 'string' ? data.preview_url : null,
    ffmpeg_available: Boolean(data.ffmpeg_available),
    video_formats:
      Array.isArray(data.video_formats) && data.video_formats.length > 0
        ? data.video_formats
        : DEFAULT_VIDEO_FORMATS,
    audio_formats:
      Array.isArray(data.audio_formats) && data.audio_formats.length > 0
        ? data.audio_formats
        : DEFAULT_AUDIO_FORMATS,
    source: 'backend'
  };
}

/**
 * Extracts filename from Content-Disposition header if present.
 */
function parseFilenameFromHeader(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utfMatch = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch?.[1]) {
    try {
      return decodeURIComponent(utfMatch[1]);
    } catch {
      // ignore
    }
  }
  const quotedMatch = header.match(/filename="([^"]+)"/i);
  if (quotedMatch?.[1]) return quotedMatch[1];
  const plainMatch = header.match(/filename=([^;]+)/i);
  if (plainMatch?.[1]) return plainMatch[1].trim();
  return fallback;
}

/**
 * Downloads the requested YouTube/Instagram video or audio via the backend server.
 */
export async function downloadVideoFromBackend(
  serverUrl: string,
  options: DownloadRequestOptions
): Promise<{ blob: Blob; filename: string; mimeType: string }> {
  if (!isValidDownloaderServerUrl(serverUrl)) {
    throw new Error('Invalid backend server URL.');
  }
  const cleanUrl = serverUrl.trim().replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/api/video/download`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options)
  });

  if (!res.ok) {
    let detail = `Download failed (HTTP ${res.status})`;
    try {
      const errData = await res.json();
      if (errData?.detail) detail = String(errData.detail);
    } catch {
      // ignore
    }
    throw new Error(detail);
  }

  const blob = await res.blob();
  const fallbackExt = options.mode === 'audio' ? options.audio_format || 'mp3' : 'mp4';
  const fallbackName = `vocalcut_download.${fallbackExt}`;
  const filename = parseFilenameFromHeader(res.headers.get('Content-Disposition'), fallbackName);
  const mimeType = blob.type || (options.mode === 'audio' ? 'audio/mpeg' : 'video/mp4');

  return { blob, filename, mimeType };
}

export function formatDuration(seconds: number): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function formatFileSize(bytes: number | null | undefined): string {
  if (!bytes || !Number.isFinite(bytes) || bytes <= 0) return '';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1) return `${mb >= 10 ? mb.toFixed(0) : mb.toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function formatViewCount(views: number | null | undefined): string {
  if (!views || !Number.isFinite(views) || views <= 0) return '';
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1).replace(/\.0$/, '')}M views`;
  if (views >= 1_000) return `${(views / 1_000).toFixed(1).replace(/\.0$/, '')}K views`;
  return `${views} views`;
}
