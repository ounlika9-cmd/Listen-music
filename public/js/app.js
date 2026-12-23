import { createI18n } from './i18n.js';
import {
  deleteOfflineTrack,
  getCachedOfflineCoverUrl,
  getOfflineSummary,
  loadLibraryCache,
  requestPersistentStorage,
  saveLibraryCache,
  saveTrackOffline,
  updateOfflineTrackMeta,
} from './offlineStore.js';
import { BackgroundAudioEngine } from './player.js';
import {
  MAX_NEW_RELEASES,
  getNewReleaseIdSet,
  getTrackReleaseMeta,
  interleaveByArtist,
  normalizeFilterOrder,
  parseLyrics,
  propagateRepeatedLyricEdits,
  rankPopularTracks,
  reorderFilterItems,
  replaceLyricPhrasePreserveTimestamps,
  sortTracksByReleaseYear,
} from './queueHelpers.js';
import {
  APP_THEMES,
  THEME_STORAGE_KEY,
  getThemeById,
  normalizeThemeId,
} from './themes.js';

const i18n = createI18n(localStorage.getItem('sorasound_lang') || 'km');
const player = new BackgroundAudioEngine();

const FILTER_ORDER_STORAGE_KEY = 'sorasound_filter_order';
const DEFAULT_FILTER_ORDER = [
  'all',
  'new',
  'popular',
  'artists-modern',
  'artists-classic',
  'playlists-special',
  'favorites',
  'offline',
  'mix-artists',
];

function loadSavedFilterOrder() {
  try {
    const raw = localStorage.getItem(FILTER_ORDER_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return normalizeFilterOrder(parsed, DEFAULT_FILTER_ORDER);
  } catch {
    return [...DEFAULT_FILTER_ORDER];
  }
}

const state = {
  tracks: [],
  playlists: [],
  offlineIds: new Set(),
  offlineBytes: 0,
  isSyncingOffline: false,
  needsOfflineResync: false,
  syncProgressDone: 0,
  syncProgressTotal: 0,
  mixArtists: localStorage.getItem('sorasound_mix_artists') !== 'false',
  filterOrder: loadSavedFilterOrder(),
  theme: normalizeThemeId(localStorage.getItem(THEME_STORAGE_KEY)),
  showLyrics: localStorage.getItem('sorasound_show_lyrics') !== 'false',
  autoAiLyrics: localStorage.getItem('sorasound_auto_ai_lyrics') !== 'false',
  aiLyricsTrackId: null,
  autoAiAttempted: new Set(),
  autoAiTimerId: null,
  parsedLyrics: { synced: false, lines: [] },
  lyricNodes: [],
  activeLyricIndex: -1,
  activeFilter: 'all',
  searchQuery: '',
  dataVersion: 0,
  filteredCacheKey: '',
  filteredCacheTracks: [],
  renderedTrackItems: [],
  renderedTrackCount: 0,
  renderedYearMeta: { showYearSections: false, newestYear: 0, yearCounts: new Map(), lastRenderedYear: null, isPopularView: false },
  queueRenderLimit: 60,
  artistDirectoryScroll: { modern: 0, classic: 0, special: 0 },
  lastVisitedArtistId: { modern: null, classic: null, special: null },
  pendingArtistRestoreEra: null,
  health: null,
  deferredInstallPrompt: null,
  pushSubscribed: false,
  swRegistration: null,
  isSeeking: false,
};

const els = {
  notifyToggleBtn: document.getElementById('notify-toggle-btn'),
  notifyDot: document.getElementById('notify-dot'),
  themeToggle: document.getElementById('theme-toggle'),
  themeBtnText: document.getElementById('theme-btn-text'),
  langToggle: document.getElementById('lang-toggle'),
  appTitle: document.getElementById('app-title'),
  appSubtitle: document.getElementById('app-subtitle'),
  bgReadyText: document.getElementById('bg-ready-text'),

  views: {
    library: document.getElementById('view-library'),
  },

  librarySearch: document.getElementById('library-search'),
  filterStrip: document.getElementById('filter-strip'),
  offlineSyncBanner: document.getElementById('offline-sync-banner'),
  offlineSyncText: document.getElementById('offline-sync-text'),
  offlineSyncBtn: document.getElementById('offline-sync-btn'),
  offlineSyncBar: document.getElementById('offline-sync-bar'),
  offlineSyncFill: document.getElementById('offline-sync-fill'),
  popularShelf: document.getElementById('popular-shelf'),
  artistHeader: document.getElementById('artist-header'),
  artistGrid: document.getElementById('artist-grid'),
  trackList: document.getElementById('track-list'),
  libraryEmpty: document.getElementById('library-empty'),
  emptyTitle: document.getElementById('empty-title'),
  emptyDesc: document.getElementById('empty-desc'),

  installPwaBtn: document.getElementById('install-pwa-btn'),

  miniPlayer: document.getElementById('mini-player'),
  miniProgressFill: document.getElementById('mini-progress-fill'),
  miniOpenSheet: document.getElementById('mini-open-sheet'),
  miniCover: document.getElementById('mini-cover'),
  miniTitle: document.getElementById('mini-title'),
  miniArtist: document.getElementById('mini-artist'),
  miniLyricsBtn: document.getElementById('mini-lyrics-btn'),
  miniPrevBtn: document.getElementById('mini-prev-btn'),
  miniPlayBtn: document.getElementById('mini-play-btn'),
  miniPlayIcon: document.getElementById('mini-play-icon'),
  miniNextBtn: document.getElementById('mini-next-btn'),

  nowPlayingSheet: document.getElementById('now-playing-sheet'),
  sheetCloseBtn: document.getElementById('sheet-close-btn'),
  sheetNowPlayingLabel: document.getElementById('sheet-now-playing-label'),
  sheetMediaSessionBadge: document.getElementById('sheet-media-session-badge'),
  sheetSleepBtn: document.getElementById('sheet-sleep-btn'),
  sleepBadge: document.getElementById('sleep-badge'),
  sheetCover: document.getElementById('sheet-cover'),
  sheetTitle: document.getElementById('sheet-title'),
  sheetArtist: document.getElementById('sheet-artist'),
  sheetFavBtn: document.getElementById('sheet-fav-btn'),
  sheetOfflineBtn: document.getElementById('sheet-offline-btn'),
  sheetDownloadLink: document.getElementById('sheet-download-link'),
  seekSlider: document.getElementById('seek-slider'),
  timeCurrent: document.getElementById('time-current'),
  timeTotal: document.getElementById('time-total'),
  shuffleBtn: document.getElementById('shuffle-btn'),
  sheetPrevBtn: document.getElementById('sheet-prev-btn'),
  sheetPlayBtn: document.getElementById('sheet-play-btn'),
  sheetPlayIcon: document.getElementById('sheet-play-icon'),
  sheetNextBtn: document.getElementById('sheet-next-btn'),
  repeatBtn: document.getElementById('repeat-btn'),
  repeatOneDot: document.getElementById('repeat-one-dot'),
  speedLabel: document.getElementById('speed-label'),
  speedChips: document.querySelectorAll('.speed-pills .chip'),
  karaokeBtn: document.getElementById('karaoke-btn'),
  karaokePanel: document.getElementById('karaoke-panel'),
  karaokePanelTitle: document.getElementById('karaoke-panel-title'),
  karaokeEngineBadge: document.getElementById('karaoke-engine-badge'),
  karaokeBassBtn: document.getElementById('karaoke-bass-btn'),
  karaokeModeBtns: document.querySelectorAll('[data-karaoke-mode]'),
  karaokeModeDeep: document.getElementById('karaoke-mode-deep'),
  karaokeModeBalanced: document.getElementById('karaoke-mode-balanced'),
  karaokeModeGuide: document.getElementById('karaoke-mode-guide'),
  karaokeCutLabel: document.getElementById('karaoke-cut-label'),
  karaokeCutSlider: document.getElementById('karaoke-cut-slider'),
  karaokeCutValue: document.getElementById('karaoke-cut-value'),
  karaokeStudioNote: document.getElementById('karaoke-studio-note'),
  lyricsToggleBtn: document.getElementById('lyrics-toggle-btn'),
  lyricsPanel: document.getElementById('lyrics-panel'),
  lyricsPanelTitle: document.getElementById('lyrics-panel-title'),
  lyricsFetchBtn: document.getElementById('lyrics-fetch-btn'),
  lyricsAutoBtn: document.getElementById('lyrics-auto-btn'),
  lyricsEditBtn: document.getElementById('lyrics-edit-btn'),
  lyricsBody: document.getElementById('lyrics-body'),
  upNextLabel: document.getElementById('up-next-label'),
  queueList: document.getElementById('queue-list'),

  modalBackdrop: document.getElementById('modal-backdrop'),
  modalTitle: document.getElementById('modal-title'),
  modalBody: document.getElementById('modal-body'),
  modalCloseBtn: document.getElementById('modal-close-btn'),
  toastContainer: document.getElementById('toast-container'),
  snowfallCanvas: document.getElementById('snowfall-canvas'),
  christmasBanner: document.getElementById('christmas-banner'),
  christmasSnowbank: document.getElementById('christmas-snowbank'),
};

function t(key) {
  return i18n.t(key);
}

function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs)) {
    if (key === 'className') {
      node.className = val;
    } else if (key === 'textContent') {
      node.textContent = val;
    } else if (key.startsWith('on') && typeof val === 'function') {
      node.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (val !== null && val !== undefined) {
      node.setAttribute(key, String(val));
    }
  }
  for (const child of Array.isArray(children) ? children : [children]) {
    if (child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function formatBytes(bytes) {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) {
    return `${(mb / 1024).toFixed(2)} GB`;
  }
  return `${mb.toFixed(1)} MB`;
}

function showToast(message) {
  const toast = el('div', { className: 'toast', textContent: message });
  els.toastContainer.appendChild(toast);
  setTimeout(() => toast.remove(), 2800);
}

function getPasscode() {
  return localStorage.getItem('sorasound_passcode') || '';
}

function getTrackCoverUrl(track) {
  return (
    getCachedOfflineCoverUrl(track.id) ||
    track?.coverUrl ||
    `/api/cover/${encodeURIComponent(track.id)}`
  );
}

async function apiJson(url, options = {}) {
  const passcode = getPasscode();
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(passcode ? { 'x-app-passcode': passcode } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data.code === 'PASSCODE_REQUIRED') {
    const unlocked = await promptPasscodeUnlock();
    if (unlocked) {
      return apiJson(url, options);
    }
  }
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

function promptPasscodeUnlock() {
  return new Promise((resolve) => {
    const input = el('input', {
      type: 'password',
      placeholder: t('passcodePlaceholder'),
      style:
        'width:100%;height:42px;padding:0 12px;border-radius:10px;border:1px solid rgba(255,255,255,0.2);background:rgba(9,11,16,0.7);outline:none;font-size:0.95rem;',
    });
    const desc = el('p', {
      textContent: t('passcodeDesc'),
      style: 'margin:0 0 6px;color:#98a2b3;font-size:0.85rem;',
    });
    const unlockBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary',
      textContent: t('passcodeBtn'),
      style: 'width:100%;margin-top:6px;',
    });

    const form = el(
      'form',
      {
        style: 'display:flex;flex-direction:column;gap:8px;',
        onSubmit: async (e) => {
          e.preventDefault();
          const code = input.value.trim();
          if (!code) return;
          try {
            const checkRes = await fetch('/api/auth/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ passcode: code }),
            });
            if (!checkRes.ok) {
              showToast(t('passcodeInvalid'));
              return;
            }
            localStorage.setItem('sorasound_passcode', code);
            closeModal();
            showToast(t('passcodeUnlocked'));
            resolve(true);
          } catch {
            showToast(t('passcodeInvalid'));
          }
        },
      },
      [desc, input, unlockBtn]
    );

    openModal(t('passcodeTitle'), [form]);
    setTimeout(() => input.focus(), 60);

    const onClose = () => {
      els.modalCloseBtn.removeEventListener('click', onClose);
      resolve(false);
    };
    els.modalCloseBtn.addEventListener('click', onClose, { once: true });
  });
}

let saveCacheTimerId = null;
function scheduleSaveLibraryCache() {
  if (saveCacheTimerId) clearTimeout(saveCacheTimerId);
  const run = () => {
    saveCacheTimerId = null;
    saveLibraryCache(state.tracks, state.playlists);
  };
  if (typeof window.requestIdleCallback === 'function') {
    saveCacheTimerId = setTimeout(() => {
      window.requestIdleCallback(run, { timeout: 1500 });
    }, 120);
  } else {
    saveCacheTimerId = setTimeout(run, 180);
  }
}

function bumpDataVersion() {
  state.dataVersion += 1;
  state.filteredCacheKey = '';
}

