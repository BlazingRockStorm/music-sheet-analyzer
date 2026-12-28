import { useEffect, useRef, useState } from 'react';
import { createMix, fileUrl } from '../api';
import { formatTime } from '../format';
import type { Mixer as MixerApi } from '../useMixer';
import type { Job, StemInfo } from '../types';

export function Mixer({ job, mixer }: { job: Job; mixer: MixerApi }) {
  const stems = job.result!.stems;
  const [time, setTime] = useState(0);
  const [mixing, setMixing] = useState(false);
  const [mixError, setMixError] = useState<string | null>(null);

  // What you hear is what gets mixed: everything not muted (or, with solos on, the soloed tracks).
  const anySolo = Object.values(mixer.channels).some((c) => c.solo);
  const audible = stems.filter((s) => {
    const c = mixer.channels[s.id];
    return c && !c.muted && (!anySolo || c.solo);
  });

  async function downloadMix() {
    setMixing(true);
    setMixError(null);
    try {
      const mix = await createMix(job.id, audible.map((s) => s.id));
      const silent = stems.filter((s) => !audible.includes(s));
      const label =
        audible.length === stems.length
          ? 'full mix'
          : silent.length === 1 && silent[0].id === 'vocals'
            ? 'instrumental'
            : mix.names.join(' + ');
      const link = document.createElement('a');
      link.href = `/files/${job.id}/${mix.file}`;
      link.download = `${job.title} (${label}).mp3`;
      link.click();
    } catch (err) {
      setMixError((err as Error).message);
    } finally {
      setMixing(false);
    }
  }

  // Drive the playhead display from the audio clock.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      setTime(mixer.getTime());
      raf = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(raf);
  }, [mixer]);

  // Space toggles playback (unless typing in a field).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (e.code !== 'Space' || ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(target.tagName)) return;
      e.preventDefault();
      mixer.toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mixer]);

  const progress = mixer.duration ? time / mixer.duration : 0;

  return (
    <section className="card mixer" aria-label="Stem mixer">
      <div className="transport">
        <button
          type="button"
          className="play-btn"
          onClick={mixer.toggle}
          disabled={!mixer.ready}
          aria-label={mixer.playing ? 'Pause' : 'Play'}
        >
          {mixer.playing ? (
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
              <rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor" />
              <rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden>
              <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" fill="currentColor" />
            </svg>
          )}
        </button>
        <span className="time">
          {formatTime(time)} <span className="muted">/ {formatTime(mixer.duration)}</span>
        </span>
        <input
          className="seek"
          type="range"
          min={0}
          max={mixer.duration}
          step={0.1}
          value={time}
          onChange={(e) => mixer.seek(Number(e.target.value))}
          aria-label="Seek"
          style={{ '--fill': `${progress * 100}%` } as React.CSSProperties}
        />
        {!mixer.ready && <span className="muted small">Loading stems…</span>}
        <button
          type="button"
          className="btn"
          onClick={() => void downloadMix()}
          disabled={mixing || audible.length === 0}
          title={audible.length ? `Mix and download: ${audible.map((s) => s.name).join(', ')}` : 'Unmute at least one track'}
        >
          {mixing ? 'Mixing…' : `Download mix (${audible.length})`}
        </button>
      </div>
      {mixError && <p className="form-error mix-error">{mixError}</p>}
      <p className="muted small mix-hint">
        The download is what you currently hear: mute a track to leave it out (mute Vocals for an instrumental), or solo the
        tracks you want. Mixes are kept on the server for 3 hours.
      </p>

      <Sections job={job} mixer={mixer} time={time} />

      <div className="tracks">
        {stems.map((stem) => (
          <Track key={stem.id} job={job} stem={stem} mixer={mixer} progress={progress} />
        ))}
      </div>
    </section>
  );
}

/** The parts of the song along the timeline; a click plays from there. */
function Sections({ job, mixer, time }: { job: Job; mixer: MixerApi; time: number }) {
  const sections = job.result!.sections ?? [];
  if (sections.length === 0) return null;
  return (
    <div className="sections" aria-label="Song sections">
      {sections.map((s) => (
        <button
          key={s.start}
          type="button"
          className={`section section-${s.kind} ${time >= s.start && time < s.end ? 'active' : ''}`}
          // A hair later: players round a seek down, which would land in the section before.
          onClick={() => mixer.seek(s.start + 0.02)}
          title={`${s.name}, ${formatTime(s.start)}–${formatTime(s.end)}. Named automatically from chords and voice.`}
        >
          <span>{s.name}</span>
          <span className="section-time">{formatTime(s.start)}</span>
        </button>
      ))}
    </div>
  );
}

