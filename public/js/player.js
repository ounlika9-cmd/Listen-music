import { getOfflineTrack } from './offlineStore.js';
import { normalizeArtistKey } from './queueHelpers.js';

export class BackgroundAudioEngine extends EventTarget {
  constructor() {
    super();
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.audio.playsInline = true;

    this.queue = [];
    this.currentIndex = -1;
    this.shuffle = localStorage.getItem('sorasound_shuffle') === 'true';
    this.repeat = localStorage.getItem('sorasound_repeat') || 'all'; // 'off' | 'all' | 'one'
    this.playbackRate = Number(localStorage.getItem('sorasound_rate')) || 1;
    this.audio.playbackRate = this.playbackRate;

    this.activeObjectUrls = [];
    this.sleepTimerMode = null; // null | 'track_end' | 'countdown'
    this.sleepEndsAt = null;
    this.sleepTimeoutId = null;

    this.#bindAudioEvents();
    this.#bindMediaSessionHandlers();
    this.#bindVisibilitySync();
  }

  get currentTrack() {
    if (this.currentIndex < 0 || this.currentIndex >= this.queue.length) {
      return null;
    }
    return this.queue[this.currentIndex];
  }

  get isPlaying() {
    return !this.audio.paused && !this.audio.ended;
  }

  get currentTime() {
    return Number.isFinite(this.audio.currentTime) ? this.audio.currentTime : 0;
  }

  get duration() {
    if (Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
      return this.audio.duration;
    }
    return this.currentTrack?.duration || 0;
  }

  setQueue(tracks, startTrackId = null) {
    this.queue = Array.isArray(tracks) ? [...tracks] : [];
    if (startTrackId) {
      const idx = this.queue.findIndex((t) => t.id === startTrackId);
      if (idx !== -1) {
        return this.playAt(idx);
      }
    }
    this.#emit('queuechange');
    return Promise.resolve();
  }

  enqueueNext(track) {
    if (!track) return;
    const existingIdx = this.queue.findIndex((t) => t.id === track.id);
    if (existingIdx !== -1 && existingIdx !== this.currentIndex) {
      this.queue.splice(existingIdx, 1);
      if (existingIdx < this.currentIndex) {
        this.currentIndex -= 1;
      }
    }
    const insertAt = this.currentIndex >= 0 ? this.currentIndex + 1 : 0;
    this.queue.splice(insertAt, 0, track);
    this.#emit('queuechange');
  }

  async playAt(index) {
    if (index < 0 || index >= this.queue.length) return;
    this.currentIndex = index;
    const track = this.queue[index];

    this.#revokeObjectUrls();

    let src = track.audioUrl || `/api/stream/${encodeURIComponent(track.id)}`;
    let artworkUrl = track.coverUrl || `${window.location.origin}/api/cover/${encodeURIComponent(track.id)}`;

    try {
      const offline = await getOfflineTrack(track.id);
      if (offline?.audioBlob) {
        const audioUrl = URL.createObjectURL(offline.audioBlob);
        this.activeObjectUrls.push(audioUrl);
        src = audioUrl;
      }
      if (offline?.coverBlob) {
        const coverUrl = URL.createObjectURL(offline.coverBlob);
        this.activeObjectUrls.push(coverUrl);
        artworkUrl = coverUrl;
      }
    } catch {
      // Fall back to streaming URL when IndexedDB is unavailable
    }

    this.audio.src = src;
    this.audio.playbackRate = this.playbackRate;
    this.#updateMediaMetadata(track, artworkUrl);
    this.#emit('trackchange', { track, index });

    try {
      await this.audio.play();
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('playcount', { track });
    } catch (err) {
      this.#emit('error', { message: err?.message || 'Playback interrupted' });
    }
  }

  async togglePlay() {
    if (!this.currentTrack) {
      if (this.queue.length > 0) {
        await this.playAt(0);
      }
      return;
    }

    if (this.audio.paused) {
      try {
        await this.audio.play();
        this.#setMediaPlaybackState('playing');
        this.#syncPositionState();
      } catch (err) {
        this.#emit('error', { message: err?.message || 'Could not resume audio' });
      }
    } else {
      this.audio.pause();
      this.#setMediaPlaybackState('paused');
      this.#syncPositionState();
    }
  }