const snowfall = (() => {
  let rafId = null;
  let active = false;
  let suspended = false;
  let flakes = [];
  let width = 0;
  let height = 0;
  let lastTs = 0;
  let ctxCached = null;
  let resizeTimerId = null;
  const FRAME_INTERVAL_MS = 32; // Smooth ~30fps snowfall (~4-8x lighter on mobile GPU/battery)

  function makeFlake(randomY = false) {
    const depth = Math.random(); // 0 = far/small, 1 = close/soft-large
    const radius = 2.0 + depth * 3.4;
    const roll = Math.random();
    let kind = 'snowball';
    if (depth > 0.65 && roll < 0.36) kind = 'crystal';
    else if (depth > 0.74 && roll >= 0.36 && roll < 0.48) kind = 'candy';
    else if (depth > 0.78 && roll >= 0.48 && roll < 0.56) kind = 'gift';
    return {
      x: Math.random() * (width || window.innerWidth || 390),
      y: randomY ? Math.random() * (height || window.innerHeight || 844) : -radius * 4 - Math.random() * 48,
      radius,
      speedY: 18 + depth * 40,
      driftAmp: 10 + depth * 22,
      driftFreq: 0.45 + Math.random() * 0.75,
      phase: Math.random() * Math.PI * 2,
      opacity: 0.46 + depth * 0.46,
      kind,
      spin: Math.random() * Math.PI * 2,
      spinSpeed: (Math.random() - 0.5) * 0.85,
    };
  }

  function resize() {
    const canvas = els.snowfallCanvas;
    if (!canvas) return;
    // Cap DPR at 1 for soft ambient snow: cuts pixel fill cost by 4x on high-DPI phones
    width = window.innerWidth || 390;
    height = window.innerHeight || 844;
    canvas.width = Math.round(width);
    canvas.height = Math.round(height);
    ctxCached = canvas.getContext('2d', { alpha: true });
    if (ctxCached) ctxCached.setTransform(1, 0, 0, 1, 0, 0);

    const targetCount = width < 560 ? 22 : 38;
    if (flakes.length === 0) {
      flakes = Array.from({ length: targetCount }, () => makeFlake(true));
    } else if (flakes.length < targetCount) {
      while (flakes.length < targetCount) flakes.push(makeFlake(true));
    } else if (flakes.length > targetCount) {
      flakes.length = targetCount;
    }
  }

  function drawCrystal(ctx, x, y, r, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(186, 214, 247, 0.88)';
    ctx.lineWidth = Math.max(1.8, r * 0.42);
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(-r * 1.45, 0);
      ctx.lineTo(r * 1.45, 0);
      ctx.stroke();
      ctx.rotate(Math.PI / 3);
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.98)';
    ctx.lineWidth = Math.max(0.95, r * 0.22);
    for (let i = 0; i < 3; i += 1) {
      ctx.beginPath();
      ctx.moveTo(-r * 1.45, 0);
      ctx.lineTo(r * 1.45, 0);
      ctx.stroke();
      ctx.rotate(Math.PI / 3);
    }
    ctx.restore();
  }

  function drawMiniCandy(ctx, x, y, r, angle) {
    const s = Math.max(4.5, r * 1.35);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle * 0.6);
    ctx.lineCap = 'round';
    ctx.lineWidth = s * 0.42;
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(0, s);
    ctx.lineTo(0, -s * 0.35);
    ctx.arc(-s * 0.38, -s * 0.35, s * 0.38, 0, Math.PI, true);
    ctx.stroke();
    ctx.strokeStyle = '#dc2626';
    ctx.setLineDash([s * 0.36, s * 0.36]);
    ctx.stroke();
    ctx.restore();
  }

  function drawMiniGift(ctx, x, y, r, angle) {
    const s = Math.max(7, r * 2.1);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle * 0.45);
    ctx.fillStyle = '#dc2626';
    ctx.fillRect(-s / 2, -s / 2, s, s);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(-s * 0.13, -s / 2, s * 0.26, s);
    ctx.fillRect(-s / 2, -s * 0.13, s, s * 0.26);
    ctx.strokeStyle = 'rgba(185, 28, 28, 0.45)';
    ctx.lineWidth = 0.8;
    ctx.strokeRect(-s / 2, -s / 2, s, s);
    ctx.restore();
  }

  function frame(ts) {
    if (!active || suspended || document.hidden) {
      rafId = null;
      return;
    }
    if (lastTs && ts - lastTs < FRAME_INTERVAL_MS) {
      rafId = requestAnimationFrame(frame);
      return;
    }
    const ctx = ctxCached || els.snowfallCanvas?.getContext('2d');
    if (!ctx) {
      rafId = null;
      return;
    }

    const dt = lastTs ? Math.min(0.06, (ts - lastTs) / 1000) : 0.032;
    lastTs = ts;
    const sec = ts / 1000;

    ctx.clearRect(0, 0, width, height);

    for (const f of flakes) {
      f.y += f.speedY * dt;
      f.spin += f.spinSpeed * dt;
      const swayX = f.x + Math.sin(sec * f.driftFreq + f.phase) * f.driftAmp;

      if (f.y > height + f.radius * 4) {
        Object.assign(f, makeFlake(false));
      }

      ctx.globalAlpha = f.opacity;
      if (f.kind === 'crystal') {
        drawCrystal(ctx, swayX, f.y, f.radius, f.spin);
      } else if (f.kind === 'candy') {
        drawMiniCandy(ctx, swayX, f.y, f.radius, f.spin);
      } else if (f.kind === 'gift') {
        drawMiniGift(ctx, swayX, f.y, f.radius, f.spin);
      } else {
        ctx.fillStyle = 'rgba(186, 214, 247, 0.55)';
        ctx.beginPath();
        ctx.arc(swayX, f.y, f.radius * 1.28, 0, Math.PI * 2);
        ctx.fill();

        ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
        ctx.beginPath();
        ctx.arc(swayX, f.y, f.radius * 0.9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;

    rafId = requestAnimationFrame(frame);
  }

  function start() {
    const canvas = els.snowfallCanvas;
    if (!canvas) return;
    active = true;
    canvas.classList.remove('hidden');
    resize();
    lastTs = 0;

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (reduced) {
      frame(performance.now());
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      return;
    }

    if (!rafId && !suspended && !document.hidden) {
      rafId = requestAnimationFrame(frame);
    }
  }

  function stop() {
    active = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    const canvas = els.snowfallCanvas;
    if (canvas) {
      const ctx = ctxCached || canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
      canvas.classList.add('hidden');
    }
  }

  function setSuspended(flag) {
    suspended = Boolean(flag);
    if (suspended) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else if (active && !rafId && !document.hidden) {
      lastTs = 0;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      if (!reduced) {
        rafId = requestAnimationFrame(frame);
      }
    }
  }

  window.addEventListener(
    'resize',
    () => {
      if (!active) return;
      if (resizeTimerId) clearTimeout(resizeTimerId);
      resizeTimerId = setTimeout(() => {
        resizeTimerId = null;
        if (active) resize();
      }, 150);
    },
    { passive: true }
  );

  document.addEventListener('visibilitychange', () => {
    if (!active) return;
    if (document.hidden) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    } else if (!rafId && !suspended) {
      lastTs = 0;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
      if (!reduced) {
        rafId = requestAnimationFrame(frame);
      }
    }
  });

  return { start, stop, setSuspended };
})();

function applyTheme(themeId, { persist = true, notify = false } = {}) {
  const theme = getThemeById(themeId);
  state.theme = theme.id;
  document.documentElement.dataset.theme = theme.id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme.themeColor);
  }
  if (theme.hasSnow) {
    snowfall.start();
  } else {
    snowfall.stop();
  }
  const showXmas = Boolean(theme.hasChristmasDecor);
  els.christmasBanner?.classList.toggle('hidden', !showXmas);
  els.christmasSnowbank?.classList.toggle('hidden', !showXmas);
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme.id);
    } catch {
      // Ignore storage quota errors
    }
  }
  if (notify) {
    showToast(`${t('themeChangedToast')} ${t(theme.nameKey)}`);
  }
  return theme;
}

function openThemePickerModal() {
  const hint = el('p', { className: 'theme-picker-hint', textContent: t('themeModalHint') });
  const grid = el('div', { className: 'theme-picker-grid' });

  const renderOptions = () => {
    grid.innerHTML = '';
    for (const theme of APP_THEMES) {
      const isActive = state.theme === theme.id;
      const preview = el(
        'div',
        {
          className: 'theme-preview-card',
          style: `background:${theme.bg};`,
        },
        [
          el('span', {
            className: 'theme-preview-bar',
            style: `background:linear-gradient(90deg, ${theme.accent}, ${theme.accent2});`,
          }),
          el('div', { className: 'theme-preview-dots' }, [
            el('span', { className: 'theme-preview-dot', style: `background:${theme.surface};` }),
            el('span', { className: 'theme-preview-dot', style: `background:${theme.accent};` }),
            el('span', { className: 'theme-preview-dot', style: `background:${theme.secondary};` }),
          ]),
        ]
      );

      const option = el(
        'button',
        {
          type: 'button',
          className: `theme-option ${isActive ? 'active' : ''}`.trim(),
          'aria-pressed': String(isActive),
          onClick: () => {
            applyTheme(theme.id, { persist: true, notify: true });
            renderOptions();
          },
        },
        [
          preview,
          el('div', { className: 'theme-option-meta' }, [
            el('strong', { textContent: t(theme.nameKey) }),
            el('span', { textContent: t(theme.descKey) }),
          ]),
          el('span', { className: 'theme-option-check', textContent: isActive ? '✓' : '' }),
        ]
      );
      grid.appendChild(option);
    }
  };

  renderOptions();
  openModal(t('themeModalTitle'), [hint, grid]);
}

function applyLanguage() {
  document.documentElement.lang = i18n.lang;
  if (els.themeBtnText) {
    els.themeBtnText.textContent = t('themeBtnLabel');
  }
  if (els.themeToggle) {
    els.themeToggle.title = t('themeModalTitle');
  }
  updateNotifyButtonUI();
  els.langToggle.textContent = i18n.lang === 'km' ? 'KM / EN' : 'EN / KM';
  els.appTitle.textContent = t('appTitle');
  els.appSubtitle.textContent = t('appSubtitle');
  els.bgReadyText.textContent = t('bgReadyBadge');

  els.librarySearch.placeholder = t('searchPlaceholder');
  els.emptyTitle.textContent = t('emptyLibraryTitle');
  els.emptyDesc.textContent = t('emptyLibraryDesc');

  if (els.installPwaBtn) {
    els.installPwaBtn.textContent = t('installPwaBtn');
  }

  els.sheetNowPlayingLabel.textContent = t('nowPlaying');
  els.sheetMediaSessionBadge.textContent =
    'mediaSession' in navigator ? t('mediaSessionActive') : t('mediaSessionUnsupported');
  els.speedLabel.textContent = t('speedLabel');
  if (els.karaokeBtn) {
    els.karaokeBtn.textContent = t('karaokeBtn');
  }
  if (els.karaokePanelTitle) els.karaokePanelTitle.textContent = t('karaokePanelTitle');
  if (els.karaokeModeDeep) els.karaokeModeDeep.textContent = t('karaokeModeDeep');
  if (els.karaokeModeBalanced) els.karaokeModeBalanced.textContent = t('karaokeModeBalanced');
  if (els.karaokeModeGuide) els.karaokeModeGuide.textContent = t('karaokeModeGuide');
  if (els.karaokeBassBtn) els.karaokeBassBtn.textContent = t('karaokeBassBtn');
  if (els.karaokeCutLabel) els.karaokeCutLabel.textContent = t('karaokeCutLabel');
  if (els.karaokeStudioNote) els.karaokeStudioNote.textContent = t('karaokeStudioNote');
  updateLyricsVisibilityUI();
  els.lyricsPanelTitle.textContent = t('lyricsTitle');
  els.lyricsFetchBtn.textContent = t('lyricsFetchBtn');
  if (els.lyricsAutoBtn) {
    els.lyricsAutoBtn.textContent = t('lyricsAutoBtn');
    els.lyricsAutoBtn.classList.toggle('active', state.autoAiLyrics);
  }
  els.lyricsEditBtn.textContent = t('lyricsEditBtn');
  els.upNextLabel.textContent = t('upNext');

  renderFilters();
  renderOfflineBanner();
  renderTracks();
  renderLyrics();
  updateRuntimeUI();
}

const AUTO_SYNC_ALL_LIMIT = 200;

function renderOfflineBanner() {
  if (!els.offlineSyncBanner) return;
  if (state.tracks.length === 0) {
    els.offlineSyncBanner.classList.add('hidden');
    return;
  }

  els.offlineSyncBanner.classList.remove('hidden');
  const total = state.tracks.length;
  const cachedCount = state.tracks.filter((tr) => state.offlineIds.has(tr.id)).length;
  const isOnline = navigator.onLine !== false;

  if (state.isSyncingOffline) {
    const done = state.syncProgressDone;
    const syncTotal = Math.max(1, state.syncProgressTotal);
    const pct = Math.round((done / syncTotal) * 100);
    els.offlineSyncBanner.classList.add('syncing');
    els.offlineSyncText.textContent = `${t('offlineSyncing')}: ${done}/${syncTotal} (${pct}%) · ${cachedCount}/${total} ${t('tracksCount')}`;
    els.offlineSyncBar.classList.remove('hidden');
    els.offlineSyncFill.style.width = `${Math.max(4, pct)}%`;
    els.offlineSyncBtn.classList.add('hidden');
    return;
  }

  els.offlineSyncBanner.classList.remove('syncing');
  els.offlineSyncBar.classList.add('hidden');

  if (!isOnline) {
    els.offlineSyncText.textContent = `${t('offlineModeActive')} · ${cachedCount}/${total} ${t('tracksCount')} (${formatBytes(state.offlineBytes)})`;
    els.offlineSyncBtn.classList.add('hidden');
    return;
  }

  const isFilteredView =
    (state.activeFilter !== 'all' &&
      state.activeFilter !== 'offline' &&
      !isArtistDirectoryFilter()) ||
    (!isArtistDirectoryFilter() && Boolean(state.searchQuery.trim()));
  if (isFilteredView) {
    const viewTracks = getFilteredTracks();
    const viewMissing = viewTracks.filter((tr) => !state.offlineIds.has(tr.id));
    if (viewMissing.length > 0) {
      els.offlineSyncBanner.classList.add('syncing');
      els.offlineSyncText.textContent = `Offline: ${viewTracks.length - viewMissing.length}/${viewTracks.length} ${t('tracksCount')} (${formatBytes(state.offlineBytes)})`;
      els.offlineSyncBtn.textContent = `${t('syncPlaylistBtn')} (${viewMissing.length})`;
      els.offlineSyncBtn.classList.remove('hidden');
      return;
    }
    if (viewTracks.length > 0) {
      els.offlineSyncText.textContent = `${t('offlinePlaylistReady')} (${viewTracks.length} ${t('tracksCount')} · ${formatBytes(state.offlineBytes)})`;
      els.offlineSyncBtn.classList.add('hidden');
      return;
    }
  }

  if (cachedCount >= total) {
    els.offlineSyncText.textContent = `${t('offlineAllReady')} (${total} ${t('tracksCount')} · ${formatBytes(state.offlineBytes)})`;
    els.offlineSyncBtn.classList.add('hidden');
  } else if (total > AUTO_SYNC_ALL_LIMIT) {
    els.offlineSyncText.textContent = `Offline: ${cachedCount}/${total} ${t('tracksCount')} (${formatBytes(state.offlineBytes)}) · ${t('offlineSelectiveHint')}`;
    els.offlineSyncBtn.classList.add('hidden');
  } else {
    els.offlineSyncBanner.classList.add('syncing');
    els.offlineSyncText.textContent = `${t('offlineSyncing')}: ${cachedCount}/${total}`;
    els.offlineSyncBtn.textContent = t('syncNowBtn');
    els.offlineSyncBtn.classList.remove('hidden');
  }
}

async function refreshLibrary() {
  let fetchedOnline = false;
  try {
    const data = await apiJson('/api/tracks');
    state.tracks = data.tracks || [];
    state.playlists = data.playlists || [];
    bumpDataVersion();
    scheduleSaveLibraryCache();
    fetchedOnline = true;
  } catch {
    if (state.tracks.length === 0) {
      const cached = loadLibraryCache();
      state.tracks = cached.tracks;
      state.playlists = cached.playlists;
      bumpDataVersion();
    }
  }

  await refreshOfflineSummary();

  if (fetchedOnline) {
    const serverIds = new Set(state.tracks.map((tr) => tr.id));
    let removedAny = false;
    for (const oldId of state.offlineIds) {
      if (!serverIds.has(oldId)) {
        await deleteOfflineTrack(oldId).catch(() => {});
        removedAny = true;
      }
    }
    if (removedAny) {
      await refreshOfflineSummary();
    }
  }

  renderFilters();
  renderOfflineBanner();
  renderTracks();

  if (fetchedOnline && navigator.onLine !== false && state.tracks.length <= AUTO_SYNC_ALL_LIMIT) {
    syncAllTracksOffline(state.tracks);
  }
}

async function refreshOfflineSummary() {
  try {
    const { ids, totalBytes, tracksMeta } = await getOfflineSummary();
    state.offlineIds = ids;
    state.offlineBytes = totalBytes;
    player.setOfflineIds(ids);
    if (state.tracks.length === 0 && tracksMeta.length > 0) {
      state.tracks = tracksMeta;
    }
  } catch {
    state.offlineIds = new Set();
    state.offlineBytes = 0;
    player.setOfflineIds(state.offlineIds);
  }
}

async function syncAllTracksOffline(targetTracks = state.tracks) {
  if (state.isSyncingOffline) {
    state.needsOfflineResync = true;
    return;
  }
  const sourceList = Array.isArray(targetTracks) ? targetTracks : state.tracks;
  const missing = sourceList.filter((tr) => !state.offlineIds.has(tr.id));
  if (missing.length === 0) {
    renderOfflineBanner();
    return;
  }

  state.isSyncingOffline = true;
  state.needsOfflineResync = false;
  state.syncProgressDone = 0;
  state.syncProgressTotal = missing.length;
  renderOfflineBanner();

  const concurrency = 2;
  let cursor = 0;

  const worker = async () => {
    while (cursor < missing.length) {
      if (navigator.onLine === false) {
        break;
      }
      const track = missing[cursor];
      cursor += 1;
      try {
        await saveTrackOffline(track);
        state.offlineIds.add(track.id);
        state.offlineBytes += Number(track.sizeBytes) || 0;
        player.setOfflineIds(state.offlineIds);
        markTrackOfflineBadgeInPlace(track.id, true);
      } catch {
        // Retry on next sync / online event
      } finally {
        state.syncProgressDone += 1;
        renderOfflineBanner();
        updateOfflineFilterChipCount();
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(concurrency, missing.length) }, () => worker())
  );

  state.isSyncingOffline = false;
  await refreshOfflineSummary();
  renderOfflineBanner();
  renderFilters();
  renderTracks();
  updateNowPlayingUI();

  if (state.needsOfflineResync && navigator.onLine !== false && state.tracks.length <= AUTO_SYNC_ALL_LIMIT) {
    syncAllTracksOffline(state.tracks);
  }
}

function updateOfflineFilterChipCount() {
  const offlineChip = els.filterStrip?.querySelector('.chip[data-filter-id="offline"]');
  if (offlineChip) {
    offlineChip.textContent = `${t('filterOffline')} (${state.offlineIds.size})`;
  }
}

