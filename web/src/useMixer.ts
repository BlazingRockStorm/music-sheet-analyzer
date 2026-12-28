import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fileUrl } from './api';
import type { Job, StemInfo } from './types';

export interface ChannelState {
  volume: number;
  muted: boolean;
  solo: boolean;
}

export interface Mixer {
  ready: boolean;
  playing: boolean;
  duration: number;
  channels: Record<string, ChannelState>;
  play: () => void;
  pause: () => void;
  toggle: () => void;
  seek: (sec: number) => void;
  /** Read the playhead without re-rendering (for animation loops). */
  getTime: () => number;
  setChannel: (id: StemInfo['id'], patch: Partial<ChannelState>) => void;
}

/** Max tolerated drift between stems before a follower is re-aligned to the leader. */
const MAX_DRIFT_SEC = 0.06;

/**
 * Plays all stems in sync with one <audio> element per stem. The elements decode as they play, which
 * keeps memory low (decoded buffers for 6 stems of a long song would take ~1 GB); drift is corrected periodically.
 */
export function useMixer(job: Job): Mixer {
  const stems = job.result?.stems ?? [];
  const [channels, setChannels] = useState<Record<string, ChannelState>>(() =>
    Object.fromEntries(stems.map((s) => [s.id, { volume: 0.9, muted: false, solo: false }])),
  );
  const [playing, setPlaying] = useState(false);
  const [readyCount, setReadyCount] = useState(0);
  const elements = useRef<HTMLAudioElement[]>([]);

  const stemKey = stems.map((s) => s.file).join('|');
  useEffect(() => {
    const abort = new AbortController();
    const urls: string[] = [];
    const els = stems.map((s) => {
      const el = new Audio();
      el.preload = 'auto';
      el.addEventListener('canplay', () => setReadyCount((n) => n + 1), { once: true });
      // Load the whole file first: six streaming elements hold all the connections a browser allows per server,
      // and the sheet and every seek would wait for them.
      fetch(fileUrl(job, s.file), { signal: abort.signal })
        .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(`Could not load ${s.file} (${res.status})`))))
        .then((blob) => {
          if (abort.signal.aborted) return;
          el.src = URL.createObjectURL(blob);
          urls.push(el.src);
        })
        .catch((err) => {
          if (!abort.signal.aborted) console.error(err);
        });
      return el;
    });
    elements.current = els;
    setReadyCount(0);
    els[0]?.addEventListener('ended', () => {
      els.forEach((el) => el.pause());
      setPlaying(false);
    });
    return () => {
      abort.abort();
      els.forEach((el) => {
        el.pause();
        el.removeAttribute('src');
        el.load();
      });
      urls.forEach((url) => URL.revokeObjectURL(url));
      elements.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id, stemKey]);

  // Apply volume / mute / solo.
  useEffect(() => {
    const anySolo = Object.values(channels).some((c) => c.solo);
    stems.forEach((s, i) => {
      const c = channels[s.id];
      const el = elements.current[i];
      if (!c || !el) return;
      el.volume = c.muted || (anySolo && !c.solo) ? 0 : c.volume;
    });
  }, [channels, stems, readyCount]);

  // Keep followers aligned with the leader.
  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      const [leader, ...followers] = elements.current;
      if (!leader) return;
      for (const el of followers) {
        if (Math.abs(el.currentTime - leader.currentTime) > MAX_DRIFT_SEC) el.currentTime = leader.currentTime;
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [playing]);

  const getTime = useCallback(() => elements.current[0]?.currentTime ?? 0, []);

  const pause = useCallback(() => {
    elements.current.forEach((el) => el.pause());
    setPlaying(false);
  }, []);

  const play = useCallback(() => {
    const els = elements.current;
    if (els.length === 0) return;
    const t = els[0].ended ? 0 : els[0].currentTime;
    els.forEach((el) => (el.currentTime = t));
    Promise.all(els.map((el) => el.play()))
      .then(() => setPlaying(true))
      .catch(() => pause());
  }, [pause]);

  const seek = useCallback((sec: number) => {
    elements.current.forEach((el) => (el.currentTime = Math.max(0, sec)));
  }, []);

  const setChannel = useCallback((id: StemInfo['id'], patch: Partial<ChannelState>) => {
    setChannels((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
  }, []);

  return useMemo(
    () => ({
      ready: stems.length > 0 && readyCount >= stems.length,
      playing,
      duration: job.result?.durationSec ?? 0,
      channels,
      play,
      pause,
      toggle: () => (playing ? pause() : play()),
      seek,
      getTime,
      setChannel,
    }),
    [stems.length, readyCount, playing, job.result?.durationSec, channels, play, pause, seek, getTime, setChannel],
  );
}