  pause() {
    this.audio.pause();
    this.#setMediaPlaybackState('paused');
    this.#syncPositionState();
  }

  async next(fromAutoEnd = false) {
    if (this.queue.length === 0) return;

    if (fromAutoEnd && this.sleepTimerMode === 'track_end') {
      this.clearSleepTimer();
      this.pause();
      return;
    }

    if (fromAutoEnd && this.repeat === 'one') {
      this.audio.currentTime = 0;
      await this.audio.play().catch(() => {});
      this.#syncPositionState();
      return;
    }

    if (this.shuffle && this.queue.length > 1) {
      const currentArtist = normalizeArtistKey(this.currentTrack?.artist);
      const otherArtistIndices = [];
      const fallbackIndices = [];
      for (let i = 0; i < this.queue.length; i += 1) {
        if (i === this.currentIndex) continue;
        fallbackIndices.push(i);
        if (normalizeArtistKey(this.queue[i]?.artist) !== currentArtist) {
          otherArtistIndices.push(i);
        }
      }
      const pool = otherArtistIndices.length > 0 ? otherArtistIndices : fallbackIndices;
      const randIdx = pool[Math.floor(Math.random() * pool.length)];
      await this.playAt(randIdx);
      return;
    }

    const nextIndex = this.currentIndex + 1;
    if (nextIndex < this.queue.length) {
      await this.playAt(nextIndex);
    } else if (this.repeat === 'all') {
      await this.playAt(0);
    } else {
      this.pause();
      this.audio.currentTime = 0;
      this.#emit('timeupdate');
    }
  }

  async prev() {
    if (this.queue.length === 0) return;
    if (this.audio.currentTime > 3) {
      this.seekTo(0);
      return;
    }
    const prevIndex = this.currentIndex - 1;
    if (prevIndex >= 0) {
      await this.playAt(prevIndex);
    } else if (this.repeat === 'all') {
      await this.playAt(this.queue.length - 1);
    } else {
      this.seekTo(0);
    }
  }

  seekTo(seconds) {
    const dur = this.duration;
    if (!Number.isFinite(seconds)) return;
    const clamped = Math.max(0, dur > 0 ? Math.min(seconds, dur) : seconds);
    this.audio.currentTime = clamped;
    this.#syncPositionState();
    this.#emit('timeupdate');
  }

  setPlaybackRate(rate) {
    this.playbackRate = rate;
    this.audio.playbackRate = rate;
    localStorage.setItem('sorasound_rate', String(rate));
    this.#syncPositionState();
    this.#emit('settingschange');
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    localStorage.setItem('sorasound_shuffle', String(this.shuffle));
    this.#emit('settingschange');
    return this.shuffle;
  }

  cycleRepeat() {
    const order = ['all', 'one', 'off'];
    const idx = order.indexOf(this.repeat);
    this.repeat = order[(idx + 1) % order.length];
    localStorage.setItem('sorasound_repeat', this.repeat);
    this.#emit('settingschange');
    return this.repeat;
  }

  setSleepTimer(option) {
    this.clearSleepTimer(false);
    if (!option || option === 'off') {
      this.#emit('sleepchange');
      return;
    }

    if (option === 'track_end') {
      this.sleepTimerMode = 'track_end';
      this.sleepEndsAt = null;
      this.#emit('sleepchange');
      return;
    }

    const minutes = Number(option);
    if (Number.isFinite(minutes) && minutes > 0) {
      this.sleepTimerMode = 'countdown';
      this.sleepEndsAt = Date.now() + minutes * 60 * 1000;
      this.sleepTimeoutId = window.setTimeout(() => {
        this.pause();
        this.clearSleepTimer();
      }, minutes * 60 * 1000);
      this.#emit('sleepchange');
    }
  }

  clearSleepTimer(emitEvent = true) {
    if (this.sleepTimeoutId) {
      clearTimeout(this.sleepTimeoutId);
      this.sleepTimeoutId = null;
    }
    this.sleepTimerMode = null;
    this.sleepEndsAt = null;
    if (emitEvent) this.#emit('sleepchange');
  }

