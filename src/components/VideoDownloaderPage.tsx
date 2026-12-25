import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Link2,
  ClipboardPaste,
  X,
  CheckCircle2,
  AlertCircle,
  Play,
  Download,
  AudioLines,
  ArrowRight,
  Settings,
  Zap,
  Sparkles,
  Loader2,
  ExternalLink,
  Copy,
  Check,
  Film,
  Music,
  BadgeCheck,
  SlidersHorizontal,
  Server
} from 'lucide-react';

const YouTubeIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" className={className}>
    <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814ZM9.545 15.568V8.432L15.818 12l-6.273 3.568Z" />
  </svg>
);

const InstagramIcon: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className={className}>
    <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
  </svg>
);
import {
  detectSocialVideo,
  checkDownloaderHealth,
  fetchYouTubeOEmbedPreview,
  fetchVideoInfoFromBackend,
  downloadVideoFromBackend,
  buildProxiedThumbnailUrl,
  getSavedDownloaderUrl,
  saveDownloaderUrl,
  isValidDownloaderServerUrl,
  formatDuration,
  formatFileSize,
  formatViewCount,
  DEFAULT_VIDEO_FORMATS,
  DEFAULT_AUDIO_FORMATS,
  type ParsedSocialLink,
  type SocialVideoInfo,
  type DownloaderHealth
} from '../services/videoDownloader';
import { downloadBlob } from '../services/audioExporter';

interface VideoDownloaderPageProps {
  onSendFileToStudio: (file: File) => Promise<void>;
  onServerStatusChange?: (online: boolean) => void;
  onShowToast?: (message: string) => void;
}

const SAMPLE_YOUTUBE_URL = 'https://www.youtube.com/watch?v=aqz-KE-bpKQ';

