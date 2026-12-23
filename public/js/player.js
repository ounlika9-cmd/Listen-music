import { getOfflineTrack } from './offlineStore.js';
import { findNextPlayableIndex, findPrevPlayableIndex } from './queueHelpers.js';

const MAX_ARTWORK_DATA_URL_BYTES = 240 * 1024;
const MAX_CONSECUTIVE_SKIP_ERRORS = 25;

export class BackgroundAudioEngine extends EventTarget {
  constructor() {
    super();
    this.mainAudio = new Audio();
    this.mainAudio.preload = 'auto';
    this.mainAudio.playsInline = true;

    this.karaokeAudio = new Audio();
    this.karaokeAudio.preload = 'auto';
    this.karaokeAudio.playsInline = true;
    this.karaokeAudio.crossOrigin = 'anonymous';

    this.#attachAudioElementsToDom();

    this.karaokeEnabled = false;
    this.karaokeMode = localStorage.getItem('sorasound_karaoke_mode') || 'deep'; // 'deep' | 'balanced' | 'guide'
    const savedCut = Number(localStorage.getItem('sorasound_karaoke_cut'));
    this.karaokeVocalCut = Number.isFinite(savedCut) && savedCut >= 0 && savedCut <= 1 ? savedCut : 0.96;
    this.karaokeBassBoost = localStorage.getItem('sorasound_karaoke_bass') !== 'false';
    this.karaokeEngineType = 'none'; // 'worklet' | 'fallback' | 'none'

    this.karaokeCtx = null;
    this.karaokeSource = null;
    this.karaokeWorkletNode = null;
    this.karaokeBassNode = null;
    this.karaokePresenceNode = null;
    this.karaokeFallbackNodes = null;
    this._karaokeGraphPromise = null;
    this._karaokeDirectConnected = false;

    this.queue = [];
    this.currentIndex = -1;
    this.shuffle = localStorage.getItem('sorasound_shuffle') === 'true';
    this.repeat = localStorage.getItem('sorasound_repeat') || 'all'; // 'off' | 'all' | 'one'
    this.playbackRate = Number(localStorage.getItem('sorasound_rate')) || 1;
    this.mainAudio.playbackRate = this.playbackRate;
    this.karaokeAudio.playbackRate = this.playbackRate;

    // Offline & zero-gap pre-staging state
    this.offlineTrackIds = new Set();
    this.currentAudioBlobUrl = null;
    this.preloadedNext = null; // { trackId, index, audioUrl, isBlobUrl, artworkUrl, isOffline }
    this.preloadSeq = 0;
    this.stagedShuffleIndex = null;
    this.failedTrackIds = new Set();
    this.consecutiveErrorCount = 0;
    this.playRequestSeq = 0;
    this._retriedSeq = -1;

    // Playback intent, lock-screen & audio-focus interruption recovery state
    this.userPaused = false;
    this.shouldBePlaying = false;
    this.interruptedBySystem = false;
    this.interruptedAt = 0;
    this._isSwitchingTrack = false;
    this._lastKnownTime = 0;
    this._lastArtworkUrl = null;
    this._lastMediaMetadataSig = '';
    this._nearEndTimerId = null;
    this._advancingFromEndSeq = -1;
    this._stallTimerId = null;
    this._verifyAdvanceTimerId = null;
    this._interruptionRetryTimerId = null;
    this._gestureResumeHandler = null;
    this._isRecovering = false;

    this.sleepTimerMode = null; // null | 'track_end' | 'countdown'
    this.sleepEndsAt = null;
    this.sleepTimeoutId = null;

    this.#configureAudioSession();
    this.#bindAudioSessionEvents();
    this.#bindAudioEvents(this.mainAudio);
    this.#bindAudioEvents(this.karaokeAudio);
    this.#bindMediaSessionHandlers();
    this.#bindVisibilitySync();
  }

  get activeUsesStudioInstrumental() {
    return Boolean(
      this.karaokeEnabled &&
      this.currentTrack?.hasInstrumental &&
      this.currentTrack?.instrumentalUrl &&
      !this.#isDeviceOffline()
    );
  }

  get activeUsesWorklet() {
    return this.karaokeEnabled && !this.activeUsesStudioInstrumental;
  }

  get audio() {
    return this.activeUsesWorklet ? this.karaokeAudio : this.mainAudio;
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

  setOfflineIds(ids) {
    this.offlineTrackIds = ids instanceof Set ? new Set(ids) : new Set(Array.isArray(ids) ? ids : []);
    if (this.currentTrack && !this.preloadedNext) {
      this.#prepareNextTrack();
    }
  }

  setQueue(tracks, startTrackId = null) {
    this.queue = Array.isArray(tracks) ? [...tracks] : [];
    this.failedTrackIds.clear();
    this.consecutiveErrorCount = 0;
    this.#clearPreloadedNext();
    this.stagedShuffleIndex = null;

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
    this.#clearPreloadedNext();
    this.stagedShuffleIndex = null;
    this.#emit('queuechange');
    if (this.currentTrack) {
      this.#prepareNextTrack();
    }
  }

  async playAt(index, options = {}) {
    if (index < 0 || index >= this.queue.length) return;
    const { fromAutoSkip = false, fromAutoAdvance = false, startTime = 0 } = options;

    const reqSeq = ++this.playRequestSeq;
    this.#clearRecoveryTimers();
    this._advancingFromEndSeq = -1;
    this._isSwitchingTrack = true;
    this.userPaused = false;
    this.interruptedBySystem = false;
    this.shouldBePlaying = true;
    this.#disarmOneTimeGestureResume();

    if (!fromAutoSkip) {
      this.failedTrackIds.clear();
      this.consecutiveErrorCount = 0;
    }

    const prevEl = this.audio;
    this.currentIndex = index;
    this._lastKnownTime = Math.max(0, Number(startTime) || 0);
    const track = this.queue[index];

    // Pause whichever element is no longer active so switching between Studio Instrumental
    // (mainAudio) and STFT Pro (karaokeAudio) never leaves two tracks playing at once.
    const activeEl = this.audio;
    if (prevEl !== activeEl) {
      prevEl.pause();
    }
    const inactiveEl = activeEl === this.mainAudio ? this.karaokeAudio : this.mainAudio;
    inactiveEl.pause();

    this.#configureAudioSession();
    this.#bindMediaSessionHandlers();

    const canUsePreloaded =
      this.preloadedNext &&
      this.preloadedNext.trackId === track.id &&
      !this.activeUsesStudioInstrumental &&
      (!this.activeUsesWorklet || Boolean(this.karaokeCtx));

    if (canUsePreloaded) {
      // FAST ZERO-GAP SYNCHRONOUS PATH: zero `await` between track end and `activeEl.play()`!
      const staged = this.preloadedNext;
      this.preloadedNext = null;
      this.stagedShuffleIndex = null;

      const prevBlobUrl = this.currentAudioBlobUrl;
      this.currentAudioBlobUrl = staged.isBlobUrl ? staged.audioUrl : null;

      const finalSrc = this.activeUsesWorklet
        ? this.#buildKaraokeSrc(staged.audioUrl)
        : staged.audioUrl;

      if (this.activeUsesWorklet) {
        this.karaokeWorkletNode?.port?.postMessage({ type: 'reset' });
        this.#resumeKaraokeContextNonBlocking();
      }

      activeEl.muted = false;
      activeEl.volume = 1;
      activeEl.src = finalSrc;
      activeEl.playbackRate = this.playbackRate;
      if (startTime > 0) {
        this.#seekWhenReady(activeEl, startTime);
      }

      this.#updateMediaMetadata(track, staged.artworkUrl);
      this.#emit('trackchange', { track, index });

      const playPromise = activeEl.play();

      // Revoke the previous audio blob URL only AFTER the element switched to the new source
      if (prevBlobUrl && prevBlobUrl !== this.currentAudioBlobUrl) {
        URL.revokeObjectURL(prevBlobUrl);
      }

      await this.#awaitPlayStart(playPromise, {
        reqSeq,
        track,
        startTime,
        fromAutoAdvance,
      });
      return;
    }