function markTrackOfflineBadgeInPlace(trackId, isOffline) {
  const row = els.trackList?.querySelector(`.track-item[data-track-id="${CSS.escape(trackId)}"]`);
  if (!row) return;
  const sub = row.querySelector('.track-sub');
  if (!sub) return;
  const existing = sub.querySelector('.badge-offline');
  if (isOffline && !existing) {
    sub.appendChild(el('span', { className: 'badge-offline', textContent: 'Offline' }));
  } else if (!isOffline && existing) {
    existing.remove();
  }
}

function getFilteredTracks() {
  const q = state.searchQuery.trim().toLowerCase();
  const offlineKey = state.activeFilter === 'offline' ? state.offlineIds.size : 0;
  const cacheKey = `${state.dataVersion}|${state.activeFilter}|${q}|${state.mixArtists ? 1 : 0}|${offlineKey}`;
  if (state.filteredCacheKey === cacheKey) {
    return state.filteredCacheTracks;
  }

  let list = [...state.tracks];

  if (state.activeFilter === 'popular') {
    if (q) {
      list = list.filter(
        (tr) =>
          (tr.title || '').toLowerCase().includes(q) ||
          (tr.artist || '').toLowerCase().includes(q)
      );
    }
    const ranked = rankPopularTracks(list, 50);
    state.filteredCacheKey = cacheKey;
    state.filteredCacheTracks = ranked;
    return ranked;
  }

  const nowMs = Date.now();
  const newReleaseIds = getNewReleaseIdSet(state.tracks, { limit: MAX_NEW_RELEASES, nowMs });

  if (state.activeFilter === 'new') {
    if (q) {
      list = list.filter(
        (tr) =>
          (tr.title || '').toLowerCase().includes(q) ||
          (tr.artist || '').toLowerCase().includes(q)
      );
    }
    const recent = list.filter((tr) => newReleaseIds.has(tr.id));
    const source = recent.length > 0 ? recent : list;
    const sortedNew = sortTracksByReleaseYear(source, {
      mixArtists: false,
      newReleaseIds,
      nowMs,
    });
    const finalNew = sortedNew.slice(0, MAX_NEW_RELEASES);
    state.filteredCacheKey = cacheKey;
    state.filteredCacheTracks = finalNew;
    return finalNew;
  }

  if (state.activeFilter === 'favorites') {
    list = list.filter((tr) => tr.favorite);
  } else if (state.activeFilter === 'offline') {
    list = list.filter((tr) => state.offlineIds.has(tr.id));
  } else if (state.activeFilter !== 'all') {
    const pl = state.playlists.find((p) => p.id === state.activeFilter);
    if (pl) {
      const idSet = new Set(pl.trackIds);
      list = list.filter((tr) => idSet.has(tr.id));
    }
  }

  if (q) {
    list = list.filter(
      (tr) =>
        (tr.title || '').toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q)
    );
  }
  const sorted = sortTracksByReleaseYear(list, {
    mixArtists: state.mixArtists,
    newReleaseIds,
    nowMs,
  });
  state.filteredCacheKey = cacheKey;
  state.filteredCacheTracks = sorted;
  return sorted;
}

const ARTIST_PORTRAITS = [
  { match: ['វណ្ណដា', 'vannda'], src: '/images/artists/vannda.jpg' },
  { match: ['សុគន្ធ និសា', 'សុគន្ធនីសា', 'sokun nisa'], src: '/images/artists/sokun-nisa.jpg' },
  { match: ['មាស សុខសោភា', 'meas soksophea'], src: '/images/artists/meas-soksophea.jpg' },
  { match: ['វ៉ាន់ នីឡា', 'វ៉ាន់នីឡា', 'vanilla'], src: '/images/artists/vann-nila.jpg' },
  { match: ['អ៊ីវ៉ា', 'eva'], src: '/images/artists/eva.jpg' },
  { match: ['ពេជ្រ សោភា', 'pich sophea'], src: '/images/artists/pich-sophea.jpg' },
  { match: ['ពេជ្រ សូលីកា', 'pich solika'], src: '/images/artists/pich-solika.jpg' },
  { match: ['ស៊ូ ស៊ីរីកា', 'sou siryka'], src: '/images/artists/sou-siryka.jpg' },
  { match: ['ឱក សុគន្ធកញ្ញា', 'aok sokunkanha'], src: '/images/artists/aok-sokunkanha.jpg' },
  { match: ['jennie', 'blackpink'], src: '/images/artists/jennie.jpg' },
  { match: ['គៀត សុវណ្ណាឡាង', 'kiet sovannalang'], src: '/images/artists/kiet-sovannalang.jpg' },
  { match: ['ព្រាប សុវត្ថិ', 'preap sovath'], src: '/images/artists/preap-sovath.jpg' },
  { match: ['ទេព បូព្រឹក', 'ទេព បូព្រឹក្ស', 'tep boprek'], src: '/images/artists/tep-boprek.jpg' },
  { match: ['សុខ ពិសី', 'សុខពិសី', 'sok pisey'], src: '/images/artists/sok-pisey.jpg' },
  { match: ['ខេមរៈ សិរីមន្ត', 'ខេមរះ', 'khemarak sereymun'], src: '/images/artists/khemarak-sereymun.jpg' },
  { match: ['ឆាយ វីរៈយុទ្ធ', 'ឆាយ វិរៈយុទ្ធ', 'chhay virakyuth'], src: '/images/artists/chhay-virakyuth.jpg' },
  { match: ['វី ឌីណែត', 'វីឌីណែត', 'vy dyneth'], src: '/images/artists/vy-dyneth.jpg' },
  { match: ['តន់ ចន្ទសីម៉ា', 'តន់ចន្ទសីម៉ា', 'ton chanseyma'], src: '/images/artists/ton-chanseyma.jpg' },
  { match: ['ឆន សុវណ្ណរាជ', 'ឆន សុវណ្ណារាជ', 'ឆនសុវណ្ណរាជ', 'ឆនសុវណ្ណារាជ', 'chhorn sovannareach', 'chorn sovannareach'], src: '/images/artists/chhorn-sovannareach.jpg' },
  { match: ['រ៉ាប៊ី', 'រ៉ា ប៊ី', 'រ៉ាបុី', 'រ៉ា បុី', 'rabee'], src: '/images/artists/rabee.jpg' },
  { match: ['យូរី', 'យូ រី', 'យូរិ', 'yuri', 'youry'], src: '/images/artists/yuri.jpg' },
  { match: ['រ៉េត ស៊ូហ្សាណា', 'រ៉េតស៊ូហ្សាណា', 'រ៉េត សូហ្សាណា', 'ស៊ូហ្សាណា', 'reth suzana', 'suzana'], src: '/images/artists/reth-suzana.jpg' },
  { match: ['នីកូ', 'នី កូ', 'nico', 'niko'], src: '/images/artists/nico.jpg' },
  { match: ['ប៉ាច គីមមួយ', 'ប៉ាចគីមមួយ', 'ប៉ាច គីម មួយ', 'គីមមួយ', 'pach kimmouy', 'pach kim mouy'], src: '/images/artists/pach-kimmouy.jpg' },
  { match: ['ខេម', 'khem'], src: '/images/artists/khem.jpg' },
  { match: ['នី រតនា', 'នីរតនា', 'ny ratana', 'ni ratana'], src: '/images/artists/ny-ratana.jpg' },
  { match: ['គូម៉ា', 'គូ ម៉ា', 'kuma', 'kouma'], src: '/images/artists/kuma.jpg' },
  { match: ['ណុប បាយ៉ារិទ្ធ', 'ណុប បាយ៉ារិទ្ធិ', 'ណុបបាយ៉ារិទ្ធ', 'ណុប ប៉ាយ៉ារិទ្ធ', 'nop bayarith', 'nop bayyareth', 'nob bayarith'], src: '/images/artists/nop-bayarith.jpg' },
  { match: ['សុគន្ធ ថេរ៉ាយុ', 'សុគន្ធថេរ៉ាយុ', 'sokun therayu', 'sokun terayu'], src: '/images/artists/sokun-therayu.jpg' },
  { match: ['សួស វីហ្សា', 'សួស វីសា', 'សួសវីហ្សា', 'sous viza', 'sous visa', 'suos visa'], src: '/images/artists/sous-viza.jpg' },
  { match: ['សុខ ស្រីនាង', 'សុក ស្រីនាង', 'សុខស្រីនាង', 'sok sreyneang'], src: '/images/artists/sok-sreyneang.jpg' },
  { match: ['ឈិន ម៉ានិច្ច', 'ឈិនម៉ានិច្ច', 'ឈិន ម៉ានិច', 'chhin mannich', 'chhin manich'], src: '/images/artists/chhin-mannich.jpg' },
  { match: ['កែវ វាសនា', 'កែវវាសនា', 'keo veasna'], src: '/images/artists/keo-veasna.jpg' },
  { match: ['step'], src: '/images/artists/step.jpg' },
  { match: ['ខាត់ សួស្តី', 'ខាត់ សួស្ដី', 'ខាត់សួស្តី', 'khat suosdey'], src: '/images/artists/khat-suosdey.jpg' },
  { match: ['ខាត់ សុឃីម', 'ខាត់ សុខីម', 'ខាត់សុឃីម', 'khat sokhim', 'khat sokim'], src: '/images/artists/khat-sokhim.jpg' },
  { match: ['ពែកមី', 'ពែក មី', 'pekmi', 'peakmi'], src: '/images/artists/pekmi.jpg' },
  { match: ['ចឺម', 'នាយ ចឺម', 'neay jerm', 'jerm'], src: '/images/artists/neay-jerm.jpg' },
  { match: ['ព្រះនាង ជេនណា', 'នរោត្តម ជេនណា', 'ជេនណា', 'jenna norodom', 'princess jenna'], src: '/images/artists/jenna-norodom.jpg' },
  { match: ['ស៊ីន ស៊ីសាមុត', 'ស៊ិន ស៊ីសាមុត', 'ស៊ីនស៊ីសាមុត', 'sinn sisamouth', 'sin sisamouth'], src: '/images/artists/sinn-sisamouth.jpg' },
  { match: ['ប៉ែន រ៉ន', 'ប៉ែនរ៉ន', 'pen ran', 'pan ron', 'pen ron'], src: '/images/artists/pen-ran.jpg' },
  { match: ['រស់ សេរីសុទ្ធា', 'រស់ សិរីសុទ្ធា', 'រស់សេរីសុទ្ធា', 'ros sereysothea', 'ros serey sothea'], src: '/images/artists/ros-sereysothea.jpg' },
  { match: ['ហួយ មាស', 'ហួយមាស', 'ហ៊ួយ មាស', 'houy meas', 'huoy meas', 'huy meas'], src: '/images/artists/houy-meas.jpg' },
  { match: ['កែវ សារ៉ាត់', 'កែវសារ៉ាត់', 'កែវ សារាត់', 'keo sarath'], src: '/images/artists/keo-sarath.jpg' },
  { match: ['សូ សាវឿន', 'សូសាវឿន', 'សូរ សាវឿន', 'so savoeun', 'so savoeurn'], src: '/images/artists/so-savoeun.jpg' },
  { match: ['សុង សេងហន', 'សុង សេងហ៊ន', 'សុងសេងហន', 'សុងសេងហ៊ន', 'song senghorn', 'song seng horn', 'song senghon'], src: '/images/artists/song-senghorn.jpg' },
  { match: ['ណូយ វ៉ាន់ណេត', 'ណយ វ៉ាន់ណេត', 'ណូយវ៉ាន់ណេត', 'noy vanneth', 'noy vaneth'], src: '/images/artists/noy-vanneth.jpg' },
  { match: ['ម៉េង កែវពេជ្ជតា', 'ម៉េងកែវពេជ្ជតា', 'មេង កែវពេជ្ជតា', 'ម៉េង កែវពេជ្រចិន្តា', 'meng keopichenda', 'meng keo pichenda', 'meng keopichda'], src: '/images/artists/meng-keopichenda.jpg' },
  { match: ['កម្រងបទចូលឆ្នាំ', 'បទចូលឆ្នាំ', 'ចូលឆ្នាំ', 'khmer new year'], src: '/images/artists/khmer-new-year.jpg' },
  { match: ['បទញ៉ាក់', 'ញ៉ាក់', 'khmer dance', 'dance hits'], src: '/images/artists/khmer-dance.jpg' },
  { match: ['កន្ទ្រឹម', 'កន្រ្ទឹម', 'កន្ទឹ្រម', 'កន្ត្រឹម', 'កន្រ្តឹម', 'kantrum', 'kontrum'], src: '/images/artists/kantrum.jpg' },
  { match: ['បទបរទេស', 'បរទេស', 'international', 'english hits'], src: '/images/artists/international-hits.jpg' },
];

const SPECIAL_PLAYLIST_PATTERNS = [
  'កម្រងបទចូលឆ្នាំ',
  'បទចូលឆ្នាំ',
  'ចូលឆ្នាំ',
  'khmer new year',
  'បទញ៉ាក់',
  'ញ៉ាក់',
  'khmer dance',
  'dance hits',
  'កន្ទ្រឹម',
  'កន្រ្ទឹម',
  'កន្ទឹ្រម',
  'កន្ត្រឹម',
  'កន្រ្តឹម',
  'kantrum',
  'kontrum',
  'បទបរទេស',
  'បរទេស',
  'international',
  'english hits',
];

const CLASSIC_ARTIST_PATTERNS = [
  'ស៊ីន ស៊ីសាមុត',
  'ស៊ិន ស៊ីសាមុត',
  'ស៊ីនស៊ីសាមុត',
  'sinn sisamouth',
  'sin sisamouth',
  'រស់ សេរីសុទ្ធា',
  'រស់សេរីសុទ្ធា',
  'ros sereysothea',
  'ប៉ែន រ៉ន',
  'ប៉ែនរ៉ន',
  'pen ran',
  'pan ron',
  'ហួយ មាស',
  'ហួយមាស',
  'houy meas',
  'សូ សាវឿន',
  'សូសាវឿន',
  'so savoeun',
  'សុះ ម៉ាត់',
  'sos math',
  'អ៊ិន យ៉េង',
  'in yeng',
  'មាស សាម៉ន',
  'meas samon',
  'កែវ សារ៉ាត់',
  'កែវសារ៉ាត់',
  'keo sarath',
  'សុង សេងហន',
  'សុង សេងហ៊ន',
  'សុងសេងហន',
  'សុងសេងហ៊ន',
  'song senghorn',
  'song seng horn',
  'ណូយ វ៉ាន់ណេត',
  'ណយ វ៉ាន់ណេត',
  'ណូយវ៉ាន់ណេត',
  'noy vanneth',
  'noy vaneth',
  'ម៉េង កែវពេជ្ជតា',
  'ម៉េងកែវពេជ្ជតា',
  'មេង កែវពេជ្ជតា',
  'ម៉េង កែវពេជ្រចិន្តា',
  'meng keopichenda',
  'meng keo pichenda',
  'meng keopichda',
  'ពៅ វណ្ណារី',
  'pov vannary',
  'ម៉ៅ សារ៉េត',
  'mao sareth',
  'អេង ណារី',
  'eng nary',
  'ឈួន ម៉ាឡៃ',
  'chhoun malai',
  'សម័យដើម',
  'មរតកដើម',
  'បទពីដើម',
  'golden era',
  'classic khmer',
];

function getArtistEra(playlist) {
  const lower = String(playlist?.name || '').toLowerCase();
  if (SPECIAL_PLAYLIST_PATTERNS.some((m) => lower.includes(m.toLowerCase()))) {
    return 'special';
  }
  return CLASSIC_ARTIST_PATTERNS.some((m) => lower.includes(m.toLowerCase()))
    ? 'classic'
    : 'modern';
}

function getPlaylistPortraitUrl(playlist) {
  const lower = String(playlist?.name || '').toLowerCase();
  for (const item of ARTIST_PORTRAITS) {
    if (item.match.some((m) => lower.includes(m.toLowerCase()))) {
      return item.src;
    }
  }
  const trackMap = new Map(state.tracks.map((tr) => [tr.id, tr]));
  for (const tid of playlist?.trackIds || []) {
    const tr = trackMap.get(tid);
    if (tr) return getTrackCoverUrl(tr);
  }
  return '/icons/icon-192.png';
}

