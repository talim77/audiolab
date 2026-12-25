import React, { useEffect, useState } from 'react';
import {
  Music2,
  Sparkles,
  Smartphone,
  AudioLines,
  Download
} from 'lucide-react';

export type AppPage = 'studio' | 'downloader';

interface NavbarProps {
  activePage: AppPage;
  onNavigate: (page: AppPage) => void;
  onOpenSplitter?: () => void;
  hasAudio: boolean;
  downloaderOnline?: boolean;
}

export const Navbar: React.FC<NavbarProps> = ({
  activePage,
  onNavigate,
  onOpenSplitter,
  hasAudio,
  downloaderOnline = false
}) => {
  const [deferredPrompt, setDeferredPrompt] = useState<any>(null);
  const [isInstalled, setIsInstalled] = useState(false);

  useEffect(() => {
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    if (window.matchMedia('(display-mode: standalone)').matches) {
      setIsInstalled(true);
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
    };
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      if (choice.outcome === 'accepted') {
        setIsInstalled(true);
      }
      setDeferredPrompt(null);
    } else {
      alert('To install on mobile or desktop, tap "Add to Home Screen" or the Install icon in your browser address bar.');
    }
  };

  return (
    <header className="border-b border-slate-800 bg-slate-950/80 backdrop-blur-md sticky top-0 z-40">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="h-16 flex items-center justify-between gap-3">
          {/* Brand */}
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            className="flex items-center space-x-3 text-left shrink-0 cursor-pointer"
          >
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-purple-600 via-indigo-600 to-pink-500 flex items-center justify-center shadow-lg shadow-purple-500/25">
              <Music2 className="w-5 h-5 text-white" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <span className="font-bold text-lg text-white tracking-tight">VocalCut</span>
                <span className="text-[11px] px-2 py-0.5 rounded-full bg-purple-500/20 text-purple-300 border border-purple-500/30 font-medium hidden sm:inline-flex">
                  AI Studio
                </span>
              </div>
              <p className="text-[11px] text-slate-400 hidden sm:block leading-tight">
                MP3 Editor &amp; Video Downloader
              </p>
            </div>
          </button>

          {/* Center: Segmented Navigation Switcher (Desktop) */}
          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-1 bg-slate-900/90 p-1 rounded-full border border-slate-800"
          >
            <button
              type="button"
              onClick={() => onNavigate('studio')}
              aria-current={activePage === 'studio' ? 'page' : undefined}
              className={`flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold transition-all duration-150 cursor-pointer ${
                activePage === 'studio'
                  ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-600/25'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/80'
              }`}
            >
              <AudioLines className="w-3.5 h-3.5" />
              <span>Audio Studio</span>
            </button>

            <button
              type="button"
              onClick={() => onNavigate('downloader')}
              aria-current={activePage === 'downloader' ? 'page' : undefined}
              className={`flex items-center gap-2 px-4 py-1.5 rounded-full text-xs font-semibold transition-all duration-150 cursor-pointer ${
                activePage === 'downloader'
                  ? 'bg-gradient-to-r from-purple-600 to-indigo-600 text-white shadow-md shadow-purple-600/25'
                  : 'text-slate-400 hover:text-white hover:bg-slate-800/80'
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Video Downloader</span>
            </button>
          </nav>

          {/* Right buttons */}
          <div className="flex items-center space-x-2.5 shrink-0">
            {activePage === 'downloader' && (
              <span
                className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11px] font-medium ${
                  downloaderOnline
                    ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                    : 'bg-slate-900 border-slate-800 text-slate-400'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    downloaderOnline ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'
                  }`}
                />
                <span>{downloaderOnline ? 'Server Online' : 'Preview Mode'}</span>
              </span>
            )}

            {activePage === 'studio' && hasAudio && (
              <button
                type="button"
                onClick={onOpenSplitter}
                className="hidden lg:flex items-center space-x-1.5 px-3 py-1.5 rounded-full bg-gradient-to-r from-purple-500/20 to-pink-500/20 border border-purple-500/40 text-purple-200 hover:border-purple-400 text-xs font-medium transition cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-purple-400 animate-pulse" />
                <span>AI Vocal Separator</span>
              </button>
            )}

            {!isInstalled && (
              <button
                type="button"
                onClick={handleInstallClick}
                className="flex items-center space-x-2 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-slate-200 text-xs font-medium transition cursor-pointer"
                title="Install as Android App / PWA"
              >
                <Smartphone className="w-4 h-4 text-indigo-400" />
                <span className="hidden sm:inline">Install App</span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile Segmented Navigation Row */}
        <nav
          aria-label="Primary mobile"
          className="md:hidden pb-2.5 flex items-center gap-1.5"
        >
          <button
            type="button"
            onClick={() => onNavigate('studio')}
            aria-current={activePage === 'studio' ? 'page' : undefined}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${
              activePage === 'studio'
                ? 'bg-gradient-to-r from-purple-600 to-indigo-600 border-purple-500/50 text-white shadow-sm'
                : 'bg-slate-900/70 border-slate-800 text-slate-400'
            }`}
          >
            <AudioLines className="w-3.5 h-3.5" />
            <span>Audio Studio</span>
          </button>

          <button
            type="button"
            onClick={() => onNavigate('downloader')}
            aria-current={activePage === 'downloader' ? 'page' : undefined}
            className={`flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition ${
              activePage === 'downloader'
                ? 'bg-gradient-to-r from-purple-600 to-indigo-600 border-purple-500/50 text-white shadow-sm'
                : 'bg-slate-900/70 border-slate-800 text-slate-400'
            }`}
          >
            <Download className="w-3.5 h-3.5" />
            <span>Video Downloader</span>
          </button>
        </nav>
      </div>
    </header>
  );
};