    // Standard async resolution path (when user jumps to a non-preloaded track)
    this.#clearPreloadedNext();
    this.stagedShuffleIndex = null;

    const resolved = await this.#resolveTrackSource(track);
    if (reqSeq !== this.playRequestSeq) {
      if (resolved.isBlobUrl && resolved.audioUrl) {
        URL.revokeObjectURL(resolved.audioUrl);
      }
      return;
    }

    // When device is offline and this track isn't saved in IndexedDB, immediately skip to an offline track
    if (this.#isDeviceOffline() && !resolved.isOffline) {
      this._isSwitchingTrack = false;
      await this.#handlePlaybackFailure(track, new Error('Track not cached offline'), {
        fromAutoAdvance: true,
        skipReloadRetry: true,
      });
      return;
    }

    if (this.activeUsesWorklet) {
      try {
        await this.#ensureKaraokeGraph();
        this.karaokeWorkletNode?.port?.postMessage({ type: 'reset' });
      } catch {
        // Ignore karaoke graph errors and fall back to audio element
      }
      if (reqSeq !== this.playRequestSeq) {
        if (resolved.isBlobUrl && resolved.audioUrl) {
          URL.revokeObjectURL(resolved.audioUrl);
        }
        return;
      }
    }

    const prevBlobUrl = this.currentAudioBlobUrl;
    this.currentAudioBlobUrl = resolved.isBlobUrl ? resolved.audioUrl : null;

    const targetEl = this.audio;
    targetEl.muted = false;
    targetEl.volume = 1;
    targetEl.src = this.activeUsesStudioInstrumental
      ? track.instrumentalUrl
      : this.activeUsesWorklet
        ? this.#buildKaraokeSrc(resolved.audioUrl)
        : resolved.audioUrl;
    targetEl.playbackRate = this.playbackRate;
    if (startTime > 0) {
      this.#seekWhenReady(targetEl, startTime);
    }

    this.#updateMediaMetadata(track, resolved.artworkUrl);
    this.#emit('trackchange', { track, index });

    const playPromise = targetEl.play();

    if (prevBlobUrl && prevBlobUrl !== this.currentAudioBlobUrl) {
      URL.revokeObjectURL(prevBlobUrl);
    }

    await this.#awaitPlayStart(playPromise, {
      reqSeq,
      track,
      startTime,
      fromAutoAdvance,
    });
  }

  /**
   * Explicit play/resume handler — used by Lock Screen / MediaSession `'play'`,
   * interruption recovery, and `togglePlay()`. Never toggles back to pause!
   */
  async play({ fromMediaSession = false, fromInterruptionRecovery = false } = {}) {
    if (!this.currentTrack) {
      if (this.queue.length > 0) {
        await this.playAt(0);
      }
      return;
    }

    this.userPaused = false;
    this.shouldBePlaying = true;
    this.interruptedBySystem = false;
    this.#disarmOneTimeGestureResume();
    this.#clearInterruptionRetryTimer();

    this.#configureAudioSession();
    this.#bindMediaSessionHandlers();
    this.#refreshCurrentMediaMetadata();

    if (this.activeUsesWorklet) {
      if (!this.karaokeCtx) {
        this.#ensureKaraokeGraph().catch(() => {});
      } else {
        this.#resumeKaraokeContextNonBlocking();
      }
    }

    const activeEl = this.audio;
    activeEl.muted = false;
    activeEl.volume = 1;
    activeEl.playbackRate = this.playbackRate;

    // If audio is already playing (e.g. OS auto-unpaused before invoking MediaSession 'play'),
    // keep it playing and ensure sound/metadata are synced instead of toggling to pause!
    if (!activeEl.paused && !activeEl.ended) {
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
      this.#schedulePlaybackProgressCheck(activeEl.currentTime);
      return;
    }

    const savedTime =
      Number.isFinite(activeEl.currentTime) && activeEl.currentTime > 0
        ? activeEl.currentTime
        : this._lastKnownTime || 0;

    // If the browser cleared/errored the media pipeline while paused on the lock screen, reload cleanly
    if (
      !activeEl.src ||
      activeEl.error ||
      activeEl.networkState === 3 // HTMLMediaElement.NETWORK_NO_SOURCE
    ) {
      await this.#reloadCurrentTrackAtSavedPosition(savedTime, { fromInterruptionRecovery });
      return;
    }

    if (activeEl.ended) {
      activeEl.currentTime = 0;
    }

    const startPos = Number.isFinite(activeEl.currentTime) ? activeEl.currentTime : savedTime;

    // Call `activeEl.play()` synchronously inside the user/lock-screen gesture turn!
    try {
      await activeEl.play();
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
      this.#schedulePlaybackProgressCheck(startPos);
      if (!this.preloadedNext) {
        this.#prepareNextTrack();
      }
    } catch (err) {
      if (err?.name === 'AbortError') return;

      if (fromInterruptionRecovery && err?.name === 'NotAllowedError') {
        // Browser requires a foreground touch after a long external video interruption;
        // resume silently on the very first touch anywhere on screen.
        this.interruptedBySystem = true;
        this.#armOneTimeGestureResume();
        this.#setMediaPlaybackState('paused');
        this.#emit('statechange');
        return;
      }

      // Lock-screen / background resume fallback: socket or hardware audio decoder may have been
      // reclaimed while paused -> reload the current track from offline cache or network at savedTime.
      const recovered = await this.#reloadCurrentTrackAtSavedPosition(savedTime, {
        fromInterruptionRecovery: fromInterruptionRecovery || fromMediaSession,
      });
      if (!recovered && !fromInterruptionRecovery) {
        this.#setMediaPlaybackState('paused');
        this.#emit('statechange');
        this.#emit('error', { message: err?.message || 'Could not resume audio' });
      }
    }
  }

  async toggleKaraoke() {
    const fromEl = this.audio;
    const nextEnabled = !this.karaokeEnabled;
    const pos = Number.isFinite(fromEl.currentTime) ? fromEl.currentTime : 0;
    const wasPlaying = !fromEl.paused && !fromEl.ended;
    const track = this.currentTrack;
    const originalSrc =
      this.currentAudioBlobUrl ||
      track?.audioUrl ||
      (track ? `/api/stream/${encodeURIComponent(track.id)}` : this.#stripKaraokeParam(fromEl.src));

    this._isSwitchingTrack = true;
    fromEl.pause();
    this.karaokeEnabled = nextEnabled;

    const usesStudio = this.activeUsesStudioInstrumental;
    const usesWorklet = this.activeUsesWorklet;

    // Unlock AudioContext + MediaElementAudioSource synchronously inside the tap gesture
    // when STFT Worklet mode is needed, so iOS Safari never drops audio after an await.
    if (usesWorklet) {
      this.#initKaraokeContextSync();
    }

    const toEl = this.audio;
    let playPromise = null;

    if (originalSrc) {
      const targetSrc = nextEnabled
        ? usesStudio
          ? track.instrumentalUrl
          : this.#buildKaraokeSrc(originalSrc)
        : originalSrc;
      const srcChanged = toEl.src !== new URL(targetSrc, window.location.origin).href;
      if (srcChanged) {
        toEl.src = targetSrc;
      }
      if (usesWorklet) {
        this.karaokeWorkletNode?.port?.postMessage({ type: 'reset' });
        this.#resumeKaraokeContextNonBlocking();
      }
      if (pos > 0) {
        this.#seekWhenReady(toEl, pos, { forceWait: srcChanged });
      }
      toEl.playbackRate = this.playbackRate;
      toEl.muted = false;
      toEl.volume = 1;
      if (wasPlaying) {
        this.userPaused = false;
        this.shouldBePlaying = true;
        playPromise = toEl.play();
      }
    }

    if (usesWorklet) {
      try {
        await this.#ensureKaraokeGraph();
      } catch (err) {
        this.#emit('error', { message: err?.message || 'Could not start karaoke DSP' });
      }
    }

    if (playPromise) {
      try {
        await playPromise;
      } catch (err) {
        if (err?.name === 'NotAllowedError') {
          this.interruptedBySystem = true;
          this.#armOneTimeGestureResume();
        } else if (err?.name !== 'AbortError') {
          this.#emit('error', { message: err?.message || 'Could not switch audio mode' });
        }
      }
    }

    this._isSwitchingTrack = false;
    this.#syncPositionState();
    this.#emit('settingschange');
    this.#emit('statechange');
    return this.karaokeEnabled;
  }

  setKaraokeMode(mode) {
    const presets = {
      deep: 0.96,
      balanced: 0.9,
      guide: 0.65,
    };
    const nextMode = presets[mode] !== undefined ? mode : 'deep';
    this.karaokeMode = nextMode;
    this.karaokeVocalCut = presets[nextMode];
    localStorage.setItem('sorasound_karaoke_mode', nextMode);
    localStorage.setItem('sorasound_karaoke_cut', String(this.karaokeVocalCut));
    this.#applyKaraokeParams();
    this.#emit('settingschange');
  }

  setKaraokeVocalCut(value) {
    const clamped = Math.max(0, Math.min(1, Number(value) || 0));
    this.karaokeVocalCut = clamped;
    localStorage.setItem('sorasound_karaoke_cut', String(clamped));
    this.#applyKaraokeParams();
    this.#emit('settingschange');
  }

  toggleKaraokeBassBoost() {
    this.karaokeBassBoost = !this.karaokeBassBoost;
    localStorage.setItem('sorasound_karaoke_bass', String(this.karaokeBassBoost));
    this.#applyKaraokeParams();
    this.#emit('settingschange');
    return this.karaokeBassBoost;
  }

  async togglePlay() {
    if (!this.currentTrack) {
      if (this.queue.length > 0) {
        await this.playAt(0);
      }
      return;
    }

    if (this.audio.paused || this.audio.ended) {
      await this.play();
    } else {
      this.pause({ byUser: true });
    }
  }

  pause({ byUser = true } = {}) {
    if (Number.isFinite(this.audio.currentTime) && this.audio.currentTime > 0) {
      this._lastKnownTime = this.audio.currentTime;
    }
    if (byUser) {
      this.userPaused = true;
      this.shouldBePlaying = false;
      this.interruptedBySystem = false;
      this.#disarmOneTimeGestureResume();
    }
    this.#clearRecoveryTimers();
    this.audio.pause();
    this.#setMediaPlaybackState('paused');
    this.#syncPositionState();
    this.#bindMediaSessionHandlers();
    this.#refreshCurrentMediaMetadata();
    this.#emit('statechange');
  }

  async next(fromAutoEnd = false) {
    if (this.queue.length === 0) return;

    if (fromAutoEnd && this.sleepTimerMode === 'track_end') {
      this.clearSleepTimer();
      this.pause({ byUser: true });
      return;
    }

    if (fromAutoEnd && this.repeat === 'one') {
      this._advancingFromEndSeq = -1;
      this.audio.currentTime = 0;
      this._lastKnownTime = 0;
      await this.audio.play().catch(() => this.#reloadCurrentTrackAtSavedPosition(0));
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      return;
    }

    const nextIndex = this.#pickNextIndex({ useStagedShuffle: true });
    if (nextIndex >= 0) {
      await this.playAt(nextIndex, { fromAutoAdvance: fromAutoEnd });
    } else {
      this.pause({ byUser: true });
      this.audio.currentTime = 0;
      this._lastKnownTime = 0;
      this.#emit('timeupdate');
    }
  }

  async prev() {
    if (this.queue.length === 0) return;
    if (this.audio.currentTime > 3) {
      this.seekTo(0);
      return;
    }
    const prevIndex = findPrevPlayableIndex({
      queue: this.queue,
      currentIndex: this.currentIndex,
      repeat: this.repeat,
      isOffline: this.#isDeviceOffline(),
      offlineIds: this.offlineTrackIds,
      skipIds: this.failedTrackIds,
    });
    if (prevIndex >= 0) {
      await this.playAt(prevIndex);
    } else {
      this.seekTo(0);
    }
  }

  seekTo(seconds) {
    const dur = this.duration;
    if (!Number.isFinite(seconds)) return;
    const clamped = Math.max(0, dur > 0 ? Math.min(seconds, dur) : seconds);
    this.#clearNearEndTimer();
    this.audio.currentTime = clamped;
    this._lastKnownTime = clamped;
    this.#syncPositionState();
    this.#emit('timeupdate');
  }

  setPlaybackRate(rate) {
    this.playbackRate = rate;
    this.mainAudio.playbackRate = rate;
    this.karaokeAudio.playbackRate = rate;
    localStorage.setItem('sorasound_rate', String(rate));
    this.#syncPositionState();
    this.#emit('settingschange');
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    localStorage.setItem('sorasound_shuffle', String(this.shuffle));
    this.#clearPreloadedNext();
    this.stagedShuffleIndex = null;
    if (this.currentTrack) {
      this.#prepareNextTrack();
    }
    this.#emit('settingschange');
    return this.shuffle;
  }

  cycleRepeat() {
    const order = ['all', 'one', 'off'];
    const idx = order.indexOf(this.repeat);
    this.repeat = order[(idx + 1) % order.length];
    localStorage.setItem('sorasound_repeat', this.repeat);
    this.#clearPreloadedNext();
    if (this.currentTrack) {
      this.#prepareNextTrack();
    }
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
        this.pause({ byUser: true });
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
    if (!updatedTrack?.id) return;
    const idx = this.queue.findIndex((t) => t.id === updatedTrack.id);
    if (idx === -1) return;

    const prev = this.queue[idx];
    this.queue[idx] = { ...prev, ...updatedTrack };

    const titleChanged = prev?.title !== updatedTrack.title;
    const artistChanged = prev?.artist !== updatedTrack.artist;
    const albumChanged = prev?.album !== updatedTrack.album;
    const coverChanged = Boolean(updatedTrack.coverUrl && prev?.coverUrl !== updatedTrack.coverUrl);
    const durationChanged = (Number(prev?.duration) || 0) !== (Number(updatedTrack.duration) || 0);

    // Avoid touching navigator.mediaSession.metadata or rebuilding the queue when only
    // non-audio metadata (like lyrics or favorite) changed — resetting MediaMetadata mid-playback
    // can interrupt/mute audio on iOS Safari and overwrites cached offline artwork data URLs.
    if (idx === this.currentIndex && (titleChanged || artistChanged || albumChanged || coverChanged)) {
      const coverUrl = coverChanged
        ? updatedTrack.coverUrl
        : this._lastArtworkUrl ||
          updatedTrack.coverUrl ||
          `${window.location.origin}/api/cover/${encodeURIComponent(updatedTrack.id)}`;
      this.#updateMediaMetadata(this.queue[idx], coverUrl, { force: true });
      if (this.isPlaying) {
        this.#setMediaPlaybackState('playing');
      }
    }

    if (titleChanged || durationChanged) {
      this.#emit('queuechange');
    }
  }

  /**
   * Ensures active audio output stays audible after non-playback UI actions (such as AI lyrics
   * generation or opening/closing the lyrics editor modal & mobile keyboard). Never starts
   * playback if the user intentionally paused.
   */
  ensurePlaybackActive() {
    if (!this.currentTrack || this.userPaused || !this.shouldBePlaying || this._isSwitchingTrack) {
      return;
    }
    const activeEl = this.audio;
    activeEl.muted = false;
    activeEl.volume = 1;
    if (this.activeUsesWorklet) {
      this.#resumeKaraokeContextNonBlocking();
    }
    if (activeEl.paused && !activeEl.ended) {
      this.play({ fromInterruptionRecovery: true }).catch(() => {});
    }
  }

  removeTrackFromQueue(trackId) {
    const idx = this.queue.findIndex((t) => t.id === trackId);
    if (idx === -1) return;
    const wasCurrent = idx === this.currentIndex;
    this.queue.splice(idx, 1);
    this.#clearPreloadedNext();
    this.stagedShuffleIndex = null;
    if (wasCurrent) {
      this.userPaused = true;
      this.shouldBePlaying = false;
      this.interruptedBySystem = false;
      this.#clearRecoveryTimers();
      this.mainAudio.pause();
      this.mainAudio.removeAttribute('src');
      this.mainAudio.load();
      this.karaokeAudio.pause();
      this.karaokeAudio.removeAttribute('src');
      this.karaokeAudio.load();
      this.#revokeCurrentAudioBlobUrl();
      this.currentIndex = -1;
      this.#setMediaPlaybackState('none');
      this.#emit('trackchange', { track: null, index: -1 });
    } else if (idx < this.currentIndex) {
      this.currentIndex -= 1;
    }
    this.#emit('queuechange');
    if (this.currentTrack) {
      this.#prepareNextTrack();
    }
  }

  /* INTERNAL PLAYBACK, PRE-STAGING & RECOVERY HELPERS */

  #attachAudioElementsToDom() {
    if (typeof document === 'undefined' || !document.body) return;
    const host = document.createElement('div');
    host.setAttribute('aria-hidden', 'true');
    host.style.cssText =
      'position:fixed;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;';
    for (const el of [this.mainAudio, this.karaokeAudio]) {
      el.setAttribute('playsinline', '');
      el.setAttribute('webkit-playsinline', '');
      el.setAttribute('x-webkit-airplay', 'allow');
      host.appendChild(el);
    }
    document.body.appendChild(host);
  }

  #configureAudioSession() {
    try {
      if ('audioSession' in navigator && navigator.audioSession) {
        if (navigator.audioSession.type !== 'playback') {
          navigator.audioSession.type = 'playback';
        }
      }
    } catch {
      // Ignore on browsers without AudioSession API
    }
  }

  #bindAudioSessionEvents() {
    try {
      const session = 'audioSession' in navigator ? navigator.audioSession : null;
      if (!session || typeof session.addEventListener !== 'function') return;
      let prevState = session.state || 'inactive';
      session.addEventListener('statechange', () => {
        const nextState = session.state;
        const wasInterrupted = prevState === 'interrupted';
        prevState = nextState;

        if (nextState === 'interrupted') {
          if (!this.userPaused && this.shouldBePlaying && this.currentTrack) {
            this.interruptedBySystem = true;
            this.interruptedAt = Date.now();
          }
        } else if (nextState === 'active' || (wasInterrupted && nextState === 'inactive')) {
          // On iOS Safari, ending an external audio interruption transitions state from
          // 'interrupted' -> 'inactive' (when <audio> is paused) or 'active'.
          if (this.interruptedBySystem && !this.userPaused && this.currentTrack) {
            this.#attemptInterruptionRecovery('audiosession');
            this.#scheduleInterruptionRetry('audiosession-delayed', 260);
          } else if (this.activeUsesWorklet && !this.audio.paused) {
            this.#resumeKaraokeContextNonBlocking();
          }
        }
      });
    } catch {
      // Ignore unsupported AudioSession events
    }
  }

  #isDeviceOffline() {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  #pickNextIndex({ useStagedShuffle = false } = {}) {
    if (this.queue.length === 0) return -1;

    if (useStagedShuffle && this.shuffle && this.stagedShuffleIndex !== null) {
      const idx = this.stagedShuffleIndex;
      const tr = this.queue[idx];
      const offline = this.#isDeviceOffline();
      const validOffline =
        !offline || this.offlineTrackIds.size === 0 || (tr && this.offlineTrackIds.has(tr.id));
      if (
        idx >= 0 &&
        idx < this.queue.length &&
        idx !== this.currentIndex &&
        tr &&
        !this.failedTrackIds.has(tr.id) &&
        validOffline
      ) {
        return idx;
      }
      this.stagedShuffleIndex = null;
    }

    return findNextPlayableIndex({
      queue: this.queue,
      currentIndex: this.currentIndex,
      shuffle: this.shuffle,
      repeat: this.repeat === 'one' ? 'all' : this.repeat,
      isOffline: this.#isDeviceOffline(),
      offlineIds: this.offlineTrackIds,
      skipIds: this.failedTrackIds,
    });
  }

  async #resolveTrackSource(track) {
    const fallbackArtwork = `${window.location.origin}/icons/icon-192.png`;
    let audioUrl = track.audioUrl || `/api/stream/${encodeURIComponent(track.id)}`;
    let artworkUrl = this.#isDeviceOffline()
      ? fallbackArtwork
      : track.coverUrl || `${window.location.origin}/api/cover/${encodeURIComponent(track.id)}`;
    let isBlobUrl = false;
    let isOffline = false;

    try {
      const offline = await getOfflineTrack(track.id);
      if (offline?.audioBlob && offline.audioBlob.size > 0) {
        audioUrl = URL.createObjectURL(offline.audioBlob);
        isBlobUrl = true;
        isOffline = true;
        this.offlineTrackIds.add(track.id);
      }
      if (offline?.coverBlob && offline.coverBlob.size > 0 && offline.coverBlob.size <= MAX_ARTWORK_DATA_URL_BYTES) {
        // Use a stable data URL for MediaSession artwork so revoking object URLs never breaks lock-screen UI
        const dataUrl = await blobToDataUrl(offline.coverBlob);
        if (dataUrl) {
          artworkUrl = dataUrl;
        }
      }
    } catch {
      // Fall back to streaming URL when IndexedDB is unavailable
    }

    return { audioUrl, artworkUrl, isBlobUrl, isOffline };
  }

  /**
   * Pre-stages the upcoming track's offline Blob URL while the current track is still
   * playing so that when `ended` fires in the background, track switching happens
   * synchronously with ZERO async IndexedDB gap.
   */
  async #prepareNextTrack() {
    if (this.queue.length === 0 || this.currentIndex < 0) return;
    if (this.repeat === 'one') {
      this.#clearPreloadedNext();
      return;
    }

    const nextIdx = this.#pickNextIndex({ useStagedShuffle: true });
    if (nextIdx < 0 || nextIdx >= this.queue.length) {
      this.#clearPreloadedNext();
      return;
    }

    const nextTrack = this.queue[nextIdx];
    if (!nextTrack) return;

    if (this.shuffle) {
      this.stagedShuffleIndex = nextIdx;
    }

    if (
      this.preloadedNext &&
      this.preloadedNext.trackId === nextTrack.id &&
      this.preloadedNext.index === nextIdx
    ) {
      return;
    }

    const myPreloadSeq = ++this.preloadSeq;
    const resolved = await this.#resolveTrackSource(nextTrack);

    if (myPreloadSeq !== this.preloadSeq) {
      if (resolved.isBlobUrl && resolved.audioUrl) {
        URL.revokeObjectURL(resolved.audioUrl);
      }
      return;
    }

    if (this.#isDeviceOffline() && !resolved.isOffline) {
      if (resolved.isBlobUrl && resolved.audioUrl) {
        URL.revokeObjectURL(resolved.audioUrl);
      }
      this.offlineTrackIds.delete(nextTrack.id);
      return;
    }

    this.#clearPreloadedNext();
    this.preloadedNext = {
      trackId: nextTrack.id,
      index: nextIdx,
      audioUrl: resolved.audioUrl,
      isBlobUrl: resolved.isBlobUrl,
      artworkUrl: resolved.artworkUrl,
      isOffline: resolved.isOffline,
    };
  }

  async #awaitPlayStart(playPromise, { reqSeq, track, startTime, fromAutoAdvance }) {
    try {
      await playPromise;
      if (reqSeq !== this.playRequestSeq) return;
      this._isSwitchingTrack = false;
      this.consecutiveErrorCount = 0;
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
      this.#emit('playcount', { track });
      this.#schedulePlaybackProgressCheck(startTime);
      this.#prepareNextTrack();
    } catch (err) {
      if (reqSeq !== this.playRequestSeq) return;
      this._isSwitchingTrack = false;
      if (err?.name === 'AbortError') return;

      if (err?.name === 'NotAllowedError') {
        this.interruptedBySystem = true;
        this.#armOneTimeGestureResume();
        this.#setMediaPlaybackState('paused');
        this.#emit('statechange');
        if (!fromAutoAdvance) {
          this.#emit('error', { message: err?.message || 'Playback interrupted' });
        }
        return;
      }

      await this.#handlePlaybackFailure(track, err, { fromAutoAdvance });
    }
  }

  async #handlePlaybackFailure(track, err, { fromAutoAdvance = false, skipReloadRetry = false } = {}) {
    if (this.userPaused || !this.shouldBePlaying) return;

    const currentSeq = this.playRequestSeq;

    // First try reloading the same track once (recovers transient decoder/IDB hiccups)
    if (!skipReloadRetry && track && this._retriedSeq !== currentSeq) {
      this._retriedSeq = currentSeq;
      const recovered = await this.#reloadCurrentTrackAtSavedPosition(this._lastKnownTime, {
        fromInterruptionRecovery: true,
      });
      if (recovered) return;
    }

    if (track?.id) {
      this.failedTrackIds.add(track.id);
      if (this.#isDeviceOffline()) {
        this.offlineTrackIds.delete(track.id);
      }
    }
    this.consecutiveErrorCount += 1;

    const maxSkips = Math.min(this.queue.length, MAX_CONSECUTIVE_SKIP_ERRORS);
    if (this.queue.length > 1 && this.consecutiveErrorCount < maxSkips) {
      this.#clearPreloadedNext();
      this.stagedShuffleIndex = null;
      const nextIdx = this.#pickNextIndex({ useStagedShuffle: false });
      if (nextIdx >= 0 && nextIdx !== this.currentIndex) {
        await this.playAt(nextIdx, { fromAutoSkip: true, fromAutoAdvance: true });
        return;
      }
    }

    this.shouldBePlaying = false;
    this.#setMediaPlaybackState('paused');
    this.#emit('statechange');
    if (!fromAutoAdvance || this.consecutiveErrorCount >= maxSkips) {
      this.#emit('error', { message: err?.message || 'Playback interrupted' });
    }
  }

  async #reloadCurrentTrackAtSavedPosition(savedTime = 0, { fromInterruptionRecovery = false } = {}) {
    const track = this.currentTrack;
    if (!track || this._isRecovering) return false;

    this._isRecovering = true;
    const reqSeq = ++this.playRequestSeq;
    this._isSwitchingTrack = true;

    try {
      const resolved = await this.#resolveTrackSource(track);
      if (reqSeq !== this.playRequestSeq) {
        if (resolved.isBlobUrl && resolved.audioUrl) {
          URL.revokeObjectURL(resolved.audioUrl);
        }
        return false;
      }
      if (this.#isDeviceOffline() && !resolved.isOffline) {
        return false;
      }

      const prevBlobUrl = this.currentAudioBlobUrl;
      this.currentAudioBlobUrl = resolved.isBlobUrl ? resolved.audioUrl : null;

      const activeEl = this.audio;
      activeEl.muted = false;
      activeEl.volume = 1;
      activeEl.src = this.activeUsesStudioInstrumental
        ? track.instrumentalUrl
        : this.activeUsesWorklet
          ? this.#buildKaraokeSrc(resolved.audioUrl)
          : resolved.audioUrl;
      activeEl.playbackRate = this.playbackRate;

      const resumeAt = Math.max(0, Number(savedTime) || 0);
      if (resumeAt > 0) {
        await waitForMetadata(activeEl, { forceNewLoad: true });
        if (reqSeq !== this.playRequestSeq) return false;
        const dur = Number.isFinite(activeEl.duration) && activeEl.duration > 0 ? activeEl.duration : 0;
        activeEl.currentTime = dur > 0 ? Math.min(resumeAt, Math.max(0, dur - 0.5)) : resumeAt;
      }

      this.#configureAudioSession();
      this.#bindMediaSessionHandlers();
      this.#updateMediaMetadata(track, resolved.artworkUrl);
      if (this.activeUsesWorklet) {
        this.#resumeKaraokeContextNonBlocking();
      }

      const playPromise = activeEl.play();
      if (prevBlobUrl && prevBlobUrl !== this.currentAudioBlobUrl) {
        URL.revokeObjectURL(prevBlobUrl);
      }

      await playPromise;
      if (reqSeq !== this.playRequestSeq) return false;
      this.interruptedBySystem = false;
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
      this.#prepareNextTrack();
      return true;
    } catch (err) {
      if (fromInterruptionRecovery && err?.name === 'NotAllowedError') {
        this.interruptedBySystem = true;
        this.#armOneTimeGestureResume();
      }
      return false;
    } finally {
      this._isSwitchingTrack = false;
      this._isRecovering = false;
    }
  }

  #seekWhenReady(audioEl, targetSeconds, { forceWait = false } = {}) {
    const applySeek = () => {
      try {
        const dur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : 0;
        audioEl.currentTime = dur > 0 ? Math.min(targetSeconds, Math.max(0, dur - 0.5)) : targetSeconds;
      } catch {
        // Ignore seek errors before metadata
      }
    };
    if (!forceWait && audioEl.readyState >= 1) {
      applySeek();
    } else {
      audioEl.addEventListener('loadedmetadata', applySeek, { once: true });
    }
  }

  #schedulePlaybackProgressCheck(expectedStartPos) {
    this.#clearVerifyAdvanceTimer();
    const checkSeq = this.playRequestSeq;
    const baseline = Number.isFinite(expectedStartPos) ? expectedStartPos : 0;

    this._verifyAdvanceTimerId = window.setTimeout(() => {
      this._verifyAdvanceTimerId = null;
      if (checkSeq !== this.playRequestSeq) return;
      if (this.userPaused || !this.shouldBePlaying || this._isSwitchingTrack || this._isRecovering) {
        return;
      }
      const el = this.audio;
      if (el.paused || el.ended) return;

      // Detect stale socket or OS-reclaimed hardware decoder (audio claims playing, but clock is frozen)
      const moved = Math.abs((el.currentTime || 0) - baseline) > 0.08;
      if (!moved && el.readyState < 3) {
        this.#reloadCurrentTrackAtSavedPosition(baseline, { fromInterruptionRecovery: true });
      }
    }, 2400);
  }

  #scheduleStallRecovery() {
    if (this._stallTimerId || this.userPaused || !this.shouldBePlaying || this._isSwitchingTrack) {
      return;
    }
    const checkSeq = this.playRequestSeq;
    const startPos = this.currentTime;

    this._stallTimerId = window.setTimeout(() => {
      this._stallTimerId = null;
      if (checkSeq !== this.playRequestSeq) return;
      if (this.userPaused || !this.shouldBePlaying || this._isSwitchingTrack) return;
      const el = this.audio;
      if (el.paused || el.ended) return;
      if (Math.abs((el.currentTime || 0) - startPos) <= 0.05) {
        this.#reloadCurrentTrackAtSavedPosition(startPos, { fromInterruptionRecovery: true }).then(
          (ok) => {
            if (!ok && this.#isDeviceOffline()) {
              this.#handlePlaybackFailure(this.currentTrack, new Error('Offline playback stalled'), {
                fromAutoAdvance: true,
                skipReloadRetry: true,
              });
            }
          }
        );
      }
    }, 6000);
  }

  #handleTrackEnded() {
    this.#clearRecoveryTimers();
    if (this._advancingFromEndSeq === this.playRequestSeq) return;
    this._advancingFromEndSeq = this.playRequestSeq;
    this.next(true);
  }

  #attemptInterruptionRecovery() {
    if (!this.interruptedBySystem || this.userPaused || !this.currentTrack) return;
    if (!this.audio.paused && !this.audio.ended) {
      this.interruptedBySystem = false;
      if (this.karaokeEnabled) {
        this.#resumeKaraokeContextNonBlocking();
      }
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
      return;
    }
    this.play({ fromInterruptionRecovery: true });
  }

  #armOneTimeGestureResume() {
    if (this._gestureResumeHandler || typeof document === 'undefined') return;
    const onGesture = () => {
      this.#disarmOneTimeGestureResume();
      if (this.interruptedBySystem && !this.userPaused && this.currentTrack && this.audio.paused) {
        this.play({ fromInterruptionRecovery: true });
      }
    };
    this._gestureResumeHandler = onGesture;
    document.addEventListener('pointerdown', onGesture, { capture: true, passive: true, once: true });
    document.addEventListener('touchstart', onGesture, { capture: true, passive: true, once: true });
    document.addEventListener('keydown', onGesture, { capture: true, passive: true, once: true });
  }

  #disarmOneTimeGestureResume() {
    if (!this._gestureResumeHandler || typeof document === 'undefined') return;
    const h = this._gestureResumeHandler;
    this._gestureResumeHandler = null;
    document.removeEventListener('pointerdown', h, { capture: true });
    document.removeEventListener('touchstart', h, { capture: true });
    document.removeEventListener('keydown', h, { capture: true });
  }

  #resumeKaraokeContextNonBlocking() {
    if (!this.karaokeCtx) return;
    if (this.karaokeCtx.state === 'suspended' || this.karaokeCtx.state === 'interrupted') {
      this.karaokeCtx.resume().catch(() => {});
    }
  }

  #clearNearEndTimer() {
    if (this._nearEndTimerId) {
      clearTimeout(this._nearEndTimerId);
      this._nearEndTimerId = null;
    }
  }

  #clearStallTimer() {
    if (this._stallTimerId) {
      clearTimeout(this._stallTimerId);
      this._stallTimerId = null;
    }
  }

  #clearVerifyAdvanceTimer() {
    if (this._verifyAdvanceTimerId) {
      clearTimeout(this._verifyAdvanceTimerId);
      this._verifyAdvanceTimerId = null;
    }
  }

  #clearInterruptionRetryTimer() {
    if (this._interruptionRetryTimerId) {
      clearTimeout(this._interruptionRetryTimerId);
      this._interruptionRetryTimerId = null;
    }
  }

  #scheduleInterruptionRetry(reason, delayMs = 250) {
    this.#clearInterruptionRetryTimer();
    this._interruptionRetryTimerId = window.setTimeout(() => {
      this._interruptionRetryTimerId = null;
      const isHidden = typeof document !== 'undefined' && Boolean(document.hidden);
      if (reason.startsWith('visibility') && isHidden) return;
      if (this.interruptedBySystem && !this.userPaused && this.currentTrack && this.audio.paused) {
        this.#attemptInterruptionRecovery(reason);
      }
    }, delayMs);
  }

  #clearRecoveryTimers() {
    this.#clearNearEndTimer();
    this.#clearStallTimer();
    this.#clearVerifyAdvanceTimer();
    this.#clearInterruptionRetryTimer();
  }

  #buildKaraokeSrc(src) {
    if (!src || src.startsWith('blob:') || src.startsWith('data:')) return src;
    try {
      const url = new URL(src, window.location.origin);
      url.searchParams.set('karaoke', '1');
      return url.toString();
    } catch {
      return src;
    }
  }

  #stripKaraokeParam(src) {
    if (!src || src.startsWith('blob:') || src.startsWith('data:')) return src;
    try {
      const url = new URL(src, window.location.origin);
      url.searchParams.delete('karaoke');
      return url.toString();
    } catch {
      return src;
    }
  }

  #applyKaraokeParams() {
    if (!this.karaokeCtx) return;
    const now = this.karaokeCtx.currentTime;
    const isDeep = this.karaokeMode === 'deep' ? 1 : 0;
    const cut = this.karaokeVocalCut;

    if (this.karaokeWorkletNode) {
      const pCut = this.karaokeWorkletNode.parameters.get('vocalCut');
      const pDeep = this.karaokeWorkletNode.parameters.get('deepCut');
      const pWidth = this.karaokeWorkletNode.parameters.get('stereoWidth');
      pCut?.setTargetAtTime(cut, now, 0.03);
      pDeep?.setTargetAtTime(isDeep, now, 0.03);
      pWidth?.setTargetAtTime(isDeep ? 1.16 : 1.1, now, 0.05);
    }

    if (this.karaokeFallbackNodes) {
      const { dryMidGain, sideGain } = this.karaokeFallbackNodes;
      const keepMid = Math.max(0.02, 1 - cut * (isDeep ? 0.98 : 0.9));
      dryMidGain.gain.setTargetAtTime(keepMid, now, 0.03);
      sideGain.gain.setTargetAtTime(1 + cut * (isDeep ? 1.65 : 1.35), now, 0.03);
    }

    if (this.karaokeBassNode) {
      this.karaokeBassNode.gain.setTargetAtTime(this.karaokeBassBoost ? 3.5 : 0, now, 0.04);
    }

    if (this.karaokePresenceNode) {
      const dip = isDeep ? -1.6 * cut : -0.5 * cut;
      this.karaokePresenceNode.gain.setTargetAtTime(dip, now, 0.04);
    }
  }

  #initKaraokeContextSync() {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) {
      throw new Error('Web Audio API is not supported in this browser');
    }
    if (!this.karaokeCtx) {
      try {
        this.karaokeCtx = new AudioCtx({ latencyHint: 'playback' });
      } catch {
        this.karaokeCtx = new AudioCtx();
      }
      this.karaokeCtx.addEventListener('statechange', () => {
        const st = this.karaokeCtx?.state;
        if (st === 'interrupted') {
          if (!this.userPaused && this.shouldBePlaying && this.currentTrack) {
            this.interruptedBySystem = true;
            this.interruptedAt = Date.now();
          }
        } else if (st === 'suspended') {
          if (this.activeUsesWorklet && !this.audio.paused && !this.userPaused) {
            this.#resumeKaraokeContextNonBlocking();
          }
        } else if (st === 'running') {
          if (this.interruptedBySystem && !this.userPaused && this.currentTrack && this.audio.paused) {
            this.#attemptInterruptionRecovery('audiocontext');
          }
        }
      });

      this.karaokeSource = this.karaokeCtx.createMediaElementSource(this.karaokeAudio);

      // Post-processing studio chain: Bass Warmth -> Gentle Vocal-Presence Polish -> Studio Limiter -> Makeup
      const bassShelf = this.karaokeCtx.createBiquadFilter();
      bassShelf.type = 'lowshelf';
      bassShelf.frequency.value = 105;
      bassShelf.gain.value = this.karaokeBassBoost ? 3.5 : 0;
      this.karaokeBassNode = bassShelf;

      const presencePolish = this.karaokeCtx.createBiquadFilter();
      presencePolish.type = 'peaking';
      presencePolish.frequency.value = 2300;
      presencePolish.Q.value = 1.1;
      presencePolish.gain.value = -1.2;
      this.karaokePresenceNode = presencePolish;

      const compressor = this.karaokeCtx.createDynamicsCompressor();
      compressor.threshold.value = -20;
      compressor.knee.value = 16;
      compressor.ratio.value = 2.2;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.18;

      const masterGain = this.karaokeCtx.createGain();
      masterGain.gain.value = 1.16;

      // Brickwall safety limiter AFTER masterGain prevents 0 dB clipping/flat-topping
      const safetyLimiter = this.karaokeCtx.createDynamicsCompressor();
      safetyLimiter.threshold.value = -1.5;
      safetyLimiter.knee.value = 0;
      safetyLimiter.ratio.value = 20;
      safetyLimiter.attack.value = 0.001;
      safetyLimiter.release.value = 0.08;

      bassShelf.connect(presencePolish);
      presencePolish.connect(compressor);
      compressor.connect(masterGain);
      masterGain.connect(safetyLimiter);
      safetyLimiter.connect(this.karaokeCtx.destination);

      // Bridge directly until the async AudioWorklet module finishes loading
      this.karaokeSource.connect(bassShelf);
      this._karaokeDirectConnected = true;
    }

    if (this.karaokeCtx.state === 'suspended' || this.karaokeCtx.state === 'interrupted') {
      this.karaokeCtx.resume().catch(() => {});
    }
  }

  async #ensureKaraokeGraph() {
    this.#initKaraokeContextSync();

    if (this.karaokeEngineType !== 'none') {
      if (this.karaokeCtx.state === 'suspended' || this.karaokeCtx.state === 'interrupted') {
        await this.karaokeCtx.resume().catch(() => {});
      }
      return;
    }

    if (!this._karaokeGraphPromise) {
      this._karaokeGraphPromise = (async () => {
        const bassShelf = this.karaokeBassNode;
        let workletReady = false;

        if (this.karaokeCtx.audioWorklet && typeof AudioWorkletNode !== 'undefined') {
          try {
            await this.karaokeCtx.audioWorklet.addModule('/js/karaokeWorklet.js?v=3');
            const workletNode = new AudioWorkletNode(this.karaokeCtx, 'karaoke-spectral-processor', {
              numberOfInputs: 1,
              numberOfOutputs: 1,
              outputChannelCount: [2],
            });
            if (this._karaokeDirectConnected) {
              try {
                this.karaokeSource.disconnect(bassShelf);
              } catch {
                // Ignore if already disconnected
              }
              this._karaokeDirectConnected = false;
            }
            this.karaokeSource.connect(workletNode);
            workletNode.connect(bassShelf);
            this.karaokeWorkletNode = workletNode;
            this.karaokeEngineType = 'worklet';
            workletReady = true;
          } catch {
            workletReady = false;
          }
        }

        if (!workletReady) {
          // Upgraded 3-Band True-Stereo Mid/Side fallback (Low <165Hz + Mid/Side vocal cut + High Air >7kHz)
          if (this._karaokeDirectConnected) {
            try {
              this.karaokeSource.disconnect(bassShelf);
            } catch {
              // Ignore if already disconnected
            }
            this._karaokeDirectConnected = false;
          }

          const splitter = this.karaokeCtx.createChannelSplitter(2);
          const merger = this.karaokeCtx.createChannelMerger(2);

          const midSum = this.karaokeCtx.createGain();
          midSum.gain.value = 0.5;
          const sideL = this.karaokeCtx.createGain();
          sideL.gain.value = 0.5;
          const sideR = this.karaokeCtx.createGain();
          sideR.gain.value = -0.5;
          const sideBus = this.karaokeCtx.createGain();
          const sideGain = this.karaokeCtx.createGain();
          sideGain.gain.value = 2.1;

          const midLow1 = this.karaokeCtx.createBiquadFilter();
          midLow1.type = 'lowpass';
          midLow1.frequency.value = 165;
          midLow1.Q.value = 0.707;

          const midAir = this.karaokeCtx.createBiquadFilter();
          midAir.type = 'highpass';
          midAir.frequency.value = 7000;
          midAir.Q.value = 0.707;

          const midVocBand = this.karaokeCtx.createBiquadFilter();
          midVocBand.type = 'bandpass';
          midVocBand.frequency.value = 1200;
          midVocBand.Q.value = 0.35;
          const dryMidGain = this.karaokeCtx.createGain();
          dryMidGain.gain.value = 0.06;

          const midOut = this.karaokeCtx.createGain();
          const sideInvert = this.karaokeCtx.createGain();
          sideInvert.gain.value = -1;

          this.karaokeSource.connect(splitter);
          splitter.connect(midSum, 0);
          splitter.connect(midSum, 1);
          splitter.connect(sideL, 0);
          splitter.connect(sideR, 1);
          sideL.connect(sideBus);
          sideR.connect(sideBus);
          sideBus.connect(sideGain);

          midSum.connect(midLow1);
          midLow1.connect(midOut);
          midSum.connect(midAir);
          midAir.connect(midOut);
          midSum.connect(midVocBand);
          midVocBand.connect(dryMidGain);
          dryMidGain.connect(midOut);

          midOut.connect(merger, 0, 0);
          sideGain.connect(merger, 0, 0);
          midOut.connect(merger, 0, 1);
          sideGain.connect(sideInvert);
          sideInvert.connect(merger, 0, 1);

          merger.connect(bassShelf);
          this.karaokeFallbackNodes = { dryMidGain, sideGain };
          this.karaokeEngineType = 'fallback';
        }

        this.#applyKaraokeParams();
        this.#emit('settingschange');
      })();
    }

    await this._karaokeGraphPromise;

    if (this.karaokeCtx.state === 'suspended' || this.karaokeCtx.state === 'interrupted') {
      await this.karaokeCtx.resume().catch(() => {});
    }
  }

  #bindAudioEvents(el) {
    el.addEventListener('play', () => {
      if (el !== this.audio) return;
      this.userPaused = false;
      this.shouldBePlaying = true;
      this.interruptedBySystem = false;
      this.#disarmOneTimeGestureResume();
      el.muted = false;
      el.volume = 1;
      if (this.activeUsesWorklet) {
        this.#resumeKaraokeContextNonBlocking();
      }
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
    });

    el.addEventListener('playing', () => {
      if (el !== this.audio) return;
      this.#clearStallTimer();
      this.#clearVerifyAdvanceTimer();
      this.interruptedBySystem = false;
      el.muted = false;
      el.volume = 1;
      if (this.activeUsesWorklet) {
        this.#resumeKaraokeContextNonBlocking();
      }
      this.#setMediaPlaybackState('playing');
      this.#syncPositionState();
      this.#emit('statechange');
    });

    el.addEventListener('pause', () => {
      if (el !== this.audio) return;
      if (Number.isFinite(el.currentTime) && el.currentTime > 0) {
        this._lastKnownTime = el.currentTime;
      }
      this.#clearStallTimer();
      this.#clearVerifyAdvanceTimer();

      // Detect involuntary pause caused by OS / another app playing a video or phone call
      if (!this.userPaused && !this._isSwitchingTrack && !el.ended && this.shouldBePlaying) {
        this.interruptedBySystem = true;
        this.interruptedAt = Date.now();
        this.#armOneTimeGestureResume();
      }

      this.#setMediaPlaybackState('paused');
      this.#syncPositionState();
      this.#emit('statechange');
    });

    el.addEventListener('loadedmetadata', () => {
      if (el !== this.audio) return;
      this.#syncPositionState();
      this.#emit('timeupdate');
    });

    el.addEventListener('timeupdate', () => {
      if (el !== this.audio) return;
      if (Number.isFinite(el.currentTime)) {
        this._lastKnownTime = el.currentTime;
      }
      this.#emit('timeupdate');

      // Ensure the next track's offline blob is pre-staged well before the song ends
      const dur = el.duration;
      if (Number.isFinite(dur) && dur > 1 && !el.paused) {
        const remaining = dur - el.currentTime;
        if (remaining <= 20 && !this.preloadedNext && this.repeat !== 'one') {
          this.#prepareNextTrack();
        }
        // Guard against mobile Safari/Chrome Blob `ended` event bug where audio stalls ~0.3s before end
        if (remaining <= 0.35 && !this._nearEndTimerId && !this._isSwitchingTrack) {
          const expectedSeq = this.playRequestSeq;
          this._nearEndTimerId = window.setTimeout(() => {
            this._nearEndTimerId = null;
            if (expectedSeq !== this.playRequestSeq) return;
            if (this.userPaused || this._isSwitchingTrack) return;
            const d = el.duration;
            if (el.ended || (Number.isFinite(d) && d > 1 && el.currentTime >= d - 0.35)) {
              this.#handleTrackEnded();
            }
          }, 750);
        }
      }
    });

    el.addEventListener('ended', () => {
      if (el !== this.audio) return;
      this.#handleTrackEnded();
    });

    el.addEventListener('stalled', () => {
      if (el !== this.audio) return;
      this.#scheduleStallRecovery();
    });

    el.addEventListener('waiting', () => {
      if (el !== this.audio) return;
      this.#scheduleStallRecovery();
    });

    el.addEventListener('error', () => {
      if (el !== this.audio || this._isSwitchingTrack) return;
      this.#handlePlaybackFailure(this.currentTrack, el.error || new Error('Audio stream error'), {
        fromAutoAdvance: this.shouldBePlaying,
      });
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

    // Always map 'play' to explicit `play()` (never `togglePlay()`) so Lock Screen / Bluetooth
    // resume never accidentally pauses an already-unpausing audio session.
    safeAction('play', () => this.play({ fromMediaSession: true }));
    safeAction('pause', () => this.pause({ byUser: true }));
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
    // Preserve current track position and MediaSession on 'stop' so pressing Play on OEM lock screens resumes cleanly
    safeAction('stop', () => this.pause({ byUser: true }));
  }

  #bindVisibilitySync() {
    const onForeground = () => {
      if (document.hidden) return;
      this.#configureAudioSession();
      this.#bindMediaSessionHandlers();
      if (!this.currentTrack) return;

      this.#refreshCurrentMediaMetadata();
      this.#syncPositionState();
      this.#emit('timeupdate');
      this.#emit('statechange');

      // Resume automatically when returning after another app's video/call interrupted playback.
      // Retry once after 250ms because iOS AVAudioSession can take ~200ms to release the previous app's audio route.
      if (this.interruptedBySystem && !this.userPaused && this.audio.paused) {
        this.#attemptInterruptionRecovery('visibility');
        this.#scheduleInterruptionRetry('visibility-delayed', 250);
        return;
      }

      // If audio appears playing after returning from another app, verify sound output is active
      if (!this.audio.paused && !this.audio.ended) {
        this.audio.muted = false;
        this.audio.volume = 1;
        if (this.activeUsesWorklet) {
          this.#resumeKaraokeContextNonBlocking();
        }
        this.#schedulePlaybackProgressCheck(this.audio.currentTime);
      }
    };

    document.addEventListener('visibilitychange', onForeground);
    window.addEventListener('focus', onForeground);
    window.addEventListener('pageshow', onForeground);

    window.addEventListener('online', () => {
      this.failedTrackIds.clear();
      this.consecutiveErrorCount = 0;
      if (this.currentTrack) {
        this.#clearPreloadedNext();
        this.#prepareNextTrack();
      }
    });

    window.addEventListener('offline', () => {
      if (this.currentTrack) {
        this.#clearPreloadedNext();
        this.stagedShuffleIndex = null;
        this.#prepareNextTrack();
      }
    });
  }

  #refreshCurrentMediaMetadata() {
    if (!this.currentTrack) return;
    const artwork =
      this._lastArtworkUrl ||
      (this.#isDeviceOffline()
        ? `${window.location.origin}/icons/icon-192.png`
        : this.currentTrack.coverUrl ||
          `${window.location.origin}/api/cover/${encodeURIComponent(this.currentTrack.id)}`);
    this.#updateMediaMetadata(this.currentTrack, artwork);
  }

  #updateMediaMetadata(track, artworkUrl, { force = false } = {}) {
    this._lastArtworkUrl = artworkUrl || `${window.location.origin}/icons/icon-192.png`;
    if (!('mediaSession' in navigator) || typeof MediaMetadata === 'undefined') return;
    const title = track.title || 'ស្តាប់តន្ត្រី';
    const artist = track.artist || 'ស្តាប់តន្ត្រី';
    const album = track.album || 'ស្តាប់តន្ត្រី';
    const safeArtwork = this._lastArtworkUrl;
    const sig = `${track.id || ''}|${title}|${artist}|${album}|${safeArtwork}`;
    if (!force && sig === this._lastMediaMetadataSig && navigator.mediaSession.metadata) {
      return;
    }
    this._lastMediaMetadataSig = sig;
    const artType = safeArtwork.endsWith('.png') || safeArtwork.startsWith('data:image/png')
      ? 'image/png'
      : 'image/jpeg';
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title,
        artist,
        album,
        artwork: [
          { src: safeArtwork, sizes: '96x96', type: artType },
          { src: safeArtwork, sizes: '192x192', type: artType },
          { src: safeArtwork, sizes: '512x512', type: artType },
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
    const rate = Number.isFinite(this.audio.playbackRate) && this.audio.playbackRate > 0 ? this.audio.playbackRate : 1;
    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: rate,
        position: pos,
      });
    } catch {
      // Ignore invalid position errors during buffering
    }
  }

  #revokeCurrentAudioBlobUrl() {
    if (this.currentAudioBlobUrl) {
      URL.revokeObjectURL(this.currentAudioBlobUrl);
      this.currentAudioBlobUrl = null;
    }
  }

  #clearPreloadedNext() {
    this.preloadSeq += 1;
    if (this.preloadedNext?.isBlobUrl && this.preloadedNext.audioUrl) {
      if (this.preloadedNext.audioUrl !== this.currentAudioBlobUrl) {
        URL.revokeObjectURL(this.preloadedNext.audioUrl);
      }
    }
    this.preloadedNext = null;
  }

  #emit(type, detail = {}) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }
}

function blobToDataUrl(blob) {
  return new Promise((resolve) => {
    try {
      const reader = new FileReader();
      reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    } catch {
      resolve(null);
    }
  });
}

function waitForMetadata(audioEl, { forceNewLoad = false } = {}) {
  if (!forceNewLoad && audioEl.readyState >= 1) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(cleanup, 3000);
    function cleanup() {
      clearTimeout(timer);
      audioEl.removeEventListener('loadedmetadata', onReady);
      audioEl.removeEventListener('error', onReady);
      resolve();
    }
    function onReady() {
      cleanup();
    }
    audioEl.addEventListener('loadedmetadata', onReady, { once: true });
    audioEl.addEventListener('error', onReady, { once: true });
  });
}