function Track({ job, stem, mixer, progress }: { job: Job; stem: StemInfo; mixer: MixerApi; progress: number }) {
  const channel = mixer.channels[stem.id];
  const anySolo = Object.values(mixer.channels).some((c) => c.solo);
  const audible = !channel.muted && (!anySolo || channel.solo);

  return (
    <div className={`track ${audible ? '' : 'silent'}`} style={{ '--stem': stem.color } as React.CSSProperties}>
      <div className="track-info">
        <span className="swatch" />
        <span className="track-name">{stem.name}</span>
        {!stem.active && (
          <span className="track-note" title={`Stem level ${stem.levelDb} dB relative to the mix`}>
            not detected
          </span>
        )}
      </div>
      <div className="track-controls">
        <button
          type="button"
          className={`toggle ${channel.muted ? 'on mute' : ''}`}
          onClick={() => mixer.setChannel(stem.id, { muted: !channel.muted })}
          aria-pressed={channel.muted}
          title="Mute"
        >
          M
        </button>
        <button
          type="button"
          className={`toggle ${channel.solo ? 'on solo' : ''}`}
          onClick={() => mixer.setChannel(stem.id, { solo: !channel.solo })}
          aria-pressed={channel.solo}
          title="Solo"
        >
          S
        </button>
        <input
          type="range"
          className="volume"
          min={0}
          max={1}
          step={0.01}
          value={channel.volume}
          onChange={(e) => mixer.setChannel(stem.id, { volume: Number(e.target.value) })}
          aria-label={`${stem.name} volume`}
        />
      </div>
      <Waveform peaks={stem.peaks} progress={progress} onSeek={(f) => mixer.seek(f * mixer.duration)} />
      <a className="icon-link" href={fileUrl(job, stem.file)} download={`${job.title} - ${stem.name}.mp3`} title={`Download ${stem.name} stem`}>
        <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden>
          <path d="M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </a>
    </div>
  );
}

function drawPeaks(canvas: HTMLCanvasElement, peaks: number[], width: number, height: number, color: string) {
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${width}px`;
  canvas.width = Math.max(1, Math.round(width * dpr));
  canvas.height = Math.max(1, Math.round(height * dpr));
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = color;
  const step = 3 * dpr;
  const bars = Math.max(1, Math.floor(canvas.width / step));
  const mid = canvas.height / 2;
  for (let b = 0; b < bars; b++) {
    const from = Math.floor((b / bars) * peaks.length);
    const to = Math.max(from + 1, Math.floor(((b + 1) / bars) * peaks.length));
    let max = 0;
    for (let i = from; i < to && i < peaks.length; i++) max = Math.max(max, peaks[i]);
    const h = Math.max(dpr, (max / 255) * canvas.height * 0.95);
    ctx.fillRect(b * step, mid - h / 2, 2 * dpr, h);
  }
}

/** Static waveform drawn once per resize; playback progress is a clipped bright copy on top. */
function Waveform({ peaks, progress, onSeek }: { peaks: number[]; progress: number; onSeek: (fraction: number) => void }) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const playedRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const draw = () => {
      const { width, height } = wrap.getBoundingClientRect();
      const color = getComputedStyle(wrap).getPropertyValue('--stem').trim() || '#888';
      drawPeaks(baseRef.current!, peaks, width, height, color);
      drawPeaks(playedRef.current!, peaks, width, height, color);
    };
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(wrap);
    return () => observer.disconnect();
  }, [peaks]);

  return (
    <div
      ref={wrapRef}
      className="waveform"
      onClick={(e) => {
        const rect = e.currentTarget.getBoundingClientRect();
        onSeek((e.clientX - rect.left) / rect.width);
      }}
    >
      <canvas ref={baseRef} className="waveform-base" />
      <div className="waveform-played" style={{ width: `${progress * 100}%` }}>
        <canvas ref={playedRef} />
      </div>
    </div>
  );
}