export const VideoDownloaderPage: React.FC<VideoDownloaderPageProps> = ({
  onSendFileToStudio,
  onServerStatusChange,
  onShowToast
}) => {
  const [urlInput, setUrlInput] = useState('');
  const [inputError, setInputError] = useState<string | null>(null);
  const [parsedLink, setParsedLink] = useState<ParsedSocialLink | null>(null);

  const [isLoadingPreview, setIsLoadingPreview] = useState(false);
  const [previewInfo, setPreviewInfo] = useState<SocialVideoInfo | null>(null);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [thumbFailed, setThumbFailed] = useState(false);

  const [downloadMode, setDownloadMode] = useState<'video' | 'audio'>('video');
  const [selectedHeight, setSelectedHeight] = useState<number>(1080);
  const [selectedAudioBitrate, setSelectedAudioBitrate] = useState<number>(320);

  const [isDownloading, setIsDownloading] = useState(false);
  const [isSendingToStudio, setIsSendingToStudio] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  // Backend Server State
  const [serverUrl, setServerUrl] = useState<string>(() => getSavedDownloaderUrl());
  const [serverDraftUrl, setServerDraftUrl] = useState<string>(() => getSavedDownloaderUrl());
  const [showServerSettings, setShowServerSettings] = useState(false);
  const [isCheckingServer, setIsCheckingServer] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [health, setHealth] = useState<DownloaderHealth>({
    online: false,
    ytDlpAvailable: false,
    ffmpegAvailable: false
  });

  const inputRef = useRef<HTMLInputElement>(null);
  const lastFetchedUrlRef = useRef<string>('');
  const fetchCounterRef = useRef(0);

  const runHealthCheck = useCallback(
    async (targetUrl: string) => {
      setIsCheckingServer(true);
      const result = await checkDownloaderHealth(targetUrl);
      setHealth(result);
      onServerStatusChange?.(result.online && result.ytDlpAvailable);
      setIsCheckingServer(false);
      return result;
    },
    [onServerStatusChange]
  );

  useEffect(() => {
    let active = true;
    checkDownloaderHealth(serverUrl).then((result) => {
      if (!active) return;
      setHealth(result);
      onServerStatusChange?.(result.online && result.ytDlpAvailable);
    });
    return () => {
      active = false;
    };
  }, [serverUrl, onServerStatusChange]);

  const loadPreviewForLink = useCallback(
    async (parsed: ParsedSocialLink, currentHealth?: DownloaderHealth) => {
      const requestId = ++fetchCounterRef.current;
      lastFetchedUrlRef.current = parsed.normalizedUrl;

      setIsLoadingPreview(true);
      setIsPlayingPreview(false);
      setThumbFailed(false);
      setDownloadError(null);
      setInputError(null);

      // Step 1: Show instant client-side preview for YouTube (zero delay!)
      if (parsed.platform === 'youtube') {
        const instant = await fetchYouTubeOEmbedPreview(parsed);
        if (fetchCounterRef.current !== requestId) return;
        setPreviewInfo(instant);
      } else {
        setPreviewInfo({
          platform: 'instagram',
          contentType: parsed.contentType,
          id: parsed.id,
          url: parsed.normalizedUrl,
          title:
            parsed.contentType === 'reel'
              ? 'Instagram Reel'
              : parsed.contentType === 'post'
              ? 'Instagram Post'
              : 'Instagram Video',
          uploader: 'Instagram Creator',
          thumbnail: '',
          duration: 0,
          view_count: null,
          upload_date: null,
          preview_url: null,
          ffmpeg_available: true,
          video_formats: DEFAULT_VIDEO_FORMATS,
          audio_formats: DEFAULT_AUDIO_FORMATS,
          source: 'parsed'
        });
      }

      // Step 2: Enrich preview & exact quality sizes via yt-dlp backend if reachable
      const activeHealth = currentHealth ?? health;
      const shouldTryBackend = activeHealth.online && activeHealth.ytDlpAvailable;

      if (shouldTryBackend) {
        try {
          const richInfo = await fetchVideoInfoFromBackend(serverUrl, parsed);
          if (fetchCounterRef.current !== requestId) return;
          setPreviewInfo(richInfo);
          if (richInfo.video_formats.length > 0) {
            const preferred =
              richInfo.video_formats.find((f) => f.height === 1080) ||
              richInfo.video_formats.find((f) => f.height === 720) ||
              richInfo.video_formats[0];
            setSelectedHeight(preferred.height);
          }
          if (richInfo.audio_formats.length > 0) {
            setSelectedAudioBitrate(richInfo.audio_formats[0].bitrate);
          }
        } catch (err) {
          if (fetchCounterRef.current !== requestId) return;
          setDownloadError(
            err instanceof Error
              ? err.message
              : 'Could not fetch downloadable formats from backend.'
          );
        }
      }

      if (fetchCounterRef.current === requestId) {
        setIsLoadingPreview(false);
      }
    },
    [health, serverUrl]
  );

  // Debounced auto-preview when user finishes typing a valid URL
  useEffect(() => {
    if (!parsedLink || parsedLink.normalizedUrl === lastFetchedUrlRef.current) {
      return;
    }
    const timer = setTimeout(() => {
      loadPreviewForLink(parsedLink);
    }, 280);
    return () => clearTimeout(timer);
  }, [parsedLink, loadPreviewForLink]);

  const handleUrlInputChange = (value: string) => {
    setUrlInput(value);
    const trimmed = value.trim();
    if (!trimmed) {
      fetchCounterRef.current += 1;
      lastFetchedUrlRef.current = '';
      setParsedLink(null);
      setPreviewInfo(null);
      setInputError(null);
      setDownloadError(null);
      setIsPlayingPreview(false);
      setIsLoadingPreview(false);
      return;
    }
    const detected = detectSocialVideo(trimmed);
    setParsedLink(detected);
    if (detected || inputError) {
      setInputError(null);
    }
  };

  const handleImmediatePaste = async (text: string) => {
    setUrlInput(text);
    const detected = detectSocialVideo(text);
    if (detected) {
      setParsedLink(detected);
      setInputError(null);
      await loadPreviewForLink(detected);
    } else if (text.trim()) {
      setInputError('Unsupported link. Paste a YouTube video, Shorts, Instagram Reel, or Post URL.');
    }
  };

  const handlePasteButton = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text && text.trim()) {
        await handleImmediatePaste(text.trim());
      } else {
        inputRef.current?.focus();
        onShowToast?.('Clipboard is empty — paste your link with Ctrl+V');
      }
    } catch {
      inputRef.current?.focus();
      onShowToast?.('Click inside the box and press Ctrl+V to paste');
    }
  };

  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const detected = detectSocialVideo(urlInput);
    if (!detected) {
      setInputError('Please paste a valid YouTube (video/Shorts) or Instagram (Reel/Post) URL.');
      inputRef.current?.focus();
      return;
    }
    setParsedLink(detected);
    setInputError(null);
    await loadPreviewForLink(detected);
  };

  const handleClear = () => {
    fetchCounterRef.current += 1;
    lastFetchedUrlRef.current = '';
    setUrlInput('');
    setParsedLink(null);
    setPreviewInfo(null);
    setInputError(null);
    setDownloadError(null);
    setIsPlayingPreview(false);
    setIsLoadingPreview(false);
    inputRef.current?.focus();
  };

  const handleSaveServerUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = serverDraftUrl.trim().replace(/\/+$/, '');
    if (!isValidDownloaderServerUrl(cleaned)) {
      setDownloadError('Use an https:// URL or http://localhost:PORT for the downloader server.');
      return;
    }
    saveDownloaderUrl(cleaned);
    setServerUrl(cleaned);
    setDownloadError(null);
    const checked = await runHealthCheck(cleaned);
    if (checked.online && checked.ytDlpAvailable) {
      onShowToast?.('Connected to VocalCut downloader backend!');
      if (parsedLink) {
        loadPreviewForLink(parsedLink, checked);
      }
    } else if (checked.online && !checked.ytDlpAvailable) {
      onShowToast?.('Server online, but yt-dlp is not installed on it.');
    } else {
      onShowToast?.('Server unreachable — check if backend/app.py is running.');
    }
  };

  const handleCopyCommand = async () => {
    try {
      await navigator.clipboard.writeText('pip install -r backend/requirements.txt && python backend/app.py');
      setCopiedCmd(true);
      setTimeout(() => setCopiedCmd(false), 2000);
    } catch {
      // ignore
    }
  };

  const videoFormats = previewInfo?.video_formats?.length
    ? previewInfo.video_formats
    : DEFAULT_VIDEO_FORMATS;
  const audioFormats = previewInfo?.audio_formats?.length
    ? previewInfo.audio_formats
    : DEFAULT_AUDIO_FORMATS;

  const activeVideoOption =
    videoFormats.find((f) => f.height === selectedHeight) || videoFormats[0];
  const activeAudioOption =
    audioFormats.find((f) => f.bitrate === selectedAudioBitrate) || audioFormats[0];

  const handleDownload = async () => {
    if (!previewInfo) return;
    setDownloadError(null);

    if (!health.online || !health.ytDlpAvailable) {
      setShowServerSettings(true);
      setDownloadError(
        'Start the local yt-dlp backend (see Server Settings below) to download the video/audio file.'
      );
      return;
    }

    setIsDownloading(true);
    try {
      const { blob, filename } = await downloadVideoFromBackend(
        serverUrl,
        downloadMode === 'video'
          ? {
              url: previewInfo.url,
              mode: 'video',
              height: activeVideoOption.height
            }
          : {
              url: previewInfo.url,
              mode: 'audio',
              audio_format: activeAudioOption.ext,
              bitrate: activeAudioOption.bitrate
            }
      );
      downloadBlob(blob, filename);
      onShowToast?.(`Downloaded "${filename}"`);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed. Please try again.');
    } finally {
      setIsDownloading(false);
    }
  };

  const handleSendToEditor = async () => {
    if (!previewInfo) return;
    setDownloadError(null);

    if (!health.online || !health.ytDlpAvailable) {
      setShowServerSettings(true);
      setDownloadError(
        'Start the local yt-dlp backend (see Server Settings below) to import audio into VocalCut Studio.'
      );
      return;
    }

    setIsSendingToStudio(true);
    try {
      const { blob, filename, mimeType } = await downloadVideoFromBackend(serverUrl, {
        url: previewInfo.url,
        mode: 'audio',
        audio_format: activeAudioOption.ext,
        bitrate: activeAudioOption.bitrate
      });
      const file = new File([blob], filename, { type: mimeType });
      await onSendFileToStudio(file);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : 'Failed to load audio into VocalCut Studio.'
      );
    } finally {
      setIsSendingToStudio(false);
    }
  };

  const displayThumbnail = previewInfo?.thumbnail
    ? health.online
      ? buildProxiedThumbnailUrl(serverUrl, previewInfo.thumbnail)
      : previewInfo.thumbnail
    : '';

  const isVerticalContent =
    previewInfo?.contentType === 'reel' || previewInfo?.contentType === 'short';

  const platformBadgeLabel =
    previewInfo?.platform === 'instagram'
      ? previewInfo.contentType === 'reel'
        ? 'Instagram Reel'
        : 'Instagram'
      : previewInfo?.contentType === 'short'
      ? 'YouTube Short'
      : 'YouTube';

  const endpointHostLabel = (() => {
    try {
      return new URL(serverUrl).host;
    } catch {
      return serverUrl;
    }
  })();

  const serverReady = health.online && health.ytDlpAvailable;

  return (
    <div className="relative w-full flex flex-col items-center gap-8 pb-6">
      {/* Subtle Ambient Radial Glow Behind Hero */}
      <div className="pointer-events-none fixed inset-0 overflow-hidden z-0" aria-hidden="true">
        <div className="absolute -top-40 left-1/2 -translate-x-1/2 w-[900px] h-[520px] rounded-full bg-gradient-to-tr from-purple-600/15 via-indigo-600/15 to-pink-600/10 blur-3xl" />
      </div>

      {/* 1. Compact Hero Header */}
      <section className="relative z-10 text-center max-w-2xl mx-auto flex flex-col items-center gap-4 pt-2">
        <div className="inline-flex items-center gap-2 px-3.5 py-1 rounded-full bg-purple-500/10 border border-purple-500/25 text-purple-300 text-xs font-semibold">
          <Sparkles className="w-3.5 h-3.5" />
          <span>YouTube &amp; Instagram Media Tool</span>
        </div>

        <h1 className="text-3xl sm:text-5xl font-black text-white tracking-tight leading-tight">
          Paste Link,{' '}
          <span className="text-transparent bg-clip-text bg-gradient-to-r from-purple-400 via-pink-400 to-indigo-400">
            Preview &amp; Download
          </span>
        </h1>

        <p className="text-slate-400 text-sm sm:text-base max-w-xl leading-relaxed">
          Paste any Instagram Reel, Post, or YouTube video/Shorts URL to get an instant preview,
          download in HD MP4, or send straight to the VocalCut MP3 Editor.
        </p>
      </section>

      {/* 2. Single-Focus Smart URL Paste Bar */}
      <section className="relative z-10 w-full max-w-3xl mx-auto flex flex-col gap-3">
        <form onSubmit={handleFormSubmit} noValidate aria-label="Video link downloader">
          <label htmlFor="social-video-url" className="sr-only">
            YouTube or Instagram video URL
          </label>
          <div
            className={`relative flex items-center gap-1.5 bg-slate-900/80 backdrop-blur-md rounded-2xl border p-2 transition-all duration-200 shadow-lg ${
              inputError
                ? 'border-rose-500/70 shadow-rose-500/10 ring-1 ring-rose-500/30'
                : parsedLink
                ? 'border-purple-500/60 shadow-purple-600/15 ring-1 ring-purple-500/20'
                : 'border-slate-800 hover:border-slate-700 focus-within:border-purple-500 focus-within:ring-2 focus-within:ring-purple-500/25 focus-within:shadow-purple-600/15'
            }`}
          >
            {/* Left: Auto-detected Platform Badge */}
            <div
              className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border shrink-0 text-xs font-semibold transition-colors ${
                parsedLink?.platform === 'youtube'
                  ? 'bg-red-500/15 border-red-500/40 text-red-300'
                  : parsedLink?.platform === 'instagram'
                  ? 'bg-gradient-to-r from-pink-500/20 to-rose-500/20 border-pink-500/40 text-pink-300'
                  : 'bg-slate-800/80 border-slate-700 text-slate-400'
              }`}
            >
              {parsedLink?.platform === 'youtube' ? (
                <>
                  <YouTubeIcon className="w-4 h-4 text-red-400" />
                  <span className="hidden sm:inline">YouTube</span>
                </>
              ) : parsedLink?.platform === 'instagram' ? (
                <>
                  <InstagramIcon className="w-4 h-4 text-pink-400" />
                  <span className="hidden sm:inline">Instagram</span>
                </>
              ) : (
                <Link2 className="w-4 h-4" />
              )}
            </div>

            {/* URL Input */}
            <input
              ref={inputRef}
              id="social-video-url"
              name="videoUrl"
              type="url"
              value={urlInput}
              onChange={(e) => handleUrlInputChange(e.target.value)}
              onBlur={() => {
                if (urlInput.trim() && !detectSocialVideo(urlInput)) {
                  setInputError('Please paste a valid YouTube (video/Shorts) or Instagram (Reel/Post) URL.');
                }
              }}
              onPaste={(e) => {
                const pasted = e.clipboardData.getData('text');
                if (pasted && pasted.trim()) {
                  e.preventDefault();
                  handleImmediatePaste(pasted.trim());
                }
              }}
              placeholder="Paste YouTube or Instagram video URL here..."
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              enterKeyHint="go"
              aria-invalid={Boolean(inputError)}
              aria-describedby={inputError ? 'url-input-error' : 'platform-hints'}
              className="w-full min-w-0 bg-transparent border-0 focus:outline-none text-white placeholder:text-slate-500 font-mono text-sm px-2 py-2"
            />

            {/* Right Actions */}
            <div className="flex items-center gap-1.5 shrink-0 pr-0.5">
              {urlInput && (
                <button
                  type="button"
                  onClick={handleClear}
                  title="Clear URL"
                  aria-label="Clear URL"
                  className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              )}

              <button
                type="button"
                onClick={handlePasteButton}
                className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-100 text-xs font-semibold transition active:scale-95"
              >
                <ClipboardPaste className="w-3.5 h-3.5 text-purple-300" />
                <span>Paste</span>
              </button>

              {parsedLink && !isLoadingPreview && (
                <div
                  className="hidden sm:flex items-center justify-center p-1.5 text-emerald-400"
                  title="Valid link detected"
                >
                  <CheckCircle2 className="w-4 h-4" />
                </div>
              )}

              {isLoadingPreview && (
                <div className="flex items-center justify-center p-1.5 text-purple-400">
                  <Loader2 className="w-4 h-4 animate-spin" />
                </div>
              )}
            </div>
          </div>

          {inputError && (
            <p
              id="url-input-error"
              role="alert"
              className="mt-2 flex items-center justify-center gap-1.5 text-xs text-rose-400 font-medium"
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0" />
              <span>{inputError}</span>
            </p>
          )}
        </form>

        {/* Platform Hint Chips */}
        <div
          id="platform-hints"
          className="flex flex-wrap items-center justify-center gap-2 text-[11px]"
        >
          {['YouTube Videos', 'YouTube Shorts', 'Instagram Reels', 'Instagram Posts'].map((label) => (
            <span
              key={label}
              className="px-2.5 py-1 rounded-full bg-slate-900/60 border border-slate-800 text-slate-400 font-medium"
            >
              {label}
            </span>
          ))}
        </div>
      </section>

      {/* 3. Active Video Preview & Download Card OR Clean Empty State */}
      {previewInfo ? (
        <section className="relative z-10 w-full max-w-5xl mx-auto bg-slate-900/70 backdrop-blur-md border border-slate-800 rounded-3xl p-4 sm:p-6 shadow-2xl shadow-black/50">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Left Column: Media Preview Player */}
            <div className="lg:col-span-7 flex flex-col">
              <div className="relative aspect-video w-full rounded-2xl overflow-hidden bg-slate-950 border border-slate-800 group">
                {isPlayingPreview && previewInfo.platform === 'youtube' ? (
                  <iframe
                    src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(previewInfo.id)}?autoplay=1&rel=0`}
                    title={previewInfo.title}
                    className="w-full h-full border-0"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                    allowFullScreen
                  />
                ) : isPlayingPreview && previewInfo.preview_url ? (
                  <video
                    src={previewInfo.preview_url}
                    controls
                    autoPlay
                    playsInline
                    className="w-full h-full object-contain bg-black"
                  />
                ) : (
                  <>
                    {/* Background Thumbnail */}
                    {displayThumbnail && !thumbFailed ? (
                      <>
                        {isVerticalContent && (
                          <img
                            src={displayThumbnail}
                            alt=""
                            aria-hidden="true"
                            className="absolute inset-0 w-full h-full object-cover blur-2xl scale-110 opacity-40"
                          />
                        )}
                        <img
                          src={displayThumbnail}
                          alt={previewInfo.title}
                          onError={() => setThumbFailed(true)}
                          className={`relative w-full h-full ${
                            isVerticalContent ? 'object-contain' : 'object-cover'
                          } opacity-95 group-hover:scale-[1.03] transition-transform duration-500`}
                        />
                      </>
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-3 bg-gradient-to-br from-slate-900 via-purple-950/30 to-slate-950 p-6 text-center">
                        <div className="w-16 h-16 rounded-2xl bg-gradient-to-tr from-pink-500/20 to-purple-500/20 border border-pink-500/30 flex items-center justify-center text-pink-300">
                          {previewInfo.platform === 'instagram' ? (
                            <InstagramIcon className="w-8 h-8" />
                          ) : (
                            <Film className="w-8 h-8" />
                          )}
                        </div>
                        <p className="text-sm font-semibold text-white">
                          {previewInfo.platform === 'instagram'
                            ? serverReady
                              ? 'Instagram Preview Ready'
                              : 'Connect Backend for Instagram Preview'
                            : 'Preview Thumbnail Unavailable'}
                        </p>
                        <p className="text-xs text-slate-400 max-w-xs">
                          {previewInfo.platform === 'instagram' && !serverReady
                            ? 'Instagram requires the local yt-dlp backend to fetch the reel thumbnail, video preview, and download stream.'
                            : 'Click below to open the original link directly.'}
                        </p>
                      </div>
                    )}

                    {/* Subtle Gradient Overlay */}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-slate-950/85 via-transparent to-slate-950/35" />

                    {/* Top-Left Platform Badge */}
                    <div
                      className={`absolute top-3 left-3 flex items-center gap-1.5 px-2.5 py-1 rounded-full backdrop-blur-sm border text-xs font-semibold ${
                        previewInfo.platform === 'youtube'
                          ? 'bg-red-950/85 border-red-500/40 text-red-200'
                          : 'bg-pink-950/85 border-pink-500/40 text-pink-200'
                      }`}
                    >
                      {previewInfo.platform === 'youtube' ? (
                        <YouTubeIcon className="w-3.5 h-3.5 text-red-400" />
                      ) : (
                        <InstagramIcon className="w-3.5 h-3.5 text-pink-400" />
                      )}
                      <span>{platformBadgeLabel}</span>
                    </div>

                    {/* Top-Right Duration Badge */}
                    {previewInfo.duration > 0 && (
                      <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-slate-950/80 backdrop-blur-sm border border-slate-700/80 font-mono text-[11px] font-medium text-white tabular-nums">
                        {formatDuration(previewInfo.duration)}
                      </div>
                    )}

                    {/* Center Play Button Overlay */}
                    {(previewInfo.platform === 'youtube' || previewInfo.preview_url) && (
                      <button
                        type="button"
                        onClick={() => setIsPlayingPreview(true)}
                        aria-label="Play video preview"
                        className="absolute inset-0 m-auto w-16 h-16 rounded-full bg-slate-900/75 backdrop-blur-md border border-purple-400/50 flex items-center justify-center text-white shadow-xl shadow-purple-600/30 hover:scale-110 hover:bg-purple-600/90 transition-all duration-200 cursor-pointer"
                      >
                        <Play className="w-7 h-7 fill-white ml-0.5" />
                      </button>
                    )}

                    {/* Bottom Info Bar */}
                    <div className="absolute bottom-0 inset-x-0 px-4 py-3 flex items-center justify-between gap-3">
                      <span className="text-[11px] font-medium text-slate-300 truncate">
                        {previewInfo.platform === 'youtube' || previewInfo.preview_url
                          ? 'Click play to preview video right here'
                          : 'Instagram link ready'}
                      </span>
                      <a
                        href={previewInfo.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-purple-300 hover:text-purple-200 shrink-0"
                      >
                        <span>Open Original</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Right Column: Metadata & Download Controls */}
            <div className="lg:col-span-5 flex flex-col justify-between gap-5">
              {/* Video Title & Creator */}
              <div className="flex flex-col gap-2">
                <div className="flex items-start justify-between gap-2">
                  <h2 className="text-lg sm:text-xl font-bold text-white leading-snug line-clamp-2">
                    {previewInfo.title}
                  </h2>
                  {isLoadingPreview && (
                    <Loader2 className="w-4 h-4 text-purple-400 animate-spin shrink-0 mt-1" />
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-400">
                  <span className="font-semibold text-slate-200 inline-flex items-center gap-1">
                    {previewInfo.uploader}
                    <BadgeCheck className="w-3.5 h-3.5 text-purple-400" />
                  </span>
                  {formatViewCount(previewInfo.view_count) && (
                    <>
                      <span>•</span>
                      <span className="font-mono tabular-nums">
                        {formatViewCount(previewInfo.view_count)}
                      </span>
                    </>
                  )}
                  {previewInfo.upload_date && (
                    <>
                      <span>•</span>
                      <span className="font-mono tabular-nums">{previewInfo.upload_date}</span>
                    </>
                  )}
                </div>
              </div>

              {/* Segmented Format Toggle */}
              <div
                role="group"
                aria-label="Download format"
                className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-950/90 border border-slate-800"
              >
                <button
                  type="button"
                  aria-pressed={downloadMode === 'video'}
                  onClick={() => setDownloadMode('video')}
                  className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all duration-150 ${
                    downloadMode === 'video'
                      ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-600/25'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Video (MP4)
                </button>
                <button
                  type="button"
                  aria-pressed={downloadMode === 'audio'}
                  onClick={() => setDownloadMode('audio')}
                  className={`py-2 px-3 rounded-lg text-xs sm:text-sm font-semibold transition-all duration-150 ${
                    downloadMode === 'audio'
                      ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-600/25'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Audio Only (MP3)
                </button>
              </div>

              {/* Quality Selector Grid */}
              <div className="grid grid-cols-2 gap-2.5">
                {downloadMode === 'video'
                  ? videoFormats.map((fmt) => {
                      const active = activeVideoOption.height === fmt.height;
                      const sizeLabel = formatFileSize(fmt.filesize_bytes);
                      return (
                        <button
                          key={fmt.height}
                          type="button"
                          onClick={() => setSelectedHeight(fmt.height)}
                          aria-pressed={active}
                          className={`px-3.5 py-2.5 rounded-xl border text-left flex flex-col gap-0.5 transition-all ${
                            active
                              ? 'bg-slate-800/90 border-purple-500 shadow-sm shadow-purple-500/25'
                              : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                          }`}
                        >
                          <span className="text-sm font-semibold text-white">{fmt.label}</span>
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              active ? 'text-purple-300' : 'text-slate-400'
                            }`}
                          >
                            {sizeLabel ? `${sizeLabel} • ` : ''}
                            {fmt.ext.toUpperCase()}
                          </span>
                        </button>
                      );
                    })
                  : audioFormats.map((fmt) => {
                      const active = activeAudioOption.bitrate === fmt.bitrate;
                      const sizeLabel = formatFileSize(fmt.filesize_bytes);
                      return (
                        <button
                          key={`${fmt.ext}-${fmt.bitrate}`}
                          type="button"
                          onClick={() => setSelectedAudioBitrate(fmt.bitrate)}
                          aria-pressed={active}
                          className={`px-3.5 py-2.5 rounded-xl border text-left flex flex-col gap-0.5 transition-all ${
                            active
                              ? 'bg-slate-800/90 border-purple-500 shadow-sm shadow-purple-500/25'
                              : 'bg-slate-950/60 border-slate-800 hover:border-slate-700'
                          }`}
                        >
                          <span className="text-sm font-semibold text-white">{fmt.label}</span>
                          <span
                            className={`font-mono text-[11px] tabular-nums ${
                              active ? 'text-purple-300' : 'text-slate-400'
                            }`}
                          >
                            {sizeLabel ? `${sizeLabel} • ` : ''}
                            {fmt.ext.toUpperCase()}
                          </span>
                        </button>
                      );
                    })}
              </div>

              {/* Action Error Banner */}
              {downloadError && (
                <div
                  role="alert"
                  className="flex items-start gap-2 p-3 rounded-xl bg-rose-950/40 border border-rose-500/40 text-xs text-rose-200"
                >
                  <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <span>{downloadError}</span>
                </div>
              )}

              {/* Download & Send-to-Studio CTAs */}
              <div className="flex flex-col gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={isDownloading || isSendingToStudio}
                  className="w-full py-3.5 px-5 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-pink-600 hover:brightness-110 disabled:opacity-60 text-white text-sm sm:text-base font-bold shadow-lg shadow-purple-600/30 transition active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer disabled:cursor-wait"
                >
                  {isDownloading ? (
                    <>
                      <Loader2 className="w-5 h-5 animate-spin" />
                      <span>Preparing download...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-5 h-5" />
                      <span>
                        {downloadMode === 'video'
                          ? `Download MP4 (${activeVideoOption.label})`
                          : `Download ${activeAudioOption.ext.toUpperCase()} (${activeAudioOption.label})`}
                      </span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={handleSendToEditor}
                  disabled={isDownloading || isSendingToStudio}
                  className="w-full py-3 px-5 rounded-xl bg-slate-950/70 hover:bg-indigo-600/15 border border-indigo-500/40 text-indigo-300 text-xs sm:text-sm font-semibold transition active:scale-[0.99] flex items-center justify-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {isSendingToStudio ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>Importing audio to Studio...</span>
                    </>
                  ) : (
                    <>
                      <AudioLines className="w-4 h-4" />
                      <span>Send Audio to VocalCut Editor</span>
                      <ArrowRight className="w-4 h-4" />
                    </>
                  )}
                </button>

                {!serverReady && (
                  <p className="text-[11px] text-center text-amber-300/90">
                    Instant preview is active. Connect the{' '}
                    <button
                      type="button"
                      onClick={() => setShowServerSettings(true)}
                      className="underline font-semibold hover:text-amber-200"
                    >
                      yt-dlp backend
                    </button>{' '}
                    to download files directly.
                  </p>
                )}
              </div>
            </div>
          </div>
        </section>
      ) : (
        /* Empty State: Clean Invitation Card */
        <section className="relative z-10 w-full max-w-3xl mx-auto bg-slate-900/40 border border-dashed border-slate-800 rounded-3xl p-8 sm:p-10 text-center flex flex-col items-center gap-4">
          <div className="flex items-center gap-3">
            <div className="w-12 h-12 rounded-2xl bg-red-500/10 border border-red-500/25 flex items-center justify-center text-red-400">
              <YouTubeIcon className="w-6 h-6" />
            </div>
            <div className="w-12 h-12 rounded-2xl bg-pink-500/10 border border-pink-500/25 flex items-center justify-center text-pink-400">
              <InstagramIcon className="w-6 h-6" />
            </div>
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-bold text-white">Paste a link above to see its preview</h2>
            <p className="text-xs sm:text-sm text-slate-400 max-w-md mx-auto">
              As soon as you paste a YouTube or Instagram URL, the video preview player and download
              options will appear automatically.
            </p>
          </div>
          <button
            type="button"
            onClick={() => handleImmediatePaste(SAMPLE_YOUTUBE_URL)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-slate-800/80 hover:bg-slate-800 border border-slate-700 text-purple-300 hover:text-purple-200 text-xs font-semibold transition"
          >
            <Play className="w-3.5 h-3.5 fill-current" />
            <span>Try Sample YouTube Video</span>
          </button>
        </section>
      )}

      {/* 4. Compact Backend Connection Bar */}
      <section className="relative z-10 w-full max-w-5xl mx-auto bg-slate-900/60 backdrop-blur-md border border-slate-800 rounded-2xl overflow-hidden">
        <div className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 text-xs sm:text-sm">
            <span
              className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                serverReady
                  ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.7)]'
                  : health.online
                  ? 'bg-amber-400'
                  : 'bg-amber-500/80'
              }`}
            />
            <span className="text-slate-200 font-medium">
              {isCheckingServer
                ? 'Checking downloader backend...'
                : serverReady
                ? 'Downloader Backend Ready (yt-dlp)'
                : health.online
                ? 'Backend Online (install yt-dlp to enable downloads)'
                : 'Preview Mode — Local yt-dlp Backend Offline'}
            </span>
            <span className="px-2 py-0.5 rounded-md bg-slate-950 border border-slate-800 font-mono text-[11px] text-slate-400 tabular-nums">
              {endpointHostLabel}
            </span>
            {serverReady && health.ffmpegAvailable && (
              <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-[11px] text-emerald-300 font-medium">
                HD Merge + MP3
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={() => setShowServerSettings((v) => !v)}
            aria-expanded={showServerSettings}
            aria-controls="downloader-server-settings"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-800 transition"
          >
            <Settings className="w-3.5 h-3.5" />
            <span>Server Settings</span>
          </button>
        </div>

        {/* Collapsible Settings Drawer */}
        {showServerSettings && (
          <div
            id="downloader-server-settings"
            className="border-t border-slate-800 bg-slate-950/60 px-5 py-4 space-y-3"
          >
            <form
              onSubmit={handleSaveServerUrl}
              className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2"
            >
              <label htmlFor="downloader-server-url" className="sr-only">
                Backend server URL
              </label>
              <div className="relative flex-1">
                <Server className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="downloader-server-url"
                  type="url"
                  value={serverDraftUrl}
                  onChange={(e) => setServerDraftUrl(e.target.value)}
                  placeholder="http://localhost:7860 or https://your-backend.example.com"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  className="w-full bg-slate-950 border border-slate-700 rounded-xl pl-9 pr-3 py-2 text-xs font-mono text-white placeholder:text-slate-500 focus:outline-none focus:border-purple-500"
                />
              </div>
              <button
                type="submit"
                disabled={isCheckingServer}
                className="px-4 py-2 rounded-xl bg-purple-600 hover:bg-purple-500 disabled:opacity-60 text-white text-xs font-semibold transition whitespace-nowrap"
              >
                {isCheckingServer ? 'Checking...' : 'Save & Test'}
              </button>
            </form>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-400">
              <span>Run the included FastAPI + yt-dlp server locally for instant HD &amp; Instagram downloads:</span>
              <button
                type="button"
                onClick={handleCopyCommand}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-800 hover:border-slate-700 font-mono text-[11px] text-purple-300 transition shrink-0"
              >
                {copiedCmd ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-400" />
                    <span className="text-emerald-300">Copied!</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>pip install -r backend/requirements.txt &amp;&amp; python backend/app.py</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </section>

      {/* 5. Feature Highlights Row (Matches VocalCut Studio) */}
      <section className="relative z-10 w-full max-w-5xl mx-auto grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-5 rounded-2xl bg-slate-900/40 border border-slate-800">
          <div className="w-10 h-10 rounded-xl bg-purple-600/10 border border-purple-500/20 flex items-center justify-center mb-3 text-purple-400">
            <Zap className="w-5 h-5" />
          </div>
          <h3 className="text-white font-semibold text-sm mb-1">Instant Auto-Preview</h3>
          <p className="text-slate-400 text-xs leading-relaxed">
            Just paste the link; metadata and playable preview load automatically with zero extra clicks.
          </p>
        </div>

        <div className="p-5 rounded-2xl bg-slate-900/40 border border-slate-800">
          <div className="w-10 h-10 rounded-xl bg-indigo-600/10 border border-indigo-500/20 flex items-center justify-center mb-3 text-indigo-400">
            <Music className="w-5 h-5" />
          </div>
          <h3 className="text-white font-semibold text-sm mb-1">HD Video &amp; MP3 Audio</h3>
          <p className="text-slate-400 text-xs leading-relaxed">
            Choose 1080p/720p MP4 video or clean audio-only MP3/M4A extraction in one click.
          </p>
        </div>

        <div className="p-5 rounded-2xl bg-slate-900/40 border border-slate-800">
          <div className="w-10 h-10 rounded-xl bg-pink-600/10 border border-pink-500/20 flex items-center justify-center mb-3 text-pink-400">
            <SlidersHorizontal className="w-5 h-5" />
          </div>
          <h3 className="text-white font-semibold text-sm mb-1">Built for VocalCut</h3>
          <p className="text-slate-400 text-xs leading-relaxed">
            Send downloaded audio directly into the MP3 editor &amp; AI vocal separator studio.
          </p>
        </div>
      </section>
    </div>
  );
};