function isArtistDirectoryFilter(filter = state.activeFilter) {
  return (
    filter === 'artists' ||
    filter === 'artists-modern' ||
    filter === 'artists-classic' ||
    filter === 'playlists-special'
  );
}

function isArtistPlaylistSelected() {
  return (
    state.activeFilter !== 'all' &&
    state.activeFilter !== 'new' &&
    state.activeFilter !== 'popular' &&
    state.activeFilter !== 'favorites' &&
    state.activeFilter !== 'offline' &&
    !isArtistDirectoryFilter()
  );
}

let draggedFilterId = null;
let suppressFilterClickUntil = 0;

function clearFilterDropIndicators() {
  els.filterStrip
    ?.querySelectorAll('.chip--dragging, .chip--drop-before, .chip--drop-after')
    .forEach((node) => {
      node.classList.remove('chip--dragging', 'chip--drop-before', 'chip--drop-after');
    });
  els.filterStrip?.classList.remove('filter-strip--reordering');
}

function commitFilterReorder(fromId, toId, insertAfter) {
  if (!fromId || !toId || fromId === toId) return;
  const current = normalizeFilterOrder(state.filterOrder, DEFAULT_FILTER_ORDER);
  const next = reorderFilterItems(current, fromId, toId, insertAfter);
  if (next.join('|') === current.join('|')) return;

  state.filterOrder = next;
  try {
    localStorage.setItem(FILTER_ORDER_STORAGE_KEY, JSON.stringify(next));
  } catch {}
  suppressFilterClickUntil = Date.now() + 260;
  renderFilters();
  showToast(t('filterOrderSaved'));
}

function attachFilterChipDrag(btn, chipId) {
  btn.draggable = true;
  btn.dataset.filterId = chipId;
  btn.title = t('filterDragHint');

  // Desktop mouse HTML5 drag-and-drop
  btn.addEventListener('dragstart', (e) => {
    draggedFilterId = chipId;
    btn.classList.add('chip--dragging');
    els.filterStrip.classList.add('filter-strip--reordering');
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', chipId);
    }
  });

  btn.addEventListener('dragover', (e) => {
    if (!draggedFilterId || draggedFilterId === chipId) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    const rect = btn.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    els.filterStrip
      .querySelectorAll('.chip--drop-before, .chip--drop-after')
      .forEach((n) => n.classList.remove('chip--drop-before', 'chip--drop-after'));
    btn.classList.add(after ? 'chip--drop-after' : 'chip--drop-before');
  });

  btn.addEventListener('dragleave', () => {
    btn.classList.remove('chip--drop-before', 'chip--drop-after');
  });

  btn.addEventListener('drop', (e) => {
    e.preventDefault();
    const sourceId = draggedFilterId || e.dataTransfer?.getData('text/plain');
    const rect = btn.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width / 2;
    clearFilterDropIndicators();
    draggedFilterId = null;
    if (sourceId && sourceId !== chipId) {
      commitFilterReorder(sourceId, chipId, after);
    }
  });

  btn.addEventListener('dragend', () => {
    clearFilterDropIndicators();
    draggedFilterId = null;
  });

  // Mobile touch long-press (~300ms) drag-and-drop (preserves normal horizontal swipe)
  let holdTimer = null;
  let touchDragging = false;
  let startX = 0;
  let startY = 0;
  let dropTargetId = null;
  let dropInsertAfter = false;

  const cancelTouchHold = () => {
    if (holdTimer) {
      clearTimeout(holdTimer);
      holdTimer = null;
    }
  };

  btn.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      dropTargetId = null;
      touchDragging = false;
      cancelTouchHold();
      holdTimer = setTimeout(() => {
        touchDragging = true;
        draggedFilterId = chipId;
        btn.classList.add('chip--dragging');
        els.filterStrip.classList.add('filter-strip--reordering');
        try {
          navigator.vibrate?.(20);
        } catch {}
      }, 300);
    },
    { passive: true }
  );

  btn.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      if (!touchDragging) {
        if (Math.hypot(touch.clientX - startX, touch.clientY - startY) > 10) {
          cancelTouchHold();
        }
        return;
      }
      e.preventDefault();

      // Gentle edge auto-scroll inside horizontal filter strip
      const stripRect = els.filterStrip.getBoundingClientRect();
      if (touch.clientX < stripRect.left + 38) {
        els.filterStrip.scrollLeft -= 12;
      } else if (touch.clientX > stripRect.right - 38) {
        els.filterStrip.scrollLeft += 12;
      }

      const hovered = document.elementFromPoint(touch.clientX, touch.clientY)?.closest?.('.chip[data-filter-id]');
      els.filterStrip
        .querySelectorAll('.chip--drop-before, .chip--drop-after')
        .forEach((n) => n.classList.remove('chip--drop-before', 'chip--drop-after'));

      if (hovered && hovered.dataset.filterId && hovered.dataset.filterId !== chipId) {
        const rect = hovered.getBoundingClientRect();
        dropTargetId = hovered.dataset.filterId;
        dropInsertAfter = touch.clientX > rect.left + rect.width / 2;
        hovered.classList.add(dropInsertAfter ? 'chip--drop-after' : 'chip--drop-before');
      } else {
        dropTargetId = null;
      }
    },
    { passive: false }
  );

  const finishTouch = (commit) => {
    cancelTouchHold();
    if (!touchDragging) return;
    const targetId = dropTargetId;
    const after = dropInsertAfter;
    touchDragging = false;
    dropTargetId = null;
    draggedFilterId = null;
    clearFilterDropIndicators();
    suppressFilterClickUntil = Date.now() + 320;
    if (commit && targetId && targetId !== chipId) {
      commitFilterReorder(chipId, targetId, after);
    }
  };

  btn.addEventListener('touchend', () => finishTouch(true));
  btn.addEventListener('touchcancel', () => finishTouch(false));
}

function renderFilters() {
  const prevScrollLeft = els.filterStrip.scrollLeft;
  els.filterStrip.innerHTML = '';
  const specialCount = state.playlists.filter((p) => getArtistEra(p) === 'special').length;
  const modernCount = state.playlists.filter((p) => getArtistEra(p) === 'modern').length;
  const classicCount = state.playlists.filter((p) => getArtistEra(p) === 'classic').length;
  const selectedPl = isArtistPlaylistSelected()
    ? state.playlists.find((p) => p.id === state.activeFilter)
    : null;
  const inSpecialFlow =
    state.activeFilter === 'playlists-special' ||
    (selectedPl && getArtistEra(selectedPl) === 'special');
  const inModernFlow =
    state.activeFilter === 'artists-modern' ||
    state.activeFilter === 'artists' ||
    (selectedPl && getArtistEra(selectedPl) === 'modern');
  const inClassicFlow =
    state.activeFilter === 'artists-classic' ||
    (selectedPl && getArtistEra(selectedPl) === 'classic');

  const newReleaseCount = getNewReleaseIdSet(state.tracks, { limit: MAX_NEW_RELEASES }).size;

  const itemMap = new Map([
    ['all', { id: 'all', label: `${t('filterAll')} (${state.tracks.length})`, extraClass: '' }],
    [
      'new',
      {
        id: 'new',
        label: newReleaseCount > 0 ? `${t('filterNewReleases')} (${newReleaseCount})` : t('filterNewReleases'),
        extraClass: 'new-releases-chip',
      },
    ],
    ['popular', { id: 'popular', label: t('filterPopular'), extraClass: 'popular-chip' }],
    [
      'artists-modern',
      {
        id: 'artists-modern',
        label: `${t('filterModernArtists')} (${modernCount})`,
        extraClass: 'artists-chip',
        active: Boolean(inModernFlow),
      },
    ],
    [
      'artists-classic',
      {
        id: 'artists-classic',
        label: `${t('filterClassicArtists')} (${classicCount})`,
        extraClass: 'classic-artists-chip',
        active: Boolean(inClassicFlow),
      },
    ],
    [
      'playlists-special',
      {
        id: 'playlists-special',
        label: `${t('filterSpecialPlaylists')} (${specialCount})`,
        extraClass: 'special-playlists-chip',
        active: Boolean(inSpecialFlow),
      },
    ],
    ['favorites', { id: 'favorites', label: t('filterFavorites'), extraClass: '' }],
    ['offline', { id: 'offline', label: `${t('filterOffline')} (${state.offlineIds.size})`, extraClass: '' }],
    [
      'mix-artists',
      {
        id: 'mix-artists',
        label: `⇄ ${t('mixArtistsBtn')}`,
        extraClass: '',
        active: Boolean(state.mixArtists),
        isMixToggle: true,
      },
    ],
  ]);

  const orderedIds = normalizeFilterOrder(state.filterOrder, DEFAULT_FILTER_ORDER);
  state.filterOrder = orderedIds;

  for (const id of orderedIds) {
    const item = itemMap.get(id);
    if (!item) continue;
    const isActive = item.active !== undefined ? item.active : state.activeFilter === item.id;
    const btn = el('button', {
      type: 'button',
      className: `chip chip--reorderable ${item.extraClass} ${isActive ? 'active' : ''}`.trim(),
      textContent: item.label,
      onClick: () => {
        if (Date.now() < suppressFilterClickUntil) return;
        if (item.isMixToggle) {
          state.mixArtists = !state.mixArtists;
          localStorage.setItem('sorasound_mix_artists', String(state.mixArtists));
          renderFilters();
          renderTracks();
          return;
        }
        if (
          isArtistPlaylistSelected() &&
          ((item.id === 'playlists-special' && inSpecialFlow) ||
            (item.id === 'artists-modern' && inModernFlow) ||
            (item.id === 'artists-classic' && inClassicFlow))
        ) {
          returnToArtistDirectory(
            item.id === 'playlists-special'
              ? 'special'
              : item.id === 'artists-classic'
                ? 'classic'
                : 'modern'
          );
          return;
        }
        state.activeFilter = item.id;
        renderFilters();
        renderOfflineBanner();
        renderTracks();
      },
    });
    attachFilterChipDrag(btn, item.id);
    els.filterStrip.appendChild(btn);
  }

  els.filterStrip.scrollLeft = prevScrollLeft;
}

function returnToArtistDirectory(era = 'modern') {
  const safeEra = era === 'special' ? 'special' : era === 'classic' ? 'classic' : 'modern';
  state.pendingArtistRestoreEra = safeEra;
  state.activeFilter =
    safeEra === 'special'
      ? 'playlists-special'
      : safeEra === 'classic'
        ? 'artists-classic'
        : 'artists-modern';
  renderFilters();
  renderOfflineBanner();
  renderTracks();
}

function renderArtistDirectory(era = 'modern') {
  if (!els.artistGrid) return;
  els.artistGrid.innerHTML = '';
  els.artistGrid.classList.remove('hidden');
  if (els.artistHeader) els.artistHeader.classList.add('hidden');
  els.trackList.innerHTML = '';
  els.trackList.classList.add('hidden');

  const q = state.searchQuery.trim().toLowerCase();
  const eraPlaylists = state.playlists.filter((pl) => getArtistEra(pl) === era);
  const sorted = [...eraPlaylists]
    .sort((a, b) => (b.trackIds?.length || 0) - (a.trackIds?.length || 0))
    .filter((pl) => !q || String(pl.name || '').toLowerCase().includes(q));

  if (sorted.length === 0) {
    els.libraryEmpty.classList.add('hidden');
    els.artistGrid.appendChild(
      el('div', {
        className: 'artist-empty-state',
        textContent: q
          ? t('artistsEmptySearch')
          : era === 'classic'
            ? t('classicArtistsEmpty')
            : t('artistsEmptySearch'),
      })
    );
    return;
  }

  els.libraryEmpty.classList.add('hidden');
  for (const pl of sorted) {
    const photoUrl = getPlaylistPortraitUrl(pl);
    const img = el('img', {
      className: 'artist-avatar',
      src: photoUrl,
      alt: pl.name,
      loading: 'lazy',
      decoding: 'async',
      onError: (e) => {
        if (!e.target.dataset.fallback) {
          e.target.dataset.fallback = '1';
          e.target.src = '/icons/icon-192.png';
        }
      },
    });

    const card = el(
      'button',
      {
        type: 'button',
        className: `artist-card ${
          era === 'special'
            ? 'artist-card--special'
            : era === 'classic'
              ? 'artist-card--classic'
              : ''
        }`.trim(),
        'data-artist-id': pl.id,
        onClick: () => {
          state.artistDirectoryScroll[era] =
            window.scrollY || document.documentElement.scrollTop || 0;
          state.lastVisitedArtistId[era] = pl.id;
          state.activeFilter = pl.id;
          state.searchQuery = '';
          if (els.librarySearch) els.librarySearch.value = '';
          try {
            window.history.pushState({ sorasoundArtistEra: era, artistId: pl.id }, '');
          } catch {}
          renderFilters();
          renderOfflineBanner();
          renderTracks();
          window.scrollTo({ top: 0, behavior: 'instant' });
        },
      },
      [
        el('div', { className: 'artist-avatar-wrap' }, [img]),
        el('div', { className: 'artist-card-name', textContent: pl.name }),
        el('span', {
          className: 'artist-card-count',
          textContent: `${pl.trackIds.length} ${t('tracksCount')}`,
        }),
      ]
    );
    els.artistGrid.appendChild(card);
  }

  if (state.pendingArtistRestoreEra === era) {
    state.pendingArtistRestoreEra = null;
    const savedY = Number(state.artistDirectoryScroll[era]) || 0;
    const targetId = state.lastVisitedArtistId[era];
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        if (savedY > 0) {
          window.scrollTo({ top: savedY, behavior: 'instant' });
        }
        if (targetId) {
          const targetCard = [...els.artistGrid.querySelectorAll('.artist-card')].find(
            (c) => c.dataset.artistId === targetId
          );
          if (targetCard) {
            const rect = targetCard.getBoundingClientRect();
            if (rect.top < 70 || rect.bottom > window.innerHeight - 80) {
              targetCard.scrollIntoView({ block: 'center', behavior: 'instant' });
            }
            targetCard.classList.add('artist-card--returning');
            setTimeout(() => targetCard.classList.remove('artist-card--returning'), 1200);
          }
        }
      });
    });
  }
}

function renderSelectedArtistHeader(tracks) {
  if (!els.artistHeader) return;
  const pl = isArtistPlaylistSelected()
    ? state.playlists.find((p) => p.id === state.activeFilter)
    : null;
  if (!pl) {
    els.artistHeader.classList.add('hidden');
    els.artistHeader.innerHTML = '';
    return;
  }

  els.artistHeader.innerHTML = '';
  els.artistHeader.classList.remove('hidden');

  const era = getArtistEra(pl);
  const backBtn = el('button', {
    type: 'button',
    className: 'artist-back-btn',
    textContent:
      era === 'special'
        ? t('specialPlaylistsBackBtn')
        : era === 'classic'
          ? t('classicArtistsBackBtn')
          : t('artistsBackBtn'),
    onClick: () => {
      returnToArtistDirectory(era);
    },
  });

  const avatar = el('img', {
    className: 'artist-header-avatar',
    src: getPlaylistPortraitUrl(pl),
    alt: pl.name,
    onError: (e) => {
      if (!e.target.dataset.fallback) {
        e.target.dataset.fallback = '1';
        e.target.src = '/icons/icon-192.png';
      }
    },
  });

  const meta = el('div', { className: 'artist-header-meta' }, [
    el('h2', { textContent: pl.name }),
    el('span', { textContent: `${tracks.length} ${t('tracksCount')}` }),
  ]);

  const left = el('div', { className: 'artist-header-left' }, [backBtn, avatar, meta]);
  els.artistHeader.appendChild(left);

  if (tracks.length > 0) {
    els.artistHeader.appendChild(
      el('button', {
        type: 'button',
        className: 'btn btn-primary artist-play-all-btn',
        textContent: t('artistsPlayAllBtn'),
        onClick: () => player.setQueue(tracks, tracks[0].id),
      })
    );
  }
}

