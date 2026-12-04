import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Scissors
} from 'lucide-react';
import { getAudioContext } from '../services/mediaExtractor';

interface WaveformStudioProps {
  audioBuffer: AudioBuffer;
  selectionStart: number;
  selectionEnd: number;
  onSelectionChange: (start: number, end: number) => void;
  fileName: string;
}

type DragMode = 'start' | 'end' | 'region' | null;

export const WaveformStudio: React.FC<WaveformStudioProps> = ({
  audioBuffer,
  selectionStart,
  selectionEnd,
  onSelectionChange,
  fileName
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [cursorStyle, setCursorStyle] = useState<string>('crosshair');
  const [activeDrag, setActiveDrag] = useState<DragMode>(null);

  // Canvas dimensions tracked via ResizeObserver so we never reallocate canvas every frame
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 800,
    height: 200
  });

  // Web Audio playback nodes
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const startOffsetRef = useRef(0);
  const startTimeRef = useRef(0);
  const animFrameRef = useRef<number | null>(null);

  // Dragging refs (keep latest values in refs so window drag listeners never go stale or stutter)
  const dragModeRef = useRef<DragMode>(null);
  const dragOriginXRef = useRef(0);
  const dragInitialStartRef = useRef(0);
  const dragInitialEndRef = useRef(0);
  const selectionRef = useRef({ start: selectionStart, end: selectionEnd });
  const onSelectionChangeRef = useRef(onSelectionChange);

  useEffect(() => {
    selectionRef.current = { start: selectionStart, end: selectionEnd };
  }, [selectionStart, selectionEnd]);

  useEffect(() => {
    onSelectionChangeRef.current = onSelectionChange;
  }, [onSelectionChange]);

  const duration = audioBuffer.duration;

  // Observe container resize accurately
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const updateSize = () => {
      const rect = container.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setCanvasSize({
          width: Math.floor(rect.width),
          height: Math.floor(rect.height)
        });
      }
    };

    updateSize();
    const observer = new ResizeObserver(updateSize);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Precompute downsampled min/max peaks ONCE per audioBuffer/width change (makes dragging 60+ FPS!)
  const peaks = useMemo(() => {
    const width = Math.max(1, canvasSize.width);
    const channelData = audioBuffer.getChannelData(0);
    const totalSamples = channelData.length;
    const step = Math.max(1, Math.floor(totalSamples / width));

    const mins = new Float32Array(width);
    const maxs = new Float32Array(width);

    for (let i = 0; i < width; i++) {
      let min = 1.0;
      let max = -1.0;
      const startIdx = Math.floor((i * totalSamples) / width);
      const endIdx = Math.min(startIdx + step, totalSamples);
      // Sample stride for very long tracks keeps initial peak computation < 5ms
      const innerStride = step > 2048 ? Math.floor(step / 512) : 1;

      for (let j = startIdx; j < endIdx; j += innerStride) {
        const val = channelData[j];
        if (val < min) min = val;
        if (val > max) max = val;
      }

      if (max < min) {
        min = -0.01;
        max = 0.01;
      }
      mins[i] = min;
      maxs[i] = max;
    }

    return { mins, maxs, width };
  }, [audioBuffer, canvasSize.width]);

  // Format time MM:SS.ms
  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);
    const ms = Math.floor((seconds % 1) * 100);
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}.${ms.toString().padStart(2, '0')}`;
  };

  // Stop playback
  const stopAudio = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.stop();
        sourceNodeRef.current.disconnect();
      } catch {}
      sourceNodeRef.current = null;
    }
    if (animFrameRef.current) {
      cancelAnimationFrame(animFrameRef.current);
      animFrameRef.current = null;
    }
    setIsPlaying(false);
  }, []);

  // Play audio from a given offset
  const playAudio = useCallback(
    (offset: number, playUntil?: number) => {
      stopAudio();
      const ctx = getAudioContext();
      if (ctx.state === 'suspended') {
        ctx.resume();
      }

      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;

      const gainNode = ctx.createGain();
      gainNode.gain.value = isMuted ? 0 : volume;

      source.connect(gainNode);
      gainNode.connect(ctx.destination);

      sourceNodeRef.current = source;
      gainNodeRef.current = gainNode;
      startOffsetRef.current = offset;
      startTimeRef.current = ctx.currentTime;

      if (playUntil && playUntil > offset) {
        source.start(0, offset, playUntil - offset);
      } else {
        source.start(0, offset);
      }

      setIsPlaying(true);

      const updateLoop = () => {
        const elapsed = ctx.currentTime - startTimeRef.current;
        const current = startOffsetRef.current + elapsed;

        if (playUntil && current >= playUntil) {
          stopAudio();
          setCurrentTime(playUntil);
          return;
        }

        if (current >= duration) {
          stopAudio();
          setCurrentTime(0);
          return;
        }

        setCurrentTime(current);
        animFrameRef.current = requestAnimationFrame(updateLoop);
      };

      animFrameRef.current = requestAnimationFrame(updateLoop);
    },
    [audioBuffer, duration, isMuted, volume, stopAudio]
  );

  const togglePlay = useCallback(() => {
    if (isPlaying) {
      stopAudio();
    } else {
      const startAt = currentTime >= duration - 0.05 ? 0 : currentTime;
      playAudio(startAt);
    }
  }, [isPlaying, stopAudio, currentTime, duration, playAudio]);

  const playSelection = () => {
    playAudio(selectionStart, selectionEnd);
  };

  const handleVolumeChange = (newVol: number) => {
    setVolume(newVol);
    setIsMuted(false);
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = newVol;
    }
  };

  const toggleMute = () => {
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = isMuted ? volume : 0;
    }
    setIsMuted(!isMuted);
  };

  // Convert canvas X coordinate to time in seconds
  const xToTime = useCallback(
    (clientX: number) => {
      const canvas = canvasRef.current;
      if (!canvas) return 0;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0) return 0;
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      return ratio * duration;
    },
    [duration]
  );

  // Convert time to canvas X coordinate
  const timeToX = useCallback(
    (time: number, width: number) => {
      if (duration === 0) return 0;
      return (time / duration) * width;
    },
    [duration]
  );

  // Resize canvas backing buffer only when dimensions change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = canvasSize.width * dpr;
    canvas.height = canvasSize.height * dpr;
  }, [canvasSize]);

  // Draw Waveform Canvas (fast < 0.5ms using cached peaks)
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const width = canvasSize.width;
    const height = canvasSize.height;

    ctx.save();
    ctx.scale(dpr, dpr);

    // Clear background
    ctx.fillStyle = '#090d16';
    ctx.fillRect(0, 0, width, height);

    // Grid / timeline background lines
    ctx.strokeStyle = '#1e293b';
    ctx.lineWidth = 1;
    const numLines = 10;
    for (let i = 0; i <= numLines; i++) {
      const x = (i / numLines) * width;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
    }

    const selStartX = timeToX(selectionStart, width);
    const selEndX = timeToX(selectionEnd, width);
    const currentX = timeToX(currentTime, width);
    const amp = height / 2;

    // 1. Draw cached waveform peaks
    const { mins, maxs } = peaks;
    const drawWidth = Math.min(width, peaks.width);
    for (let i = 0; i < drawWidth; i++) {
      const yTop = (1 - maxs[i]) * amp;
      const yBottom = (1 - mins[i]) * amp;

      const isInsideSelection = i >= selStartX && i <= selEndX;
      const isPlayed = i <= currentX;

      if (isInsideSelection) {
        ctx.fillStyle = isPlayed ? '#a855f7' : '#c084fc';
      } else {
        ctx.fillStyle = isPlayed ? '#6366f1' : '#334155';
      }

      ctx.fillRect(i, yTop, 1, Math.max(1, yBottom - yTop));
    }

    // 2. Draw Selection Overlay
    ctx.fillStyle = 'rgba(168, 85, 247, 0.16)';
    ctx.fillRect(selStartX, 0, Math.max(0, selEndX - selStartX), height);

    // Selection boundary lines
    const drawHandle = (xPos: number, isActive: boolean, alignSide: 'left' | 'right') => {
      const clampedX = Math.max(1, Math.min(width - 1, xPos));
      ctx.strokeStyle = isActive ? '#f0abfc' : '#a855f7';
      ctx.lineWidth = isActive ? 3 : 2;
      ctx.beginPath();
      ctx.moveTo(clampedX, 0);
      ctx.lineTo(clampedX, height);
      ctx.stroke();

      // Larger, easy-to-grab pill handle (clamped inside canvas so edge handles are never cut off)
      const pillW = 16;
      const pillH = 34;
      const pillX = Math.max(2, Math.min(width - pillW - 2, clampedX - pillW / 2));
      const pillY = Math.round(height / 2 - pillH / 2);

      ctx.fillStyle = isActive ? '#d946ef' : '#a855f7';
      ctx.beginPath();
      ctx.roundRect(pillX, pillY, pillW, pillH, 6);
      ctx.fill();

      // Grip dots/bars inside pill
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(pillX + 5, pillY + 10, 2, 14);
      ctx.fillRect(pillX + 9, pillY + 10, 2, 14);

      // Small top indicator dot
      ctx.fillStyle = isActive ? '#f0abfc' : '#c084fc';
      ctx.beginPath();
      ctx.arc(clampedX, 6, 4, 0, Math.PI * 2);
      ctx.fill();

      // Live time badge while actively dragging
      if (isActive) {
        const label = formatTime(alignSide === 'left' ? selectionStart : selectionEnd);
        ctx.font = 'bold 11px ui-monospace, monospace';
        const textW = ctx.measureText(label).width + 12;
        const badgeX = Math.max(4, Math.min(width - textW - 4, clampedX - textW / 2));
        ctx.fillStyle = 'rgba(15, 23, 42, 0.92)';
        ctx.beginPath();
        ctx.roundRect(badgeX, 14, textW, 20, 5);
        ctx.fill();
        ctx.strokeStyle = '#d946ef';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#f5d0fe';
        ctx.fillText(label, badgeX + 6, 28);
      }
    };

    drawHandle(selStartX, activeDrag === 'start', 'left');
    drawHandle(selEndX, activeDrag === 'end', 'right');

    // 3. Draw Playhead line
    ctx.strokeStyle = '#f43f5e';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(currentX, 0);
    ctx.lineTo(currentX, height);
    ctx.stroke();

    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.moveTo(currentX - 5, 0);
    ctx.lineTo(currentX + 5, 0);
    ctx.lineTo(currentX, 8);
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }, [peaks, canvasSize, currentTime, selectionStart, selectionEnd, timeToX, activeDrag]);

  // Determine which target is under pointer (with generous 24px touch-friendly hit radius)
  const hitTestHandle = useCallback(
    (clientX: number): DragMode => {
      const canvas = canvasRef.current;
      if (!canvas) return null;
      const rect = canvas.getBoundingClientRect();
      const x = clientX - rect.left;
      const selStartX = timeToX(selectionRef.current.start, rect.width);
      const selEndX = timeToX(selectionRef.current.end, rect.width);

      const hitRadius = 24;
      const distStart = Math.abs(x - selStartX);
      const distEnd = Math.abs(x - selEndX);

      // Pick closer handle if pointer is within grab radius of either boundary
      if (distStart <= hitRadius || distEnd <= hitRadius) {
        return distStart <= distEnd ? 'start' : 'end';
      }

      // Inside selected region -> drag whole region (unless full track is selected)
      const isFullTrack =
        selectionRef.current.start <= 0.05 && selectionRef.current.end >= duration - 0.05;
      if (!isFullTrack && x > selStartX + hitRadius && x < selEndX - hitRadius) {
        return 'region';
      }

      return null;
    },
    [timeToX, duration]
  );

  // Window-level smooth move & release handlers so drag NEVER breaks when leaving canvas
  useEffect(() => {
    const handleWindowMove = (e: PointerEvent) => {
      const mode = dragModeRef.current;
      if (!mode) return;
      e.preventDefault();

      const minGap = Math.min(0.1, duration * 0.05);

      if (mode === 'start') {
        const curEnd = selectionRef.current.end;
        const newStart = Math.max(0, Math.min(xToTime(e.clientX), curEnd - minGap));
        selectionRef.current = { start: newStart, end: curEnd };
        onSelectionChangeRef.current(newStart, curEnd);
      } else if (mode === 'end') {
        const curStart = selectionRef.current.start;
        const newEnd = Math.min(duration, Math.max(xToTime(e.clientX), curStart + minGap));
        selectionRef.current = { start: curStart, end: newEnd };
        onSelectionChangeRef.current(curStart, newEnd);
      } else if (mode === 'region') {
        const canvas = canvasRef.current;
        if (!canvas) return;
        const rect = canvas.getBoundingClientRect();
        if (rect.width <= 0) return;

        const deltaX = e.clientX - dragOriginXRef.current;
        const deltaTime = (deltaX / rect.width) * duration;
        const regionLen = dragInitialEndRef.current - dragInitialStartRef.current;

        let newStart = dragInitialStartRef.current + deltaTime;
        let newEnd = dragInitialEndRef.current + deltaTime;

        if (newStart < 0) {
          newStart = 0;
          newEnd = regionLen;
        }
        if (newEnd > duration) {
          newEnd = duration;
          newStart = duration - regionLen;
        }
        selectionRef.current = { start: newStart, end: newEnd };
        onSelectionChangeRef.current(newStart, newEnd);
      }
    };

    const handleWindowUp = () => {
      if (!dragModeRef.current) return;
      dragModeRef.current = null;
      setActiveDrag(null);
      setCursorStyle('crosshair');
    };

    window.addEventListener('pointermove', handleWindowMove, { passive: false });
    window.addEventListener('pointerup', handleWindowUp);
    window.addEventListener('pointercancel', handleWindowUp);

    return () => {
      window.removeEventListener('pointermove', handleWindowMove);
      window.removeEventListener('pointerup', handleWindowUp);
      window.removeEventListener('pointercancel', handleWindowUp);
    };
  }, [duration, xToTime]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;

    dragOriginXRef.current = e.clientX;
    dragInitialStartRef.current = selectionRef.current.start;
    dragInitialEndRef.current = selectionRef.current.end;

    const hit = hitTestHandle(e.clientX);
    if (hit) {
      dragModeRef.current = hit;
      setActiveDrag(hit);
      setCursorStyle(hit === 'region' ? 'grabbing' : 'ew-resize');
      try {
        canvas.setPointerCapture(e.pointerId);
      } catch {}
      return;
    }

    // Otherwise, click to scrub playhead
    const clickTime = xToTime(e.clientX);
    setCurrentTime(clickTime);
    if (isPlaying) {
      playAudio(clickTime);
    }
  };

  const handleCanvasHover = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragModeRef.current) return;
    const hit = hitTestHandle(e.clientX);
    if (hit === 'start' || hit === 'end') {
      setCursorStyle('ew-resize');
    } else if (hit === 'region') {
      setCursorStyle('grab');
    } else {
      setCursorStyle('crosshair');
    }
  };

  // Keyboard shortcut: Space to play/pause
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePlay]);

  // Clean up playback on unmount
  useEffect(() => {
    return () => stopAudio();
  }, [stopAudio]);

  return (
    <div className="w-full bg-slate-900/90 border border-slate-800 rounded-3xl p-5 sm:p-6 shadow-2xl backdrop-blur-md">
      {/* Top Header: File info and Time readout */}
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 mb-4">
        <div>
          <h2 className="text-white font-semibold text-lg truncate max-w-md">{fileName}</h2>
          <div className="flex items-center space-x-3 text-xs text-slate-400 mt-0.5">
            <span>Duration: {formatTime(duration)}</span>
            <span>•</span>
            <span>{audioBuffer.numberOfChannels === 2 ? 'Stereo' : 'Mono'}</span>
            <span>•</span>
            <span>{audioBuffer.sampleRate} Hz</span>
          </div>
        </div>

        {/* Live Time Readout */}
        <div className="flex items-center space-x-2 bg-slate-950/80 px-4 py-2 rounded-xl border border-slate-800 font-mono text-sm">
          <span className="text-purple-400 font-bold">{formatTime(currentTime)}</span>
          <span className="text-slate-600">/</span>
          <span className="text-slate-400">{formatTime(duration)}</span>
        </div>
      </div>

      {/* Waveform Canvas Container (touch-none prevents mobile browser scroll stealing drags) */}
      <div
        ref={containerRef}
        className="relative w-full h-44 sm:h-52 bg-slate-950 rounded-2xl overflow-hidden border border-slate-800 select-none touch-none"
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handleCanvasHover}
          style={{ cursor: cursorStyle, touchAction: 'none' }}
          className="w-full h-full block touch-none select-none"
        />

        {/* Ruler Overlay / Markers */}
        <div className="absolute top-1 left-2 text-[10px] text-slate-500 font-mono select-none pointer-events-none">
          00:00
        </div>
        <div className="absolute top-1 right-2 text-[10px] text-slate-500 font-mono select-none pointer-events-none">
          {formatTime(duration)}
        </div>
      </div>

      {/* Region Selection Details & Inputs */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 bg-slate-950/60 p-3 rounded-2xl border border-slate-800/80">
        <div className="flex items-center space-x-2 text-xs text-slate-300">
          <Scissors className="w-4 h-4 text-purple-400" />
          <span className="font-medium">Selected Region:</span>
          <span className="font-mono text-purple-300 font-bold">
            {(selectionEnd - selectionStart).toFixed(2)}s
          </span>
        </div>

        <div className="flex items-center space-x-4 text-xs">
          <div className="flex items-center space-x-1.5">
            <span className="text-slate-400">Start:</span>
            <input
              type="number"
              step="0.1"
              min="0"
              max={selectionEnd - 0.1}
              value={Number(selectionStart.toFixed(2))}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                if (!isNaN(val) && val >= 0 && val < selectionEnd) {
                  onSelectionChange(val, selectionEnd);
                }
              }}
              className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-white font-mono text-center focus:outline-none focus:border-purple-500"
            />
            <span className="text-slate-500">s</span>
          </div>

          <div className="flex items-center space-x-1.5">
            <span className="text-slate-400">End:</span>
            <input
              type="number"
              step="0.1"
              min={selectionStart + 0.1}
              max={duration}
              value={Number(selectionEnd.toFixed(2))}
              onChange={(e) => {
                const val = parseFloat(e.target.value);
                if (!isNaN(val) && val > selectionStart && val <= duration) {
                  onSelectionChange(selectionStart, val);
                }
              }}
              className="w-16 bg-slate-900 border border-slate-700 rounded-lg px-2 py-1 text-white font-mono text-center focus:outline-none focus:border-purple-500"
            />
            <span className="text-slate-500">s</span>
          </div>

          <button
            onClick={() => onSelectionChange(0, duration)}
            className="text-[11px] px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 transition"
          >
            Select All
          </button>
        </div>
      </div>

      {/* Playback & Controls Bar */}
      <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center space-x-3">
          <button
            onClick={() => {
              stopAudio();
              setCurrentTime(0);
            }}
            className="p-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 transition shadow-sm"
            title="Rewind to start"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          <button
            onClick={togglePlay}
            className="flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-gradient-to-r from-purple-600 to-indigo-600 hover:from-purple-500 hover:to-indigo-500 text-white font-semibold transition shadow-lg shadow-purple-600/30 active:scale-95"
          >
            {isPlaying ? (
              <>
                <Pause className="w-4 h-4 fill-white" />
                <span>Pause</span>
              </>
            ) : (
              <>
                <Play className="w-4 h-4 fill-white" />
                <span>Play</span>
              </>
            )}
          </button>

          <button
            onClick={playSelection}
            className="flex items-center space-x-1.5 px-4 py-2.5 rounded-xl bg-purple-950/40 hover:bg-purple-900/50 border border-purple-800/60 text-purple-300 text-xs font-semibold transition"
            title="Play only the selected section"
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>Play Selection</span>
          </button>
        </div>

        <div className="flex items-center space-x-5">
          <div className="flex items-center space-x-2">
            <button
              onClick={toggleMute}
              className="text-slate-400 hover:text-white transition"
              title={isMuted ? 'Unmute' : 'Mute'}
            >
              {isMuted || volume === 0 ? (
                <VolumeX className="w-4 h-4 text-rose-400" />
              ) : (
                <Volume2 className="w-4 h-4" />
              )}
            </button>
            <input
              type="range"
              min="0"
              max="1"
              step="0.05"
              value={isMuted ? 0 : volume}
              onChange={(e) => handleVolumeChange(parseFloat(e.target.value))}
              className="w-20 h-1.5 bg-slate-800 rounded-lg appearance-none cursor-pointer accent-purple-500"
            />
          </div>
        </div>
      </div>
    </div>
  );
};