  getSleepRemainingText() {
    if (!this.sleepTimerMode) return null;
    if (this.sleepTimerMode === 'track_end') return 'track_end';
    const msLeft = Math.max(0, (this.sleepEndsAt || 0) - Date.now());
    const mins = Math.ceil(msLeft / 60000);
    return `${mins}m`;
  }

  syncUpdatedTrack(updatedTrack) {
    const idx = this.queue.findIndex((t) => t.id === updatedTrack.id);
    if (idx !== -1) {
      this.queue[idx] = updatedTrack;
      if (idx === this.currentIndex) {
        const coverUrl = updatedTrack.coverUrl || `${window.location.origin}/api/cover/${encodeURIComponent(updatedTrack.id)}`;
        this.#updateMediaMetadata(updatedTrack, coverUrl);
      }
      this.#emit('queuechange');
    }
  }

  removeTrackFromQueue(trackId) {
    const idx = this.queue.findIndex((t) => t.id === trackId);
    if (idx === -1) return;
    const wasCurrent = idx === this.currentIndex;
    this.queue.splice(idx, 1);
    if (wasCurrent) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
      this.currentIndex = -1;
      this.#setMediaPlaybackState('none');
      this.#emit('trackchange', { track: null, index: -1 });
    } else if (idx < this.currentIndex) {
      this.currentIndex -= 1;
    }
    this.#emit('queuechange');
  }

  #bindAudioEvents() {
    this.audio.addEventListener('play', () => {
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
    });

    this.audio.addEventListener('pause', () => {
      this.#setMediaPlaybackState('paused');
      this.#syncPositionState();
      this.#emit('statechange');
    });

    this.audio.addEventListener('loadedmetadata', () => {
      this.#syncPositionState();
      this.#emit('timeupdate');
    });

    this.audio.addEventListener('timeupdate', () => {
      this.#emit('timeupdate');
    });

    this.audio.addEventListener('ended', () => {
      this.next(true);
    });

    this.audio.addEventListener('error', () => {
      this.#emit('error', { message: 'Audio stream error' });
    });
  }

  #bindMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;

    const safeAction = (action, handler) => {
      try {
        ms.setActionHandler(action, handler);
      } catch {
        // Some browsers do not support every media session action (e.g., stop or seekto)
      }
    };

    safeAction('play', () => this.togglePlay());
    safeAction('pause', () => this.pause());
    safeAction('previoustrack', () => this.prev());
    safeAction('nexttrack', () => this.next(false));
    safeAction('seekbackward', (details) => {
      const offset = details?.seekOffset || 10;
      this.seekTo(this.currentTime - offset);
    });
    safeAction('seekforward', (details) => {
      const offset = details?.seekOffset || 10;
      this.seekTo(this.currentTime + offset);
    });
    safeAction('seekto', (details) => {
      if (details?.seekTime != null) {
        this.seekTo(details.seekTime);
      }
    });
    safeAction('stop', () => {
      this.pause();
      this.seekTo(0);
    });
  }

  #bindVisibilitySync() {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.currentTrack) {
        this.#syncPositionState();
        this.#emit('timeupdate');
        this.#emit('statechange');
      }
    });
  }

  #updateMediaMetadata(track, artworkUrl) {
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'SoraSound',
        artist: track.artist || 'SoraSound Music',
        album: track.album || 'YouTube MP3',
        artwork: [
          { src: artworkUrl, sizes: '96x96', type: 'image/jpeg' },
          { src: artworkUrl, sizes: '192x192', type: 'image/jpeg' },
          { src: artworkUrl, sizes: '512x512', type: 'image/jpeg' },
        ],
      });
    } catch {
      // Ignore MediaMetadata failures in restricted browsers
    }
  }

  #setMediaPlaybackState(state) {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = state;
    } catch {
      // Ignore
    }
  }

  #syncPositionState() {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') {
      return;
    }
    const dur = this.audio.duration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    const pos = Math.min(Math.max(0, this.audio.currentTime || 0), dur);
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: this.audio.playbackRate || 1,
        position: pos,
      });
    } catch {
      // Ignore invalid position errors during buffering
    }
  }

  #revokeObjectUrls() {
    for (const url of this.activeObjectUrls) {
      URL.revokeObjectURL(url);
    }
    this.activeObjectUrls = [];
  }

  #emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}