async function handleCreatePlaylist() {
  const name = window.prompt(t('playlistPrompt'));
  if (!name || !name.trim()) return;
  try {
    const { playlist } = await apiJson('/api/playlists', {
      method: 'POST',
      body: JSON.stringify({ name: name.trim() }),
    });
    state.playlists.push(playlist);
    state.activeFilter = playlist.id;
    renderFilters();
    renderOfflineBanner();
    renderTracks();
  } catch (err) {
    showToast(err.message);
  }
}

function renderPopularShelf() {
  if (!els.popularShelf) return;
  const shouldShow =
    state.activeFilter === 'all' &&
    !state.searchQuery.trim() &&
    state.tracks.length > 0;

  if (!shouldShow) {
    els.popularShelf.classList.add('hidden');
    els.popularShelf.innerHTML = '';
    return;
  }

  const topTracks = rankPopularTracks(state.tracks, 50);
  const spotlight = topTracks.slice(0, 12);
  if (spotlight.length === 0) {
    els.popularShelf.classList.add('hidden');
    els.popularShelf.innerHTML = '';
    return;
  }

  els.popularShelf.innerHTML = '';
  els.popularShelf.classList.remove('hidden');

  const header = el('div', { className: 'popular-shelf-header' }, [
    el('h2', { className: 'popular-shelf-title', textContent: t('popularShelfTitle') }),
    el('div', { className: 'popular-shelf-actions' }, [
      el('button', {
        type: 'button',
        className: 'popular-action-btn',
        textContent: t('artistsPlayAllBtn'),
        onClick: () => {
          player.setQueue(topTracks, topTracks[0].id);
        },
      }),
      el('button', {
        type: 'button',
        className: 'popular-see-all-btn',
        textContent: t('popularSeeAllBtn'),
        onClick: () => {
          state.activeFilter = 'popular';
          renderFilters();
          renderOfflineBanner();
          renderTracks();
        },
      }),
    ]),
  ]);

  const rail = el('div', { className: 'popular-rail' });
  const activeId = player.currentTrack?.id;

  spotlight.forEach((track, idx) => {
    const rank = idx + 1;
    const isCurrent = track.id === activeId;
    const plays = Number(track.playCount) || 0;
    const rankClass = rank <= 3 ? `popular-rank rank-top-${rank}` : 'popular-rank';

    const artWrap = el('div', { className: 'popular-card-art' }, [
      el('img', {
        src: getTrackCoverUrl(track),
        alt: track.title,
        loading: 'lazy',
        decoding: 'async',
        onError: (e) => {
          if (!e.target.dataset.fb) {
            e.target.dataset.fb = '1';
            e.target.src = '/icons/icon-192.png';
          }
        },
      }),
      el('span', { className: rankClass, textContent: `#${rank}` }),
      isCurrent && player.isPlaying
        ? el('div', { className: 'eq-bars' }, [el('span'), el('span'), el('span')])
        : el('span', { className: 'popular-play-badge', textContent: '▶' }),
    ]);

    const card = el(
      'button',
      {
        type: 'button',
        className: `popular-card ${isCurrent ? 'playing' : ''}`.trim(),
        'data-track-id': track.id,
        onClick: () => {
          if (player.currentTrack?.id === track.id) {
            player.togglePlay();
          } else {
            player.setQueue(topTracks, track.id);
          }
        },
      },
      [
        artWrap,
        el('div', { className: 'popular-card-title', textContent: track.title }),
        el('div', { className: 'popular-card-artist', textContent: track.artist || 'Unknown' }),
        el('span', {
          className: 'popular-card-plays',
          textContent: plays > 0 ? `🔥 ${plays} ${t('playsUnit')}` : `🔥 ${t('popularTag')}`,
        }),
      ]
    );

    rail.appendChild(card);
  });

  els.popularShelf.appendChild(header);
  els.popularShelf.appendChild(rail);
}

function renderPopularChartHeader(tracks) {
  if (!els.artistHeader) return;
  els.artistHeader.innerHTML = '';
  els.artistHeader.classList.remove('hidden');

  const meta = el('div', { className: 'artist-header-meta' }, [
    el('h2', { textContent: t('popularChartTitle') }),
    el('span', { textContent: t('popularChartSub') }),
  ]);

  const playTopBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary artist-play-all-btn',
    textContent: t('popularPlayTopBtn'),
    onClick: () => {
      if (tracks.length > 0) {
        player.setQueue(tracks, tracks[0].id);
      }
    },
  });

  els.artistHeader.appendChild(
    el('div', { className: 'artist-header-top popular-chart-banner' }, [meta, playTopBtn])
  );
}

const TRACK_BATCH_SIZE = 60;
let trackListObserver = null;

function disconnectTrackListObserver() {
  if (trackListObserver) {
    trackListObserver.disconnect();
    trackListObserver = null;
  }
}

function buildTrackRowNode(track, idx, allTracks, meta) {
  const activeId = player.currentTrack?.id;
  const isCurrent = track.id === activeId;
  const isOffline = state.offlineIds.has(track.id);
  const plays = Number(track.playCount) || 0;
  const { releaseYear } = getTrackReleaseMeta(track);
  const isNewRelease = Boolean(meta.newReleaseIds?.has(track.id));

  const coverImg = el('img', {
    src: getTrackCoverUrl(track),
    alt: track.title,
    loading: 'lazy',
    decoding: 'async',
  });

  const coverWrap = el('div', { className: 'track-cover-wrap' }, [coverImg]);
  if (isCurrent && player.isPlaying) {
    coverWrap.appendChild(
      el('div', { className: 'eq-bars' }, [el('span'), el('span'), el('span')])
    );
  }

  const subChildren = [el('span', { className: 'track-artist', textContent: track.artist || 'Unknown' })];
  if (releaseYear > 0) {
    subChildren.push(
      el('span', {
        className: `badge-year ${releaseYear === meta.newestYear ? 'badge-year--latest' : ''}`.trim(),
        textContent: String(releaseYear),
      })
    );
  }
  if (plays > 0) {
    subChildren.push(
      el('span', {
        className: 'badge-plays',
        textContent: `🔥 ${plays} ${t('playsUnit')}`,
      })
    );
  }
  if (isOffline) {
    subChildren.push(el('span', { className: 'badge-offline', textContent: 'Offline' }));
  }
  if (track.bitrate) {
    subChildren.push(el('span', { textContent: `${track.bitrate}k` }));
  }

  const playAreaChildren = [];
  if (meta.isPopularView) {
    const rank = idx + 1;
    const rankCls = rank <= 3 ? `track-rank-badge rank-top-${rank}` : 'track-rank-badge';
    playAreaChildren.push(el('span', { className: rankCls, textContent: `#${rank}` }));
  }
  const titleChildren = [el('span', { className: 'track-title', textContent: track.title })];
  if (isNewRelease) {
    titleChildren.push(
      el('span', {
        className: 'badge-new',
        textContent: `✨ ${t('newBadgeLabel')}`,
      })
    );
  }

  playAreaChildren.push(
    coverWrap,
    el('div', { className: 'track-info' }, [
      el('div', { className: 'track-title-row' }, titleChildren),
      el('div', { className: 'track-sub' }, subChildren),
    ]),
    el('span', { className: 'track-duration', textContent: formatDuration(track.duration) })
  );

  const playArea = el(
    'button',
    {
      type: 'button',
      className: 'track-play-area',
      onClick: () => {
        if (player.currentTrack?.id === track.id) {
          player.togglePlay();
        } else {
          player.setQueue(allTracks, track.id);
        }
      },
    },
    playAreaChildren
  );

  const favBtn = el('button', {
    type: 'button',
    className: `icon-btn ${track.favorite ? 'fav-active' : ''}`,
    'aria-label': 'Favorite',
    onClick: () => toggleFavorite(track),
  });
  favBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>`;

  const moreBtn = el('button', {
    type: 'button',
    className: 'icon-btn',
    'aria-label': 'More options',
    onClick: () => openTrackMenu(track),
  });
  moreBtn.innerHTML = `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="12" cy="19" r="1.8"/></svg>`;

  return el(
    'div',
    { className: `track-item ${isCurrent ? 'playing' : ''}`, 'data-track-id': track.id },
    [playArea, el('div', { className: 'track-actions' }, [favBtn, moreBtn])]
  );
}

function appendNextTrackBatch() {
  const tracks = state.renderedTrackItems;
  const start = state.renderedTrackCount;
  if (!tracks || start >= tracks.length) return;

  const end = Math.min(tracks.length, start + TRACK_BATCH_SIZE);
  const meta = state.renderedYearMeta;
  const frag = document.createDocumentFragment();

  for (let idx = start; idx < end; idx += 1) {
    const track = tracks[idx];
    const { releaseYear } = getTrackReleaseMeta(track);
    const isNew = Boolean(meta.newReleaseIds?.has(track.id));
    const sectionKey = isNew ? 'new' : String(releaseYear);
    if (meta.showYearSections && sectionKey !== meta.lastRenderedSection) {
      meta.lastRenderedSection = sectionKey;
      if (isNew) {
        frag.appendChild(
          el('div', { className: 'year-section-header year-section-header--new' }, [
            el('span', { className: 'year-section-title', textContent: t('newSectionTitle') }),
            el('span', {
              className: 'year-section-count',
              textContent: `${meta.newReleaseCount} ${t('tracksCount')}`,
            }),
          ])
        );
      } else {
        const countInYear = meta.yearCounts.get(releaseYear) || 0;
        const isLatest = releaseYear > 0 && releaseYear === meta.newestYear;
        const showNewestSuffix = isLatest && meta.newReleaseCount === 0;
        const labelText =
          releaseYear > 0
            ? `${isLatest ? '✨' : '📅'} ${t('yearSectionPrefix')} ${releaseYear}${showNewestSuffix ? ` · ${t('yearNewestTag')}` : ''}`
            : `🎵 ${t('yearUnknownLabel')}`;
        frag.appendChild(
          el('div', { className: `year-section-header ${isLatest ? 'year-section-header--latest' : ''}`.trim() }, [
            el('span', { className: 'year-section-title', textContent: labelText }),
            el('span', { className: 'year-section-count', textContent: `${countInYear} ${t('tracksCount')}` }),
          ])
        );
      }
    }
    frag.appendChild(buildTrackRowNode(track, idx, tracks, meta));
  }

  state.renderedTrackCount = end;

  const oldSentinel = els.trackList.querySelector('.track-list-sentinel');
  if (oldSentinel) oldSentinel.remove();
  els.trackList.appendChild(frag);

  if (end < tracks.length) {
    const sentinel = el('div', { className: 'track-list-sentinel', 'aria-hidden': 'true' });
    els.trackList.appendChild(sentinel);
    if (typeof IntersectionObserver !== 'undefined') {
      disconnectTrackListObserver();
      trackListObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            appendNextTrackBatch();
          }
        },
        { rootMargin: '480px 0px' }
      );
      trackListObserver.observe(sentinel);
    }
  } else {
    disconnectTrackListObserver();
  }
}

/**
 * Surgically updates `.playing` classes and `.eq-bars` indicators on ONLY the affected
 * track rows and popular cards (< 0.2ms) instead of destroying & rebuilding 1,000+ DOM nodes.
 */
function syncPlayingTrackHighlights() {
  const activeId = player.currentTrack?.id || null;
  const playing = player.isPlaying;

  for (const prev of els.trackList.querySelectorAll('.track-item.playing')) {
    if (prev.dataset.trackId !== activeId) {
      prev.classList.remove('playing');
      prev.querySelector('.eq-bars')?.remove();
    }
  }
  if (activeId) {
    const activeRow = els.trackList.querySelector(`.track-item[data-track-id="${CSS.escape(activeId)}"]`);
    if (activeRow) {
      activeRow.classList.add('playing');
      const wrap = activeRow.querySelector('.track-cover-wrap');
      const eq = wrap?.querySelector('.eq-bars');
      if (playing && wrap && !eq) {
        wrap.appendChild(el('div', { className: 'eq-bars' }, [el('span'), el('span'), el('span')]));
      } else if (!playing && eq) {
        eq.remove();
      }
    }
  }

  if (els.popularShelf && !els.popularShelf.classList.contains('hidden')) {
    for (const prev of els.popularShelf.querySelectorAll('.popular-card.playing')) {
      if (prev.dataset.trackId !== activeId) {
        prev.classList.remove('playing');
        const art = prev.querySelector('.popular-card-art');
        const eq = art?.querySelector('.eq-bars');
        if (eq) {
          eq.replaceWith(el('span', { className: 'popular-play-badge', textContent: '▶' }));
        }
      }
    }
    if (activeId) {
      const card = els.popularShelf.querySelector(`.popular-card[data-track-id="${CSS.escape(activeId)}"]`);
      if (card) {
        card.classList.add('playing');
        const art = card.querySelector('.popular-card-art');
        if (art) {
          const eq = art.querySelector('.eq-bars');
          const badge = art.querySelector('.popular-play-badge');
          if (playing && !eq) {
            const bars = el('div', { className: 'eq-bars' }, [el('span'), el('span'), el('span')]);
            if (badge) badge.replaceWith(bars);
            else art.appendChild(bars);
          } else if (!playing && eq) {
            eq.replaceWith(el('span', { className: 'popular-play-badge', textContent: '▶' }));
          }
        }
      }
    }
  }
}

function updateTrackPlayCountUI(trackId, plays) {
  const escaped = CSS.escape(trackId);
  const row = els.trackList?.querySelector(`.track-item[data-track-id="${escaped}"]`);
  if (row) {
    const sub = row.querySelector('.track-sub');
    if (sub) {
      let badge = sub.querySelector('.badge-plays');
      if (!badge) {
        badge = el('span', { className: 'badge-plays' });
        const yearBadge = sub.querySelector('.badge-year');
        if (yearBadge?.nextSibling) {
          sub.insertBefore(badge, yearBadge.nextSibling);
        } else {
          sub.appendChild(badge);
        }
      }
      badge.textContent = `🔥 ${plays} ${t('playsUnit')}`;
    }
  }
  const popCard = els.popularShelf?.querySelector(`.popular-card[data-track-id="${escaped}"]`);
  if (popCard) {
    const popPlays = popCard.querySelector('.popular-card-plays');
    if (popPlays) {
      popPlays.textContent = `🔥 ${plays} ${t('playsUnit')}`;
    }
  }
}

function renderTracks() {
  disconnectTrackListObserver();
  if (isArtistDirectoryFilter()) {
    if (els.popularShelf) {
      els.popularShelf.classList.add('hidden');
      els.popularShelf.innerHTML = '';
    }
    renderArtistDirectory(
      state.activeFilter === 'playlists-special'
        ? 'special'
        : state.activeFilter === 'artists-classic'
          ? 'classic'
          : 'modern'
    );
    return;
  }

  renderPopularShelf();

  if (els.artistGrid) els.artistGrid.classList.add('hidden');
  els.trackList.classList.remove('hidden');

  const isPopularView = state.activeFilter === 'popular';
  const tracks = getFilteredTracks();
  if (isPopularView) {
    renderPopularChartHeader(tracks);
  } else {
    renderSelectedArtistHeader(tracks);
  }
  els.trackList.innerHTML = '';

  const showEmpty = state.tracks.length === 0 || tracks.length === 0;
  els.libraryEmpty.classList.toggle('hidden', !showEmpty);
  if (showEmpty) {
    state.renderedTrackItems = [];
    state.renderedTrackCount = 0;
    return;
  }

  const nowMs = Date.now();
  const newReleaseIds = getNewReleaseIdSet(state.tracks, { limit: MAX_NEW_RELEASES, nowMs });
  const yearCounts = new Map();
  let newestYear = 0;
  let newReleaseCount = 0;
  for (const tr of tracks) {
    const yr = getTrackReleaseMeta(tr).releaseYear;
    if (yr > newestYear) newestYear = yr;
    if (newReleaseIds.has(tr.id)) {
      newReleaseCount += 1;
    } else {
      yearCounts.set(yr, (yearCounts.get(yr) || 0) + 1);
    }
  }

  state.renderedTrackItems = tracks;
  state.renderedTrackCount = 0;
  state.renderedYearMeta = {
    showYearSections: !isPopularView && (newestYear > 0 || newReleaseCount > 0),
    newestYear,
    newReleaseCount,
    newReleaseIds,
    yearCounts,
    lastRenderedSection: null,
    isPopularView,
    nowMs,
  };

  appendNextTrackBatch();
}

async function toggleFavorite(track) {
  try {
    const { track: updated } = await apiJson(`/api/tracks/${encodeURIComponent(track.id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ favorite: !track.favorite }),
    });
    const idx = state.tracks.findIndex((x) => x.id === updated.id);
    if (idx !== -1) state.tracks[idx] = updated;
    bumpDataVersion();
    player.syncUpdatedTrack(updated);
    if (state.offlineIds.has(updated.id)) {
      updateOfflineTrackMeta(updated);
    }
    scheduleSaveLibraryCache();
    if (state.activeFilter === 'favorites' || state.activeFilter === 'popular') {
      renderTracks();
    } else {
      const row = els.trackList?.querySelector(`.track-item[data-track-id="${CSS.escape(updated.id)}"]`);
      row?.querySelector('.track-actions .icon-btn')?.classList.toggle('fav-active', Boolean(updated.favorite));
    }
    updateNowPlayingUI();
  } catch (err) {
    showToast(err.message);
  }
}

async function toggleOffline(track) {
  const isOffline = state.offlineIds.has(track.id);
  try {
    if (isOffline) {
      await deleteOfflineTrack(track.id);
      showToast(t('toastRemovedOffline'));
    } else {
      await saveTrackOffline(track);
      showToast(t('toastSavedOffline'));
    }
    await refreshOfflineSummary();
    renderFilters();
    renderTracks();
    updateNowPlayingUI();
  } catch (err) {
    showToast(err.message);
  }
}

let activeModalCleanup = null;

function openModal(title, bodyNodes, { onClose = null } = {}) {
  if (activeModalCleanup) {
    const fn = activeModalCleanup;
    activeModalCleanup = null;
    try {
      fn();
    } catch {}
  }
  activeModalCleanup = typeof onClose === 'function' ? onClose : null;
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = '';
  for (const node of bodyNodes) {
    els.modalBody.appendChild(node);
  }
  els.modalBackdrop.classList.remove('hidden');
}

function closeModal() {
  els.modalBackdrop.classList.add('hidden');
  if (activeModalCleanup) {
    const fn = activeModalCleanup;
    activeModalCleanup = null;
    try {
      fn();
    } catch {}
  }
  player.ensurePlaybackActive();
}

function openTrackMenu(track) {
  const isOffline = state.offlineIds.has(track.id);
  const actions = [
    el('button', {
      type: 'button',
      className: 'modal-action-btn',
      textContent: t('addToQueue'),
      onClick: () => {
        player.enqueueNext(track);
        closeModal();
        showToast(t('addToQueue'));
      },
    }),
    el('button', {
      type: 'button',
      className: 'modal-action-btn',
      textContent: isOffline ? t('removeOffline') : t('saveOffline'),
      onClick: async () => {
        closeModal();
        await toggleOffline(track);
      },
    }),
    el('a', {
      className: 'modal-action-btn',
      href: `/api/stream/${encodeURIComponent(track.id)}?download=1`,
      download: `${track.title}.mp3`,
      textContent: t('downloadMp3'),
      style: 'display:block;text-decoration:none;',
      onClick: () => closeModal(),
    }),
  ];

  openModal(track.title, actions);
}

function openPlaylistPicker(track) {
  const buttons = state.playlists.map((pl) =>
    el('button', {
      type: 'button',
      className: 'modal-action-btn',
      textContent: pl.name,
      onClick: async () => {
        await apiJson(`/api/playlists/${encodeURIComponent(pl.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ addTrackId: track.id }),
        });
        closeModal();
        await refreshLibrary();
        showToast(`${pl.name} ✓`);
      },
    })
  );
  openModal(t('addToPlaylist'), buttons);
}

function openSleepModal() {
  const options = [
    { value: 'off', label: t('sleepOff') },
    { value: 'track_end', label: t('sleepEndOfTrack') },
    { value: '15', label: `15 ${t('sleepMinutes')}` },
    { value: '30', label: `30 ${t('sleepMinutes')}` },
    { value: '45', label: `45 ${t('sleepMinutes')}` },
    { value: '60', label: `60 ${t('sleepMinutes')}` },
  ];

  const buttons = options.map((opt) =>
    el('button', {
      type: 'button',
      className: 'modal-action-btn',
      textContent: opt.label,
      onClick: () => {
        player.setSleepTimer(opt.value);
        closeModal();
        showToast(opt.value === 'off' ? t('toastSleepCleared') : t('toastSleepSet'));
      },
    })
  );
  openModal(t('sleepTimer'), buttons);
}

/* RUNTIME HEALTH & PWA INSTALL */
async function refreshHealth() {
  try {
    state.health = await apiJson('/api/health');
    updateRuntimeUI();
  } catch {
    // Ignore when offline
  }
}

function updateRuntimeUI() {
  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  if (els.installPwaBtn) {
    els.installPwaBtn.classList.toggle('hidden', isStandalone || !state.deferredInstallPrompt);
  }
}

/* NOW PLAYING & PLAYER SYNC */
let lastPlayIconState = null;
function updatePlayIcons() {
  const playing = player.isPlaying;
  if (playing === lastPlayIconState) return;
  lastPlayIconState = playing;
  const playPath = '<path d="M8 5v14l11-7z"/>';
  const pausePath = '<path d="M6 5h4v14H6zm8 0h4v14h-4z"/>';
  const svg = playing ? pausePath : playPath;
  els.miniPlayIcon.innerHTML = svg;
  els.sheetPlayIcon.innerHTML = svg;
  document.body.classList.toggle('player-playing', playing);
}

function updateNowPlayingUI() {
  const track = player.currentTrack;
  els.miniPlayer.classList.toggle('hidden', !track);

  if (!track) {
    els.nowPlayingSheet.classList.remove('open');
    snowfall.setSuspended(false);
    return;
  }

  const coverUrl = getTrackCoverUrl(track);
  if (els.miniCover.dataset.coverSrc !== coverUrl) {
    els.miniCover.dataset.coverSrc = coverUrl;
    els.miniCover.src = coverUrl;
  }
  els.miniTitle.textContent = track.title;
  els.miniArtist.textContent = track.artist || 'ស្តាប់តន្ត្រី';

  if (els.sheetCover.dataset.coverSrc !== coverUrl) {
    els.sheetCover.dataset.coverSrc = coverUrl;
    els.sheetCover.src = coverUrl;
  }
  els.sheetTitle.textContent = track.title;
  els.sheetArtist.textContent = track.artist || 'ស្តាប់តន្ត្រី';
  els.sheetFavBtn.classList.toggle('fav-active', Boolean(track.favorite));
  els.sheetOfflineBtn.classList.toggle('offline-active', state.offlineIds.has(track.id));
  els.sheetDownloadLink.href = `/api/stream/${encodeURIComponent(track.id)}?download=1`;
  els.sheetDownloadLink.download = `${track.title}.mp3`;

  updatePlayIcons();
  updateTransportSettingsUI();
  if (!document.hidden && els.nowPlayingSheet.classList.contains('open')) {
    renderLyrics();
    renderQueue();
  }
}

function updateLyricsVisibilityUI() {
  if (els.lyricsPanel) {
    els.lyricsPanel.classList.toggle('hidden', !state.showLyrics);
  }
  if (els.lyricsToggleBtn) {
    els.lyricsToggleBtn.classList.toggle('active', state.showLyrics);
    els.lyricsToggleBtn.textContent = state.showLyrics ? t('lyricsToggleOn') : t('lyricsToggleOff');
  }
}

function setLyricsVisibility(visible, { silent = false } = {}) {
  state.showLyrics = Boolean(visible);
  localStorage.setItem('sorasound_show_lyrics', String(state.showLyrics));
  updateLyricsVisibilityUI();
  if (state.showLyrics) {
    renderLyrics();
    requestAnimationFrame(() => updateActiveLyricLine({ forceScroll: true }));
    scheduleAutoAiLyrics();
  } else if (state.autoAiTimerId) {
    clearTimeout(state.autoAiTimerId);
    state.autoAiTimerId = null;
  }
  if (!silent) {
    showToast(state.showLyrics ? t('lyricsShownToast') : t('lyricsHiddenToast'));
  }
}

function renderLyrics() {
  updateLyricsVisibilityUI();
  if (!els.lyricsBody) return;
  const track = player.currentTrack;
  els.lyricsBody.innerHTML = '';
  state.lyricNodes = [];
  state.activeLyricIndex = -1;

  if (els.lyricsAutoBtn) {
    els.lyricsAutoBtn.classList.toggle('active', state.autoAiLyrics);
  }
  if (els.lyricsFetchBtn) {
    els.lyricsFetchBtn.disabled = Boolean(track && state.aiLyricsTrackId === track.id);
  }

  if (track && state.aiLyricsTrackId === track.id) {
    state.parsedLyrics = { synced: false, lines: [] };
    const eq = el('span', { className: 'ai-eq-bars', 'aria-hidden': 'true' }, [
      el('span'),
      el('span'),
      el('span'),
    ]);
    els.lyricsBody.appendChild(
      el('div', { className: 'lyrics-ai-loading' }, [
        eq,
        el('span', { textContent: t('lyricsSearching') }),
      ])
    );
    return;
  }

  if (!track || !track.lyrics) {
    state.parsedLyrics = { synced: false, lines: [] };
    const wrap = el('div', { className: 'lyrics-empty-wrap' }, [
      el('p', { className: 'lyrics-empty', textContent: t('lyricsEmpty') }),
    ]);
    if (track) {
      wrap.appendChild(
        el('button', {
          type: 'button',
          className: 'btn btn-primary lyrics-ai-cta',
          textContent: t('lyricsAiCta'),
          onClick: () => handleFetchLyrics(track),
        })
      );
    }
    els.lyricsBody.appendChild(wrap);
    return;
  }

  const parsed = parseLyrics(track.lyrics);
  state.parsedLyrics = parsed;
  if (parsed.lines.length === 0) {
    els.lyricsBody.appendChild(el('p', { className: 'lyrics-empty', textContent: t('lyricsEmpty') }));
    return;
  }

  const frag = document.createDocumentFragment();
  const lyricNodes = [];
  parsed.lines.forEach((line, idx) => {
    if (parsed.synced) {
      const node = el('button', {
        type: 'button',
        className: 'lyric-line',
        'data-lyric-idx': String(idx),
        textContent: line.text,
        onClick: () => player.seekTo(line.time),
      });
      lyricNodes.push(node);
      frag.appendChild(node);
    } else {
      frag.appendChild(
        el('div', {
          className: 'lyric-line',
          textContent: line.text || '\u00A0',
        })
      );
    }
  });
  els.lyricsBody.appendChild(frag);
  state.lyricNodes = lyricNodes;
  updateActiveLyricLine();
}

function updateActiveLyricLine({ forceScroll = false } = {}) {
  if (!state.parsedLyrics.synced || state.parsedLyrics.lines.length === 0) return;
  if (!state.showLyrics || !els.nowPlayingSheet.classList.contains('open')) return;
  const now = player.currentTime;
  const lines = state.parsedLyrics.lines;
  let activeIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time <= now + 0.15) {
      activeIdx = i;
    } else {
      break;
    }
  }
  const prevIdx = state.activeLyricIndex;
  if (!forceScroll && activeIdx === prevIdx) return;
  state.activeLyricIndex = activeIdx;

  const nodes = state.lyricNodes;
  if (!nodes || nodes.length === 0) return;
  for (let idx = 0; idx < nodes.length; idx += 1) {
    const node = nodes[idx];
    const isCurrent = idx === activeIdx;
    node.classList.toggle('active', isCurrent);
    node.classList.toggle('past', activeIdx >= 0 && idx < activeIdx);
  }
  const activeNode = activeIdx >= 0 ? nodes[activeIdx] : null;
  if (activeNode && els.lyricsBody.clientHeight > 0) {
    const containerRect = els.lyricsBody.getBoundingClientRect();
    const nodeRect = activeNode.getBoundingClientRect();
    const targetOffset =
      nodeRect.top - containerRect.top - (els.lyricsBody.clientHeight / 2 - nodeRect.height / 2);
    const nextTop = Math.max(0, els.lyricsBody.scrollTop + targetOffset);
    els.lyricsBody.scrollTo({
      top: nextTop,
      behavior: forceScroll ? 'auto' : 'smooth',
    });
  }
}

function scheduleAutoAiLyrics() {
  if (state.autoAiTimerId) {
    clearTimeout(state.autoAiTimerId);
    state.autoAiTimerId = null;
  }
  const track = player.currentTrack;
  if (!track || track.lyrics || !state.showLyrics || !state.autoAiLyrics) return;
  if (!state.health?.ai?.lyricsEnabled) return;
  if (navigator.onLine === false) return;
  if (state.aiLyricsTrackId || state.autoAiAttempted.has(track.id)) return;

  const targetId = track.id;
  state.autoAiTimerId = setTimeout(() => {
    state.autoAiTimerId = null;
    const current = player.currentTrack;
    if (!current || current.id !== targetId || current.lyrics) return;
    if (!state.autoAiLyrics || state.aiLyricsTrackId) return;
    state.autoAiAttempted.add(targetId);
    handleFetchLyrics(current, { silent: true });
  }, 2500);
}

async function handleFetchLyrics(targetTrack = player.currentTrack, { silent = false } = {}) {
  const track = targetTrack || player.currentTrack;
  if (!track) return;
  if (state.aiLyricsTrackId) return;

  const aiEnabled = state.health?.ai?.lyricsEnabled !== false;
  state.aiLyricsTrackId = track.id;
  renderLyrics();
  if (!silent) {
    showToast(t('lyricsSearching'));
  }

  try {
    const res = await apiJson(`/api/tracks/${encodeURIComponent(track.id)}/lyrics/fetch`, {
      method: 'POST',
      body: JSON.stringify({ mode: aiEnabled ? 'ai' : 'auto' }),
    });
    if (res.found && res.track) {
      const idx = state.tracks.findIndex((x) => x.id === res.track.id);
      if (idx !== -1) state.tracks[idx] = res.track;
      player.syncUpdatedTrack(res.track);
      scheduleSaveLibraryCache();
      if (state.offlineIds.has(res.track.id)) {
        updateOfflineTrackMeta(res.track);
      }
      if (!silent || player.currentTrack?.id === res.track.id) {
        showToast(t('lyricsFound'));
      }
    } else if (!silent) {
      showToast(t('lyricsNotFound'));
    }
  } catch (err) {
    if (!silent) {
      const msg =
        /GEMINI_API_KEY/i.test(err?.message || '') ? t('lyricsAiMissingKey') : err.message;
      showToast(msg);
    }
  } finally {
    state.aiLyricsTrackId = null;
    renderLyrics();
    player.ensurePlaybackActive();
  }
}

function formatLrcLineTime(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `[${String(mins).padStart(2, '0')}:${rem.toFixed(2).padStart(5, '0')}]`;
}

async function saveTrackLyrics(track, rawLyrics) {
  const { track: updated } = await apiJson(
    `/api/tracks/${encodeURIComponent(track.id)}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ lyrics: rawLyrics }),
    }
  );
  const idx = state.tracks.findIndex((x) => x.id === updated.id);
  if (idx !== -1) state.tracks[idx] = updated;
  player.syncUpdatedTrack(updated);
  scheduleSaveLibraryCache();
  renderLyrics();
  if (state.offlineIds.has(updated.id)) {
    updateOfflineTrackMeta(updated);
  }
  player.ensurePlaybackActive();
}

function openLyricsEditor() {
  const track = player.currentTrack;
  if (!track) return;
  const originalLyrics = track.lyrics || '';

  const hint = el('p', {
    textContent: t('lyricsModalHint'),
    style: 'margin:0 0 4px;color:#98a2b3;font-size:0.84rem;',
  });

  const findInput = el('input', {
    type: 'text',
    className: 'lyrics-replace-input',
    placeholder: t('lyricsFindPlaceholder'),
  });
  const replaceInput = el('input', {
    type: 'text',
    className: 'lyrics-replace-input',
    placeholder: t('lyricsReplacePlaceholder'),
  });
  const textarea = el('textarea', {
    rows: '9',
    style:
      'width:100%;padding:10px 12px;border-radius:12px;border:1px solid rgba(255,255,255,0.18);background:rgba(9,11,16,0.72);color:#f3f5f9;font-family:inherit;font-size:0.9rem;line-height:1.65;resize:vertical;outline:none;',
  });
  textarea.value = originalLyrics;

  const replaceAllBtn = el('button', {
    type: 'button',
    className: 'chip small ai-chip',
    textContent: t('lyricsReplaceAllBtn'),
    onClick: () => {
      const needle = findInput.value;
      if (!needle) return;
      const { lyrics, replacedCount } = replaceLyricPhrasePreserveTimestamps(
        textarea.value,
        needle,
        replaceInput.value
      );
      if (replacedCount > 0) {
        textarea.value = lyrics;
        showToast(`${t('lyricsReplacedToast')} ${replacedCount} ${t('lyricsPlacesUnit')}!`);
      } else {
        showToast(t('lyricsReplaceNotFoundToast'));
      }
    },
  });

  const replaceBar = el('div', { className: 'lyrics-replace-bar' }, [
    findInput,
    replaceInput,
    replaceAllBtn,
  ]);

  const autoSyncCheckbox = el('input', {
    type: 'checkbox',
    checked: 'checked',
  });
  autoSyncCheckbox.checked = true;
  const autoSyncLabel = el('label', { className: 'lyrics-sync-checkbox' }, [
    autoSyncCheckbox,
    el('span', { textContent: t('lyricsAutoPropagateLabel') }),
  ]);

  const tapSyncBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary',
    textContent: t('tapSyncBtn'),
    style: 'flex:1;',
    onClick: () => {
      const cleanLines = textarea.value
        .split(/\r?\n/)
        .map((l) => l.replace(/^\s*\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]\s*/, '').trim())
        .filter(Boolean);
      if (cleanLines.length === 0) return;
      openTapSyncStudio(track, cleanLines);
    },
  });

  const saveBtn = el('button', {
    type: 'submit',
    className: 'btn btn-primary',
    textContent: t('saveBtn'),
    style: 'flex:1;',
  });

  const actionsRow = el('div', { style: 'display:flex;gap:8px;margin-top:4px;flex-wrap:wrap;' }, [
    tapSyncBtn,
    saveBtn,
  ]);

  const form = el(
    'form',
    {
      style: 'display:flex;flex-direction:column;gap:8px;',
      onSubmit: async (e) => {
        e.preventDefault();
        try {
          let finalLyrics = textarea.value;
          let autoFixedCount = 0;
          if (autoSyncCheckbox.checked && originalLyrics.trim()) {
            const propagated = propagateRepeatedLyricEdits(originalLyrics, finalLyrics);
            finalLyrics = propagated.lyrics;
            autoFixedCount = propagated.autoFixedCount;
          }
          await saveTrackLyrics(track, finalLyrics);
          closeModal();
          if (autoFixedCount > 0) {
            showToast(
              `${t('lyricsSavedAutoFixed')} +${autoFixedCount} ${t('lyricsPlacesUnit')}!`
            );
          } else {
            showToast(t('lyricsSaved'));
          }
        } catch (err) {
          showToast(err.message);
        }
      },
    },
    [hint, replaceBar, textarea, autoSyncLabel, actionsRow]
  );

  openModal(t('lyricsModalTitle'), [form]);
  setTimeout(() => {
    textarea.focus({ preventScroll: true });
    player.ensurePlaybackActive();
  }, 60);
}

function openTapSyncStudio(track, lines) {
  const stamped = new Array(lines.length).fill(null);
  let cursor = 0;

  player.seekTo(0);
  if (!player.isPlaying) {
    player.togglePlay();
  }

  const counterEl = el('div', {
    style: 'font-family:var(--font-mono);font-size:0.8rem;color:#98a2b3;',
  });
  const currentPreview = el('div', {
    style:
      'padding:14px;border-radius:14px;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.4);font-size:1rem;font-weight:700;color:#fcd34d;min-height:60px;display:flex;align-items:center;',
  });
  const nextPreview = el('div', {
    style: 'font-size:0.84rem;color:#98a2b3;min-height:24px;',
  });

  const updatePreview = () => {
    counterEl.textContent = `${Math.min(cursor + 1, lines.length)} / ${lines.length} (${formatDuration(player.currentTime)})`;
    if (cursor < lines.length) {
      currentPreview.textContent = lines[cursor];
      nextPreview.textContent = lines[cursor + 1] ? `→ ${lines[cursor + 1]}` : '✓';
    } else {
      currentPreview.textContent = `✓ ${t('tapSyncDone')}`;
      nextPreview.textContent = '';
    }
  };

  const stampCurrent = () => {
    if (cursor >= lines.length) return;
    stamped[cursor] = `${formatLrcLineTime(player.currentTime)} ${lines[cursor]}`;
    cursor += 1;
    updatePreview();
  };

  const undoLast = () => {
    if (cursor <= 0) return;
    cursor -= 1;
    stamped[cursor] = null;
    updatePreview();
  };

  const stampBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary btn-lg',
    textContent: t('tapSyncStampBtn'),
    onClick: stampCurrent,
  });

  const undoBtn = el('button', {
    type: 'button',
    className: 'btn btn-ghost',
    textContent: t('tapSyncUndoBtn'),
    style: 'flex:1;',
    onClick: undoLast,
  });

  const finishBtn = el('button', {
    type: 'button',
    className: 'btn btn-secondary',
    textContent: t('tapSyncDone'),
    style: 'flex:1;',
    onClick: async () => {
      cleanupKeyListener();
      const lrcOutput = lines
        .map((line, i) => stamped[i] || `${formatLrcLineTime(player.currentTime)} ${line}`)
        .join('\n');
      try {
        await saveTrackLyrics(track, lrcOutput);
        closeModal();
        showToast(t('lyricsSaved'));
      } catch (err) {
        showToast(err.message);
      }
    },
  });

  const onKeyDown = (e) => {
    if (e.code === 'Space' && !els.modalBackdrop.classList.contains('hidden')) {
      e.preventDefault();
      stampCurrent();
    }
  };
  const onTimeTick = () => updatePreview();

  const cleanupKeyListener = () => {
    window.removeEventListener('keydown', onKeyDown);
    player.removeEventListener('timeupdate', onTimeTick);
  };

  window.addEventListener('keydown', onKeyDown);
  player.addEventListener('timeupdate', onTimeTick);

  updatePreview();
  openModal(
    t('tapSyncBtn'),
    [
      counterEl,
      currentPreview,
      nextPreview,
      stampBtn,
      el('div', { style: 'display:flex;gap:8px;' }, [undoBtn, finishBtn]),
    ],
    { onClose: cleanupKeyListener }
  );
}

let lastTimeCurrentSec = -1;
let lastTimeTotalSec = -1;

function updateTimeUI() {
  const current = player.currentTime;
  const total = player.duration;
  const ratio = total > 0 ? Math.max(0, Math.min(1, current / total)) : 0;

  // GPU compositor-only progress bar update (zero layout reflow)
  els.miniProgressFill.style.transform = `scaleX(${ratio.toFixed(4)})`;

  if (!els.nowPlayingSheet.classList.contains('open')) {
    return;
  }

  if (!state.isSeeking) {
    els.seekSlider.max = total > 0 ? String(total) : '100';
    els.seekSlider.value = total > 0 ? String(current) : '0';
  }
  const curSec = Math.floor(current);
  const totSec = Math.floor(total);
  if (curSec !== lastTimeCurrentSec) {
    lastTimeCurrentSec = curSec;
    els.timeCurrent.textContent = formatDuration(current);
  }
  if (totSec !== lastTimeTotalSec) {
    lastTimeTotalSec = totSec;
    els.timeTotal.textContent = formatDuration(total);
  }
  updateActiveLyricLine();
}

function updateTransportSettingsUI() {
  els.shuffleBtn.classList.toggle('active', player.shuffle);
  els.repeatBtn.classList.toggle('active', player.repeat !== 'off');
  els.repeatOneDot.classList.toggle('hidden', player.repeat !== 'one');

  for (const chip of els.speedChips) {
    chip.classList.toggle('active', Number(chip.dataset.rate) === player.playbackRate);
  }
  els.karaokeBtn?.classList.toggle('active', player.karaokeEnabled);
  els.karaokePanel?.classList.toggle('hidden', !player.karaokeEnabled);
  const isStudioKaraoke = player.activeUsesStudioInstrumental;
  els.karaokePanel?.classList.toggle('is-studio', isStudioKaraoke);
  if (els.karaokeEngineBadge) {
    els.karaokeEngineBadge.textContent = isStudioKaraoke
      ? t('karaokeStudioBadge')
      : player.karaokeEngineType === 'fallback'
        ? '3-Band DSP'
        : 'STFT Pro';
    els.karaokeEngineBadge.classList.toggle('studio', isStudioKaraoke);
  }
  els.karaokeStudioNote?.classList.toggle('hidden', !isStudioKaraoke);
  for (const btn of els.karaokeModeBtns || []) {
    btn.classList.toggle('active', btn.dataset.karaokeMode === player.karaokeMode);
  }
  els.karaokeBassBtn?.classList.toggle('active', player.karaokeBassBoost);
  const pctCut = Math.round((player.karaokeVocalCut ?? 0.96) * 100);
  if (els.karaokeCutSlider) els.karaokeCutSlider.value = String(pctCut);
  if (els.karaokeCutValue) els.karaokeCutValue.textContent = `${pctCut}%`;

  const sleepText = player.getSleepRemainingText();
  els.sleepBadge.classList.toggle('hidden', !sleepText);
  els.sleepBadge.textContent = sleepText === 'track_end' ? '1' : sleepText || '';
}

function renderQueue() {
  els.queueList.innerHTML = '';
  const total = player.queue.length;
  if (total === 0) return;

  const curIdx = Math.max(0, player.currentIndex);
  const start = Math.max(0, curIdx - 5);
  const end = Math.min(total, start + state.queueRenderLimit);
  const frag = document.createDocumentFragment();

  for (let idx = start; idx < end; idx += 1) {
    const tr = player.queue[idx];
    const btn = el(
      'button',
      {
        type: 'button',
        className: `queue-item ${idx === player.currentIndex ? 'current' : ''}`,
        onClick: () => player.playAt(idx),
      },
      [
        el('span', { textContent: `${idx + 1}. ${tr.title}` }),
        el('span', { className: 'track-duration', textContent: formatDuration(tr.duration) }),
      ]
    );
    frag.appendChild(btn);
  }

  if (end < total) {
    const remaining = total - end;
    frag.appendChild(
      el('button', {
        type: 'button',
        className: 'queue-item',
        style: 'justify-content:center;color:var(--accent-soft);font-weight:600;',
        textContent: `${t('queueShowMoreBtn')} (+${remaining})`,
        onClick: () => {
          state.queueRenderLimit += 60;
          renderQueue();
        },
      })
    );
  }

  els.queueList.appendChild(frag);
}

function openNowPlayingSheet() {
  if (!player.currentTrack) return;
  state.queueRenderLimit = 60;
  els.nowPlayingSheet.classList.add('open');
  els.nowPlayingSheet.setAttribute('aria-hidden', 'false');
  snowfall.setSuspended(true);
  lastTimeCurrentSec = -1;
  lastTimeTotalSec = -1;
  updateTimeUI();
  renderLyrics();
  renderQueue();
  requestAnimationFrame(() => updateActiveLyricLine({ forceScroll: true }));
}

function closeNowPlayingSheet() {
  els.nowPlayingSheet.classList.remove('open');
  els.nowPlayingSheet.setAttribute('aria-hidden', 'true');
  snowfall.setSuspended(false);
}

/* EVENT WIRING */
function bindEvents() {
  if (els.themeToggle) {
    els.themeToggle.addEventListener('click', openThemePickerModal);
  }
  if (els.notifyToggleBtn) {
    els.notifyToggleBtn.addEventListener('click', togglePushNotifications);
  }

  els.langToggle.addEventListener('click', () => {
    i18n.setLang(i18n.lang === 'km' ? 'en' : 'km');
    applyLanguage();
  });

  els.offlineSyncBtn.addEventListener('click', () => {
    const isFilteredView =
      (state.activeFilter !== 'all' &&
        state.activeFilter !== 'offline' &&
        !isArtistDirectoryFilter()) ||
      (!isArtistDirectoryFilter() && Boolean(state.searchQuery.trim()));
    syncAllTracksOffline(isFilteredView ? getFilteredTracks() : state.tracks);
  });

  window.addEventListener('online', () => {
    renderOfflineBanner();
    refreshLibrary();
    refreshHealth();
  });
  window.addEventListener('offline', () => {
    renderOfflineBanner();
  });

  window.addEventListener('popstate', () => {
    if (isArtistPlaylistSelected()) {
      const pl = state.playlists.find((p) => p.id === state.activeFilter);
      const era = pl ? getArtistEra(pl) : 'modern';
      returnToArtistDirectory(era);
    }
  });

  let searchDebounceId = null;
  els.librarySearch.addEventListener('input', (e) => {
    state.searchQuery = e.target.value;
    if (searchDebounceId) clearTimeout(searchDebounceId);
    searchDebounceId = setTimeout(() => {
      searchDebounceId = null;
      renderOfflineBanner();
      renderTracks();
    }, 140);
  });

  els.miniOpenSheet.addEventListener('click', openNowPlayingSheet);
  els.miniLyricsBtn?.addEventListener('click', () => {
    if (!state.showLyrics) {
      setLyricsVisibility(true, { silent: true });
    }
    openNowPlayingSheet();
    setTimeout(() => {
      document.getElementById('lyrics-panel')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 280);
  });
  els.sheetCloseBtn.addEventListener('click', closeNowPlayingSheet);
  els.miniPlayBtn.addEventListener('click', () => player.togglePlay());
  els.miniPrevBtn.addEventListener('click', () => player.prev());
  els.miniNextBtn.addEventListener('click', () => player.next(false));

  els.sheetPlayBtn.addEventListener('click', () => player.togglePlay());
  els.sheetPrevBtn.addEventListener('click', () => player.prev());
  els.sheetNextBtn.addEventListener('click', () => player.next(false));
  els.shuffleBtn.addEventListener('click', () => player.toggleShuffle());
  els.repeatBtn.addEventListener('click', () => player.cycleRepeat());
  els.sheetSleepBtn.addEventListener('click', openSleepModal);

  els.sheetFavBtn.addEventListener('click', () => {
    if (player.currentTrack) toggleFavorite(player.currentTrack);
  });
  els.sheetOfflineBtn.addEventListener('click', () => {
    if (player.currentTrack) toggleOffline(player.currentTrack);
  });
  els.lyricsToggleBtn?.addEventListener('click', () => {
    setLyricsVisibility(!state.showLyrics);
  });
  els.lyricsFetchBtn.addEventListener('click', () => handleFetchLyrics(player.currentTrack));
  els.lyricsAutoBtn?.addEventListener('click', () => {
    state.autoAiLyrics = !state.autoAiLyrics;
    localStorage.setItem('sorasound_auto_ai_lyrics', String(state.autoAiLyrics));
    els.lyricsAutoBtn.classList.toggle('active', state.autoAiLyrics);
    showToast(state.autoAiLyrics ? t('lyricsAutoOnToast') : t('lyricsAutoOffToast'));
    if (state.autoAiLyrics) {
      scheduleAutoAiLyrics();
    }
  });
  els.lyricsEditBtn.addEventListener('click', openLyricsEditor);
  els.karaokeBtn?.addEventListener('click', async () => {
    try {
      const enabled = await player.toggleKaraoke();
      showToast(enabled ? t('karaokeOnToast') : t('karaokeOffToast'));
    } catch (err) {
      showToast(err.message);
    }
  });

  for (const btn of els.karaokeModeBtns || []) {
    btn.addEventListener('click', () => {
      player.setKaraokeMode(btn.dataset.karaokeMode);
    });
  }

  els.karaokeCutSlider?.addEventListener('input', (e) => {
    const pct = Number(e.target.value);
    if (els.karaokeCutValue) els.karaokeCutValue.textContent = `${pct}%`;
    player.setKaraokeVocalCut(pct / 100);
  });

  els.karaokeBassBtn?.addEventListener('click', () => {
    player.toggleKaraokeBassBoost();
  });

  els.seekSlider.addEventListener('input', () => {
    state.isSeeking = true;
    els.timeCurrent.textContent = formatDuration(Number(els.seekSlider.value));
  });
  els.seekSlider.addEventListener('change', () => {
    state.isSeeking = false;
    player.seekTo(Number(els.seekSlider.value));
  });

  for (const chip of els.speedChips) {
    chip.addEventListener('click', () => {
      player.setPlaybackRate(Number(chip.dataset.rate) || 1);
    });
  }

  els.modalCloseBtn.addEventListener('click', closeModal);
  els.modalBackdrop.addEventListener('click', (e) => {
    if (e.target === els.modalBackdrop) closeModal();
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    state.deferredInstallPrompt = e;
    updateRuntimeUI();
  });

  els.installPwaBtn?.addEventListener('click', async () => {
    if (!state.deferredInstallPrompt) return;
    state.deferredInstallPrompt.prompt();
    await state.deferredInstallPrompt.userChoice;
    state.deferredInstallPrompt = null;
    updateRuntimeUI();
  });

  let needsForegroundSync = false;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && needsForegroundSync) {
      needsForegroundSync = false;
      updateNowPlayingUI();
      if (!isArtistDirectoryFilter()) {
        syncPlayingTrackHighlights();
      }
      if (els.nowPlayingSheet.classList.contains('open')) {
        updateTimeUI();
        renderLyrics();
        renderQueue();
      }
    }
  });

  player.addEventListener('trackchange', () => {
    document.body.classList.toggle('player-playing', player.isPlaying);
    if (document.hidden) {
      needsForegroundSync = true;
      return;
    }
    updateNowPlayingUI();
    if (!isArtistDirectoryFilter()) {
      syncPlayingTrackHighlights();
    }
    scheduleAutoAiLyrics();
  });
  player.addEventListener('statechange', () => {
    document.body.classList.toggle('player-playing', player.isPlaying);
    if (document.hidden) {
      needsForegroundSync = true;
      return;
    }
    updatePlayIcons();
    if (!isArtistDirectoryFilter()) {
      syncPlayingTrackHighlights();
    }
  });
  player.addEventListener('timeupdate', () => {
    if (document.hidden) return;
    updateTimeUI();
  });
  player.addEventListener('queuechange', () => {
    if (document.hidden || !els.nowPlayingSheet.classList.contains('open')) {
      needsForegroundSync = true;
      return;
    }
    renderQueue();
  });
  player.addEventListener('settingschange', updateTransportSettingsUI);
  player.addEventListener('sleepchange', updateTransportSettingsUI);
  player.addEventListener('error', (e) => showToast(e.detail?.message || 'Playback error'));
  player.addEventListener('playcount', async (e) => {
    const tr = e.detail?.track;
    if (!tr) return;
    const localTr = state.tracks.find((item) => item.id === tr.id);
    if (localTr) {
      localTr.playCount = (Number(localTr.playCount) || 0) + 1;
      bumpDataVersion();
      if (!document.hidden && !isArtistDirectoryFilter()) {
        updateTrackPlayCountUI(localTr.id, localTr.playCount);
      }
    }
    if (navigator.onLine !== false) {
      apiJson(`/api/tracks/${encodeURIComponent(tr.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ incrementPlayCount: true }),
      }).catch(() => {});
      sendAnalyticsPing('play', tr);
    }
  });
}

function getOrCreateVisitorId() {
  const key = 'sorasound_visitor_id';
  try {
    let id = localStorage.getItem(key);
    if (!id || id.length < 6) {
      id =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID().replace(/-/g, '')
          : `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(key, id);
    }
    return id;
  } catch {
    return `v_${Date.now().toString(36)}`;
  }
}

function sendAnalyticsPing(event = 'visit', track = null) {
  if (navigator.onLine === false) return;
  const active = track || player.currentTrack;
  const payload = {
    visitorId: getOrCreateVisitorId(),
    event,
    ...(active ? { trackTitle: active.title || '', trackArtist: active.artist || '' } : {}),
  };
  fetch('/api/analytics/ping', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    keepalive: true,
  }).catch(() => {});
}

function startAnalyticsHeartbeat() {
  sendAnalyticsPing('visit');
  setInterval(() => {
    if (document.visibilityState === 'visible' || player.isPlaying) {
      sendAnalyticsPing('heartbeat');
    }
  }, 120000);
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = window.atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    out[i] = raw.charCodeAt(i);
  }
  return out;
}

function playNotificationChime() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [880, 1174.66];
    notes.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + i * 0.09);
      gain.gain.setValueAtTime(0.001, now + i * 0.09);
      gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.09 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.09 + 0.24);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.09);
      osc.stop(now + i * 0.09 + 0.26);
    });
    setTimeout(() => ctx.close().catch(() => {}), 500);
  } catch {
    // Ignore audio context errors
  }
}

function updateNotifyButtonUI() {
  if (!els.notifyToggleBtn) return;
  els.notifyToggleBtn.classList.toggle('active', Boolean(state.pushSubscribed));
  els.notifyToggleBtn.setAttribute('aria-pressed', String(Boolean(state.pushSubscribed)));
  els.notifyToggleBtn.title = state.pushSubscribed
    ? t('notifyDisableTitle')
    : t('notifyEnableTitle');
  els.notifyDot?.classList.toggle('hidden', !state.pushSubscribed);
}

function isIosNonStandalone() {
  const ua = navigator.userAgent || '';
  const isIos =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)')?.matches || window.navigator.standalone === true;
  return isIos && !isStandalone;
}

async function getSwRegistration() {
  if (!('serviceWorker' in navigator)) return null;
  if (state.swRegistration) return state.swRegistration;
  try {
    const reg = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    state.swRegistration = reg;
    return reg;
  } catch {
    return null;
  }
}

async function initPushNotifications() {
  const reg = await getSwRegistration();
  if (!reg) return;

  navigator.serviceWorker.addEventListener('message', (event) => {
    const msg = event?.data;
    if (msg?.type === 'SORASOUND_OPEN_TARGET') {
      handleNotificationDeepLink({
        trackId: msg.trackId,
        playlistId: msg.playlistId,
      });
    }
  });

  if (!('PushManager' in window) || !reg.pushManager) {
    updateNotifyButtonUI();
    return;
  }

  try {
    const existing = await reg.pushManager.getSubscription();
    state.pushSubscribed = Boolean(existing);
    updateNotifyButtonUI();
    if (existing && navigator.onLine !== false) {
      fetch('/api/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subscription: existing.toJSON() }),
      }).catch(() => {});
    }
  } catch {
    updateNotifyButtonUI();
  }
}

async function togglePushNotifications() {
  if (isIosNonStandalone()) {
    openModal('🔔 Notification (iPhone)', [
      el('p', {
        style: 'margin:0;line-height:1.65;font-size:0.9rem;color:var(--text-secondary);',
        textContent: t('notifyIosPwaHint'),
      }),
    ]);
    return;
  }

  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    showToast(t('notifyUnsupportedToast'));
    return;
  }

  const reg = await getSwRegistration();
  if (!reg?.pushManager) {
    showToast(t('notifyUnsupportedToast'));
    return;
  }

  if (els.notifyToggleBtn) els.notifyToggleBtn.disabled = true;
  try {
    const existing = await reg.pushManager.getSubscription();
    if (existing) {
      const endpoint = existing.endpoint;
      await existing.unsubscribe().catch(() => {});
      await fetch('/api/push/unsubscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint }),
      }).catch(() => {});
      state.pushSubscribed = false;
      updateNotifyButtonUI();
      showToast(t('notifyDisabledToast'));
      return;
    }

    const permission =
      Notification.permission === 'granted'
        ? 'granted'
        : await Notification.requestPermission();
    if (permission !== 'granted') {
      showToast(t('notifyDeniedToast'));
      return;
    }

    const keyData = await apiJson('/api/push/public-key');
    if (!keyData?.enabled || !keyData?.publicKey) {
      showToast(t('notifyUnsupportedToast'));
      return;
    }

    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyData.publicKey),
    });

    await apiJson('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: sub.toJSON() }),
    });

    state.pushSubscribed = true;
    updateNotifyButtonUI();
    playNotificationChime();
    showToast(t('notifyEnabledToast'));
  } catch (err) {
    showToast(err?.message || t('notifyUnsupportedToast'));
  } finally {
    if (els.notifyToggleBtn) els.notifyToggleBtn.disabled = false;
  }
}

function handleNotificationDeepLink({ trackId = null, playlistId = null } = {}) {
  let targetTrackId = trackId;
  let targetPlaylistId = playlistId;

  if (!targetTrackId && !targetPlaylistId) {
    try {
      const params = new URLSearchParams(window.location.search);
      targetTrackId = params.get('play');
      targetPlaylistId = params.get('playlist');
      if (targetTrackId || targetPlaylistId) {
        const cleanUrl = `${window.location.pathname}${window.location.hash || ''}`;
        window.history.replaceState({}, '', cleanUrl);
      }
    } catch {
      return;
    }
  }

  if (targetPlaylistId) {
    const pl = state.playlists.find((p) => p.id === targetPlaylistId);
    if (pl) {
      state.activeFilter = pl.id;
      state.searchQuery = '';
      if (els.librarySearch) els.librarySearch.value = '';
      renderFilters();
      renderOfflineBanner();
      renderTracks();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
  }

  if (targetTrackId) {
    const tracks = getFilteredTracks();
    const inView = tracks.find((tr) => tr.id === targetTrackId);
    const targetList = inView ? tracks : state.tracks;
    if (targetList.some((tr) => tr.id === targetTrackId)) {
      player.setQueue(targetList, targetTrackId);
      openNowPlayingSheet();
    }
  }
}

const INTRO_CACHE_KEY = 'sorasound_intro_cache';
let appIntroPlayedThisLoad = false;

function readCachedIntroConfig() {
  try {
    const raw = localStorage.getItem(INTRO_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function saveCachedIntroConfig(intro) {
  try {
    if (!intro || !intro.enabled || !intro.hasAudio || !intro.audioUrl) {
      localStorage.removeItem(INTRO_CACHE_KEY);
      return;
    }
    localStorage.setItem(INTRO_CACHE_KEY, JSON.stringify(intro));
  } catch {}
}

function resolveIntroAudioSrc(intro) {
  if (!intro) return '';
  if (intro.directUrl) {
    return `${intro.directUrl}${intro.directUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(intro.updatedAt || '1')}`;
  }
  return intro.audioUrl || '';
}

async function initAppIntroSound() {
  if (appIntroPlayedThisLoad) return;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('play')) return; // Skip intro when deep-linking straight to play a song
  } catch {}

  let activeIntro = readCachedIntroConfig();
  let introAudio = null;
  let unlockArmed = false;
  let playAttemptInFlight = false;

  const PLAY_TRIGGER_SELECTOR =
    '.track-play-area, .popular-card, #mini-play-btn, #sheet-play-btn, .artist-play-all-btn, .popular-action-btn';

  const stopIntro = () => {
    try {
      if (introAudio) {
        introAudio.pause();
        introAudio.currentTime = 0;
      }
    } catch {}
  };

  const cleanupUnlock = () => {
    if (unlockArmed) {
      unlockArmed = false;
      window.removeEventListener('touchend', onValidGesture, true);
      window.removeEventListener('click', onValidGesture, true);
      window.removeEventListener('keydown', onValidGesture, true);
    }
  };

  const onMusicPlay = () => {
    appIntroPlayedThisLoad = true;
    stopIntro();
    cleanupUnlock();
  };

  const tryPlayNow = () => {
    if (!introAudio || appIntroPlayedThisLoad || player.isPlaying || playAttemptInFlight) {
      return Promise.resolve(false);
    }
    playAttemptInFlight = true;
    introAudio.muted = false;
    let p;
    try {
      p = introAudio.play();
    } catch {
      playAttemptInFlight = false;
      return Promise.resolve(false);
    }
    if (!p || typeof p.then !== 'function') {
      playAttemptInFlight = false;
      appIntroPlayedThisLoad = true;
      cleanupUnlock();
      return Promise.resolve(true);
    }
    return p
      .then(() => {
        playAttemptInFlight = false;
        appIntroPlayedThisLoad = true;
        cleanupUnlock();
        return true;
      })
      .catch(() => {
        playAttemptInFlight = false;
        return false;
      });
  };

  // Silent fallback only if the mobile OS blocks unmuted autoplay before the first tap.
  function onValidGesture(e) {
    if (appIntroPlayedThisLoad || player.isPlaying) {
      cleanupUnlock();
      return;
    }
    if (e?.target?.closest?.(PLAY_TRIGGER_SELECTOR)) {
      appIntroPlayedThisLoad = true;
      cleanupUnlock();
      return;
    }
    tryPlayNow();
  }

  const armGestureUnlock = () => {
    if (unlockArmed || appIntroPlayedThisLoad || player.isPlaying) return;
    unlockArmed = true;
    window.addEventListener('touchend', onValidGesture, { capture: true, passive: true });
    window.addEventListener('click', onValidGesture, { capture: true });
    window.addEventListener('keydown', onValidGesture, { capture: true });
  };

  const setupAudioForIntro = (intro) => {
    const src = resolveIntroAudioSrc(intro);
    if (!src) return;
    if (introAudio && introAudio.dataset?.introSrc === src) {
      introAudio.volume = Math.max(0.1, Math.min(1, Number(intro.volume) || 0.85));
      return;
    }
    if (introAudio) stopIntro();
    const audio = new Audio(src);
    audio.dataset.introSrc = src;
    audio.preload = 'auto';
    audio.playsInline = true;
    audio.volume = Math.max(0.1, Math.min(1, Number(intro.volume) || 0.85));
    audio.addEventListener(
      'ended',
      () => {
        player.audio?.removeEventListener('play', onMusicPlay);
        cleanupUnlock();
      },
      { once: true }
    );
    try {
      audio.load();
    } catch {}
    introAudio = audio;
    player.audio?.addEventListener('play', onMusicPlay, { once: true });
  };

  // 1) If cached from previous open, prepare & attempt immediate playback at 0ms
  if (activeIntro?.enabled && activeIntro?.hasAudio && !player.isPlaying) {
    setupAudioForIntro(activeIntro);
    const played = await tryPlayNow();
    if (!played && !appIntroPlayedThisLoad && !player.isPlaying) {
      armGestureUnlock();
    }
  }

  // 2) Always fetch fresh config from server so updates/toggles apply right away
  if (navigator.onLine === false) return;
  try {
    const res = await fetch('/api/intro', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const fresh = data?.intro || null;
    saveCachedIntroConfig(fresh);

    if (!fresh?.enabled || !fresh?.hasAudio || !fresh?.audioUrl) {
      if (!appIntroPlayedThisLoad) {
        stopIntro();
        cleanupUnlock();
      }
      return;
    }

    if (appIntroPlayedThisLoad || player.isPlaying) return;
    setupAudioForIntro(fresh);
    const played = await tryPlayNow();
    if (!played && !appIntroPlayedThisLoad && !player.isPlaying) {
      armGestureUnlock();
    }
  } catch {
    // Intro voice is optional; fail silently
  }
}

async function init() {
  applyTheme(state.theme, { persist: false });
  bindEvents();
  requestPersistentStorage();
  const cached = loadLibraryCache();
  const prevCachedCount = cached.tracks.length;
  const prevTopTrackId = cached.tracks[0]?.id || null;
  if (cached.tracks.length > 0) {
    state.tracks = cached.tracks;
    state.playlists = cached.playlists;
    bumpDataVersion();
  }
  applyLanguage();
  updateTransportSettingsUI();
  initAppIntroSound();
  await refreshLibrary();
  handleNotificationDeepLink();
  if (
    prevCachedCount > 0 &&
    state.tracks.length > prevCachedCount &&
    state.tracks[0]?.id &&
    state.tracks[0].id !== prevTopTrackId
  ) {
    showToast(`${t('notifyNewSongsArrived')} (${state.tracks[0].title})`);
  }
  await refreshHealth();
  startAnalyticsHeartbeat();
  initPushNotifications();
}

init();
