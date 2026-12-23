import { createI18n } from './i18n.js';
import {
  APP_THEMES,
  THEME_STORAGE_KEY,
  getThemeById,
  normalizeThemeId,
} from './themes.js';

const i18n = createI18n(localStorage.getItem('sorasound_lang') || 'km');
const t = (key) => i18n.t(key);
const PASSCODE_KEY = 'sorasound_passcode';
const PAGE_SIZE = 50;

const state = {
  tracks: [],
  playlists: [],
  health: null,
  analytics: null,
  auth: { passcodeRequired: false, unlocked: true },
  theme: normalizeThemeId(localStorage.getItem(THEME_STORAGE_KEY)),
  activeTab: 'analytics',
  selectedBitrate: 64,
  previewedUrl: null,
  previewedMeta: null,
  jobs: new Map(),
  trackSearch: '',
  trackPlaylistFilter: 'all',
  trackVisibleLimit: PAGE_SIZE,
};

const els = {
  themeToggle: document.getElementById('theme-toggle'),
  themeBtnText: document.getElementById('theme-btn-text'),
  langToggle: document.getElementById('lang-toggle'),
  adminSubtitle: document.getElementById('admin-subtitle'),
  openUserText: document.getElementById('open-user-text'),
  adminAuthBtn: document.getElementById('admin-auth-btn'),
  adminAuthText: document.getElementById('admin-auth-text'),

  tabBtns: document.querySelectorAll('[data-admin-tab]'),
  views: {
    analytics: document.getElementById('admin-view-analytics'),
    convert: document.getElementById('admin-view-convert'),
    upload: document.getElementById('admin-view-upload'),
    tracks: document.getElementById('admin-view-tracks'),
    playlists: document.getElementById('admin-view-playlists'),
    status: document.getElementById('admin-view-status'),
  },

  analyticsRefreshBtn: document.getElementById('analytics-refresh-btn'),
  kpiOnline: document.getElementById('kpi-online'),
  kpiToday: document.getElementById('kpi-today'),
  kpiWeek: document.getElementById('kpi-week'),
  kpiTotal: document.getElementById('kpi-total'),
  kpiPlays: document.getElementById('kpi-plays'),
  dailyChart: document.getElementById('analytics-daily-chart'),
  devicesList: document.getElementById('analytics-devices-list'),
  topTracksList: document.getElementById('analytics-top-tracks'),
  recentVisitorsList: document.getElementById('analytics-recent-list'),

  converterBannerSlot: document.getElementById('converter-status-banner-slot'),
  ytConvertForm: document.getElementById('yt-convert-form'),
  ytUrlInput: document.getElementById('yt-url-input'),
  ytPasteBtn: document.getElementById('yt-paste-btn'),
  ytPreviewBtn: document.getElementById('yt-preview-btn'),
  qualityChips: document.querySelectorAll('.quality-pills .chip'),
  convertPlaylistSelect: document.getElementById('convert-playlist-select'),
  ytPreviewCard: document.getElementById('yt-preview-card'),
  ytPreviewThumb: document.getElementById('yt-preview-thumb'),
  ytCustomTitle: document.getElementById('yt-custom-title'),
  ytCustomArtist: document.getElementById('yt-custom-artist'),
  ytPreviewDuration: document.getElementById('yt-preview-duration'),
  jobsContainer: document.getElementById('jobs-container'),
  ytSearchForm: document.getElementById('yt-search-form'),
  ytSearchInput: document.getElementById('yt-search-input'),
  ytSearchBtn: document.getElementById('yt-search-btn'),
  ytSearchResults: document.getElementById('yt-search-results'),

  uploadForm: document.getElementById('admin-upload-form'),
  uploadInput: document.getElementById('admin-upload-input'),
  uploadFileSummary: document.getElementById('upload-file-summary'),
  uploadArtistInput: document.getElementById('upload-artist-input'),
  uploadPlaylistSelect: document.getElementById('upload-playlist-select'),
  uploadSubmitBtn: document.getElementById('admin-upload-submit'),
  uploadStatus: document.getElementById('admin-upload-status'),

  trackSearch: document.getElementById('admin-track-search'),
  trackPlaylistFilter: document.getElementById('admin-track-playlist-filter'),
  refreshBtn: document.getElementById('admin-refresh-btn'),
  tracksCount: document.getElementById('admin-tracks-count'),
  previewAudio: document.getElementById('admin-preview-audio'),
  trackList: document.getElementById('admin-track-list'),
  loadMoreBtn: document.getElementById('admin-load-more-btn'),

  createPlaylistForm: document.getElementById('admin-create-playlist-form'),
  newPlaylistName: document.getElementById('admin-new-playlist-name'),
  playlistsCount: document.getElementById('admin-playlists-count'),
  playlistList: document.getElementById('admin-playlist-list'),

  userUrlDisplay: document.getElementById('user-url-display'),
  adminUrlDisplay: document.getElementById('admin-url-display'),
  copyUserUrlBtn: document.getElementById('copy-user-url-btn'),
  copyAdminUrlBtn: document.getElementById('copy-admin-url-btn'),
  pushCountBadge: document.getElementById('admin-push-count'),
  pushForm: document.getElementById('admin-push-form'),
  pushTitleInput: document.getElementById('push-title-input'),
  pushBodyInput: document.getElementById('push-body-input'),
  pushPlaylistSelect: document.getElementById('push-playlist-select'),
  pushSubmitBtn: document.getElementById('admin-push-submit'),
  pushStatus: document.getElementById('admin-push-status'),
  introBadge: document.getElementById('admin-intro-badge'),
  introCurrentBox: document.getElementById('admin-intro-current'),
  introFilename: document.getElementById('admin-intro-filename'),
  introToggleBtn: document.getElementById('admin-intro-toggle-btn'),
  introDeleteBtn: document.getElementById('admin-intro-delete-btn'),
  introPlayer: document.getElementById('admin-intro-player'),
  introVolume: document.getElementById('admin-intro-volume'),
  introVolumeLabel: document.getElementById('admin-intro-volume-label'),
  introRecordBtn: document.getElementById('intro-record-btn'),
  introStopBtn: document.getElementById('intro-stop-btn'),
  introRecordTimer: document.getElementById('intro-record-timer'),
  introRecordedWrap: document.getElementById('intro-recorded-preview-wrap'),
  introRecordedPlayer: document.getElementById('intro-recorded-preview'),
  introSaveRecordedBtn: document.getElementById('intro-save-recorded-btn'),
  introDiscardRecordedBtn: document.getElementById('intro-discard-recorded-btn'),
  introUploadForm: document.getElementById('admin-intro-upload-form'),
  introFileInput: document.getElementById('admin-intro-file-input'),
  introUploadBtn: document.getElementById('admin-intro-upload-btn'),
  introStatus: document.getElementById('admin-intro-status'),
  ytCookiesBadge: document.getElementById('admin-yt-cookies-badge'),
  ytCookiesFile: document.getElementById('admin-yt-cookies-file'),
  ytCookiesSaveBtn: document.getElementById('admin-yt-cookies-save-btn'),
  ytCookiesDeleteBtn: document.getElementById('admin-yt-cookies-delete-btn'),
  ytCookiesStatus: document.getElementById('admin-yt-cookies-status'),
  healthGrid: document.getElementById('admin-health-grid'),
  poolsList: document.getElementById('admin-pools-list'),
  qrCard: document.getElementById('admin-qr-card'),
  qrImg: document.getElementById('admin-qr-img'),
  lanUrls: document.getElementById('admin-lan-urls'),

  modalBackdrop: document.getElementById('modal-backdrop'),
  modalTitle: document.getElementById('modal-title'),
  modalBody: document.getElementById('modal-body'),
  modalCloseBtn: document.getElementById('modal-close-btn'),
  toastContainer: document.getElementById('toast-container'),
};

function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'className') node.className = v;
    else if (k === 'textContent') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') {
      node.addEventListener(k.slice(2).toLowerCase(), v);
    } else if (v !== undefined && v !== null) {
      node.setAttribute(k, String(v));
    }
  }
  for (const child of children) {
    if (typeof child === 'string') node.appendChild(document.createTextNode(child));
    else if (child) node.appendChild(child);
  }
  return node;
}

function showToast(message) {
  const item = el('div', { className: 'toast', textContent: message });
  els.toastContainer.appendChild(item);
  setTimeout(() => item.remove(), 3200);
}

function formatDuration(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatMb(bytes) {
  return `${((Number(bytes) || 0) / (1024 * 1024)).toFixed(1)} MB`;
}

function openModal(title, nodes) {
  els.modalTitle.textContent = title;
  els.modalBody.innerHTML = '';
  for (const n of nodes) els.modalBody.appendChild(n);
  els.modalBackdrop.classList.remove('hidden');
}

function closeModal() {
  els.modalBackdrop.classList.add('hidden');
}

function getStoredPasscode() {
  return localStorage.getItem(PASSCODE_KEY) || '';
}

function promptPasscodeModal() {
  return new Promise((resolve) => {
    const desc = el('p', {
      style: 'margin:0 0 10px;font-size:0.86rem;color:var(--text-muted);',
      textContent: t('passcodeDesc'),
    });
    const input = el('input', {
      type: 'password',
      placeholder: t('passcodePlaceholder'),
      className: 'admin-text-input',
      style: 'margin-bottom:10px;',
    });
    const submitBtn = el('button', {
      type: 'submit',
      className: 'btn btn-primary',
      style: 'width:100%;',
      textContent: t('passcodeBtn'),
    });

    const form = el(
      'form',
      {
        onSubmit: async (e) => {
          e.preventDefault();
          const code = input.value.trim();
          if (!code) return;
          submitBtn.disabled = true;
          try {
            const res = await fetch('/api/auth/verify', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ passcode: code }),
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok) {
              showToast(t('passcodeInvalid'));
              submitBtn.disabled = false;
              return;
            }
            localStorage.setItem(PASSCODE_KEY, code);
            state.auth.unlocked = true;
            updateAuthBadge();
            closeModal();
            showToast(t('passcodeUnlocked'));
            resolve(true);
          } catch {
            showToast(t('passcodeInvalid'));
            submitBtn.disabled = false;
          }
        },
      },
      [desc, input, submitBtn]
    );

    openModal(t('passcodeTitle'), [form]);
    setTimeout(() => input.focus(), 60);
    els.modalCloseBtn.addEventListener('click', () => resolve(false), { once: true });
  });
}

async function apiJson(url, options = {}, _retried = false) {
  const passcode = getStoredPasscode();
  const isFormData = options.body instanceof FormData;
  const headers = {
    ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
    ...(passcode ? { 'x-app-passcode': passcode } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && data?.code === 'PASSCODE_REQUIRED' && !_retried) {
    const unlocked = await promptPasscodeModal();
    if (unlocked) return apiJson(url, options, true);
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function applyTheme(themeId, { persist = true, notify = false } = {}) {
  const theme = getThemeById(themeId);
  state.theme = theme.id;
  document.documentElement.dataset.theme = theme.id;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme.themeColor);
  if (persist) {
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme.id);
    } catch {}
  }
  if (notify) showToast(`${t('themeChangedToast')} ${t(theme.nameKey)}`);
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
        { className: 'theme-preview-card', style: `background:${theme.bg};` },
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
      grid.appendChild(
        el(
          'button',
          {
            type: 'button',
            className: `theme-option ${isActive ? 'active' : ''}`.trim(),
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
        )
      );
    }
  };
  renderOptions();
  openModal(t('themeModalTitle'), [hint, grid]);
}

function switchTab(tab) {
  state.activeTab = tab;
  for (const [name, view] of Object.entries(els.views)) {
    view?.classList.toggle('active', name === tab);
  }
  for (const btn of els.tabBtns) {
    btn.classList.toggle('active', btn.dataset.adminTab === tab);
  }
}

function updateAuthBadge() {
  if (!els.adminAuthBtn) return;
  if (!state.auth.passcodeRequired) {
    els.adminAuthBtn.classList.add('hidden');
    return;
  }
  els.adminAuthBtn.classList.remove('hidden');
  const km = i18n.lang === 'km';
  els.adminAuthText.textContent = state.auth.unlocked
    ? km
      ? 'បានដោះសោ ✓'
      : 'Unlocked ✓'
    : km
    ? 'ដោះសោ PIN'
    : 'Unlock PIN';
}

function applyLanguage() {
  const km = i18n.lang === 'km';
  document.documentElement.lang = i18n.lang;
  els.langToggle.textContent = km ? 'KM / EN' : 'EN / KM';
  if (els.themeBtnText) els.themeBtnText.textContent = t('themeBtnLabel');
  els.adminSubtitle.textContent = km
    ? 'ផ្ទាំងគ្រប់គ្រងបទចម្រៀង & បំប្លែង YouTube'
    : 'Music Library Admin & YouTube Converter';
  els.openUserText.textContent = km ? 'ផ្ទាំងអ្នកប្រើ' : 'Listener View';
  updateAuthBadge();
  renderPlaylistSelectors();
  renderTracks();
  renderPlaylists();
  renderStatus();
  renderAnalytics();
  renderJobs();
}

async function refreshAnalytics() {
  try {
    state.analytics = await apiJson('/api/analytics/summary');
    renderAnalytics();
  } catch (err) {
    // Ignore silently until unlocked
  }
}

function formatTimeAgo(ts) {
  const diffSec = Math.max(0, Math.floor((Date.now() - (Number(ts) || 0)) / 1000));
  const km = i18n.lang === 'km';
  if (diffSec < 60) return km ? 'មុននេះបន្តិច' : 'just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return km ? `${min} នាទីមុន` : `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return km ? `${hr} ម៉ោងមុន` : `${hr}h ago`;
  const day = Math.floor(hr / 24);
  return km ? `${day} ថ្ងៃមុន` : `${day}d ago`;
}

function renderAnalytics() {
  const a = state.analytics;
  if (!a) return;
  const km = i18n.lang === 'km';

  if (els.kpiOnline) els.kpiOnline.textContent = String(a.onlineNow ?? 0);
  if (els.kpiToday) els.kpiToday.textContent = String(a.todayUsers ?? 0);
  if (els.kpiWeek) els.kpiWeek.textContent = String(a.weekUsers ?? 0);
  if (els.kpiTotal) els.kpiTotal.textContent = String(a.totalUsers ?? 0);
  if (els.kpiPlays) els.kpiPlays.textContent = String(a.totalPlays ?? 0);

  if (els.dailyChart) {
    els.dailyChart.innerHTML = '';
    const days = Array.isArray(a.dailyChart) ? a.dailyChart : [];
    const maxVal = Math.max(1, ...days.map((d) => d.count || 0));
    for (const d of days) {
      const pct = Math.max(4, Math.round(((d.count || 0) / maxVal) * 100));
      els.dailyChart.appendChild(
        el('div', { className: 'bar-col' }, [
          el('span', { className: 'bar-val', textContent: String(d.count || 0) }),
          el('div', { className: 'bar-track' }, [
            el('div', { className: 'bar-fill', style: `height:${pct}%` }),
          ]),
          el('span', { className: 'bar-label', textContent: d.label }),
        ])
      );
    }
  }

  if (els.devicesList) {
    els.devicesList.innerHTML = '';
    const d = a.devices || { android: 0, ios: 0, desktop: 0, other: 0 };
    const total = Math.max(1, (d.android || 0) + (d.ios || 0) + (d.desktop || 0) + (d.other || 0));
    const rows = [
      { label: '🤖 Android', count: d.android || 0 },
      { label: '🍎 iPhone / iPad (iOS)', count: d.ios || 0 },
      { label: km ? '💻 កុំព្យូទ័រ (Desktop)' : '💻 Desktop', count: d.desktop || 0 },
      { label: km ? '🌐 ផ្សេងៗ' : '🌐 Other', count: d.other || 0 },
    ];
    for (const r of rows) {
      const pct = Math.round((r.count / total) * 100);
      els.devicesList.appendChild(
        el('div', { className: 'device-row' }, [
          el('div', { className: 'admin-pool-head' }, [
            el('strong', { textContent: r.label }),
            el('span', { textContent: `${r.count} (${pct}%)` }),
          ]),
          el('div', { className: 'progress-bar' }, [
            el('div', { className: 'progress-fill', style: `width:${pct}%` }),
          ]),
        ])
      );
    }
  }

  if (els.topTracksList) {
    els.topTracksList.innerHTML = '';
    const top = Array.isArray(a.topTracks) ? a.topTracks : [];
    if (top.length === 0) {
      els.topTracksList.appendChild(
        el('div', {
          className: 'admin-status-note',
          textContent: km ? 'មិនទាន់មានទិន្នន័យចាក់ចម្រៀងនៅឡើយទេ' : 'No play data yet',
        })
      );
    } else {
      top.forEach((tr, idx) => {
        els.topTracksList.appendChild(
          el('div', { className: 'admin-track-row' }, [
            el('div', { className: 'admin-track-left' }, [
              el('span', { className: 'rank-badge', textContent: `#${idx + 1}` }),
              el('img', {
                src: tr.coverUrl,
                alt: tr.title,
                loading: 'lazy',
                onError: (e) => {
                  if (!e.target.dataset.fb) {
                    e.target.dataset.fb = '1';
                    e.target.src = '/icons/icon-192.png';
                  }
                },
              }),
              el('div', { className: 'admin-track-meta' }, [
                el('strong', { textContent: tr.title }),
                el('span', { textContent: tr.artist || '—' }),
              ]),
            ]),
            el('span', {
              className: 'admin-count-pill',
              textContent: `▶ ${tr.playCount}`,
            }),
          ])
        );
      });
    }
  }

  if (els.recentVisitorsList) {
    els.recentVisitorsList.innerHTML = '';
    const rec = Array.isArray(a.recentVisitors) ? a.recentVisitors : [];
    if (rec.length === 0) {
      els.recentVisitorsList.appendChild(
        el('div', {
          className: 'admin-status-note',
          textContent: km
            ? 'មិនទាន់មានអ្នកចូលប្រើទេ — ពេលអ្នកស្តាប់បើកលីង / ប្រព័ន្ធនឹងបង្ហាញភ្លាម'
            : 'No visitors recorded yet. Data appears as soon as listeners open /.',
        })
      );
    } else {
      const iconMap = { android: '🤖', ios: '🍎', desktop: '💻', other: '🌐' };
      for (const v of rec) {
        els.recentVisitorsList.appendChild(
          el('div', { className: 'admin-track-row' }, [
            el('div', { className: 'admin-track-meta' }, [
              el('strong', {
                textContent: `${v.online ? '🟢 ' : ''}${iconMap[v.device] || '📱'} ${v.device.toUpperCase()} · #${v.idShort}`,
              }),
              el('span', {
                textContent: v.lastTrack
                  ? `♪ ${v.lastTrack}`
                  : km
                  ? `ចូលមើល ${v.visits} ដង`
                  : `${v.visits} visits`,
              }),
            ]),
            el('span', {
              className: 'admin-count-pill',
              textContent: formatTimeAgo(v.lastSeen),
            }),
          ])
        );
      }
    }
  }
}

async function refreshAuthStatus() {
  try {
    const passcode = getStoredPasscode();
    const res = await fetch('/api/auth/status', {
      headers: passcode ? { 'x-app-passcode': passcode } : {},
    });
    if (res.ok) {
      state.auth = await res.json();
      updateAuthBadge();
    }
  } catch {}
}

async function refreshLibrary() {
  try {
    const data = await apiJson('/api/tracks');
    state.tracks = Array.isArray(data.tracks) ? data.tracks : [];
    state.playlists = Array.isArray(data.playlists) ? data.playlists : [];
    renderPlaylistSelectors();
    renderTracks();
    renderPlaylists();
    renderStatus();
  } catch (err) {
    showToast(err.message);
  }
}

async function refreshHealth() {
  try {
    state.health = await apiJson('/api/health');
    renderConverterBanner();
    renderStatus();
  } catch {}
}

function renderConverterBanner() {
  if (!els.converterBannerSlot) return;
  els.converterBannerSlot.innerHTML = '';
  const h = state.health;
  if (h && !h.converterSupported) {
    const noticeText = h.converterRemote ? t('remoteConverterWaking') : t('vercelConverterNotice');
    els.converterBannerSlot.appendChild(
      el('div', {
        className: 'job-card',
        style:
          'margin-bottom:14px;border-color:rgba(245,158,11,0.45);color:var(--accent-soft);font-size:0.84rem;',
        textContent: noticeText,
      })
    );
  }
}

function renderPlaylistSelectors() {
  const km = i18n.lang === 'km';
  const sorted = [...state.playlists].sort((a, b) => (b.trackIds?.length || 0) - (a.trackIds?.length || 0));

  const fillOptionalSelect = (selectEl) => {
    if (!selectEl) return;
    const prev = selectEl.value;
    selectEl.innerHTML = '';
    selectEl.appendChild(
      el('option', {
        value: '',
        textContent: km ? '— មិនបញ្ចូលក្នុង Playlist ទេ —' : '— Do not add to playlist —',
      })
    );
    for (const pl of sorted) {
      selectEl.appendChild(
        el('option', { value: pl.id, textContent: `${pl.name} (${pl.trackIds.length})` })
      );
    }
    if ([...selectEl.options].some((o) => o.value === prev)) selectEl.value = prev;
  };

  fillOptionalSelect(els.convertPlaylistSelect);
  fillOptionalSelect(els.uploadPlaylistSelect);
  fillOptionalSelect(els.pushPlaylistSelect);

  if (els.trackPlaylistFilter) {
    const prev = state.trackPlaylistFilter;
    els.trackPlaylistFilter.innerHTML = '';
    els.trackPlaylistFilter.appendChild(
      el('option', {
        value: 'all',
        textContent: km ? `បទទាំងអស់ (${state.tracks.length})` : `All Tracks (${state.tracks.length})`,
      })
    );
    for (const pl of sorted) {
      els.trackPlaylistFilter.appendChild(
        el('option', { value: pl.id, textContent: `${pl.name} (${pl.trackIds.length})` })
      );
    }
    els.trackPlaylistFilter.value = [...els.trackPlaylistFilter.options].some((o) => o.value === prev)
      ? prev
      : 'all';
  }
}

/* YOUTUBE CONVERTER */
async function handlePreviewUrl() {
  const url = els.ytUrlInput.value.trim();
  if (!url) return;
  els.ytPreviewBtn.disabled = true;
  try {
    const { info } = await apiJson('/api/youtube/info', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    state.previewedUrl = info.url;
    state.previewedMeta = {
      url: info.url,
      duration: info.duration || 0,
      thumbnail: info.thumbnail || '',
    };
    els.ytPreviewThumb.src = info.thumbnail;
    els.ytCustomTitle.value = info.title;
    els.ytCustomArtist.value = info.artist;
    els.ytPreviewDuration.textContent = formatDuration(info.duration);
    els.ytPreviewCard.classList.remove('hidden');
  } catch (err) {
    showToast(err.message || t('toastInvalidUrl'));
  } finally {
    els.ytPreviewBtn.disabled = false;
  }
}

async function startConversion({ url, title, artist, duration, thumbnail }) {
  const targetPlaylistId = els.convertPlaylistSelect?.value || '';
  const tempId = `cloud-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const isCloudInline = Boolean(state.health?.converterCloudBuiltIn);
  let progressTick = null;

  if (isCloudInline) {
    state.jobs.set(tempId, {
      id: tempId,
      url,
      status: 'running',
      stage: 'downloading',
      percent: 18,
      message: i18n.lang === 'km' ? 'កំពុងទាញយក និងបំប្លែងលើ Cloud...' : 'Converting on Cloud...',
      track: title ? { title } : null,
      targetPlaylistId,
    });
    renderJobs();
    progressTick = setInterval(() => {
      const cur = state.jobs.get(tempId);
      if (!cur || cur.status !== 'running') return;
      cur.percent = Math.min(92, (cur.percent || 18) + 6);
      if (cur.percent >= 72) cur.stage = 'uploading';
      else if (cur.percent >= 50) cur.stage = 'converting';
      renderJobs();
    }, 1500);
  }

  try {
    const payload = {
      url,
      bitrate: state.selectedBitrate,
      ...(title ? { title } : {}),
      ...(artist ? { artist } : {}),
      ...(duration ? { duration } : {}),
      ...(thumbnail ? { thumbnail } : {}),
      ...(targetPlaylistId ? { playlistId: targetPlaylistId } : {}),
    };
    const { job } = await apiJson('/api/youtube/convert', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    if (progressTick) {
      clearInterval(progressTick);
      progressTick = null;
    }
    state.jobs.delete(tempId);
    state.jobs.set(job.id, { ...job, targetPlaylistId });
    renderJobs();

    if (job.status === 'completed') {
      if (!handledJobs.has(job.id)) {
        handledJobs.add(job.id);
        if (targetPlaylistId && job.track?.id && !isCloudInline) {
          await apiJson(`/api/playlists/${encodeURIComponent(targetPlaylistId)}`, {
            method: 'PATCH',
            body: JSON.stringify({ addTrackId: job.track.id }),
          }).catch(() => {});
        }
        showToast(t('toastConverted'));
        await refreshLibrary();
      }
      return;
    }

    if (job.status !== 'failed') {
      subscribeToJob(job.id, targetPlaylistId);
    }
  } catch (err) {
    if (progressTick) {
      clearInterval(progressTick);
      progressTick = null;
    }
    if (state.jobs.has(tempId)) {
      state.jobs.set(tempId, {
        id: tempId,
        url,
        status: 'failed',
        stage: 'failed',
        percent: 0,
        error: err.message || t('toastInvalidUrl'),
        track: title ? { title } : null,
      });
      renderJobs();
    }
    showToast(err.message || t('toastInvalidUrl'));
  }
}

const handledJobs = new Set();

function subscribeToJob(jobId, targetPlaylistId) {
  let stopped = false;
  let pollTimer = null;
  let errors = 0;

  const stop = () => {
    stopped = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  };

  const pollOnce = async () => {
    if (stopped) return;
    try {
      const { job } = await apiJson(`/api/youtube/jobs/${encodeURIComponent(jobId)}`);
      errors = 0;
      state.jobs.set(job.id, { ...job, targetPlaylistId });
      renderJobs();
      if (job.status === 'completed') {
        stop();
        if (!handledJobs.has(job.id)) {
          handledJobs.add(job.id);
          if (targetPlaylistId && job.track?.id) {
            await apiJson(`/api/playlists/${encodeURIComponent(targetPlaylistId)}`, {
              method: 'PATCH',
              body: JSON.stringify({ addTrackId: job.track.id }),
            }).catch(() => {});
          }
          showToast(t('toastConverted'));
          await refreshLibrary();
        }
      } else if (job.status === 'failed') {
        stop();
      }
    } catch {
      errors += 1;
      if (errors >= 8) stop();
    }
  };

  pollOnce();
  pollTimer = setInterval(pollOnce, 1000);
}

function renderJobs() {
  if (!els.jobsContainer) return;
  els.jobsContainer.innerHTML = '';
  for (const job of [...state.jobs.values()].reverse()) {
    const stageText = t(`stage_${job.stage}`) || job.message || '';
    const card = el('div', { className: 'job-card' }, [
      el('div', { className: 'job-head' }, [
        el('strong', { textContent: job.track?.title || stageText }),
        el('span', { className: 'job-percent', textContent: `${job.percent || 0}%` }),
      ]),
      el('div', { className: 'progress-bar' }, [
        el('div', {
          className: 'progress-fill',
          style: `width:${Math.max(3, job.percent || 0)}%`,
        }),
      ]),
      el('div', {
        style: 'font-size:0.78rem;color:var(--text-muted);margin-top:6px;',
        textContent: job.status === 'failed' ? job.error || stageText : stageText,
      }),
    ]);

    if (job.status === 'running' || job.status === 'queued') {
      card.appendChild(
        el('div', { className: 'job-actions' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-ghost',
            textContent: t('cancelBtn'),
            onClick: () =>
              apiJson(`/api/youtube/jobs/${encodeURIComponent(job.id)}/cancel`, { method: 'POST' }),
          }),
        ])
      );
    }
    els.jobsContainer.appendChild(card);
  }
}

async function handleYouTubeSearch(e) {
  e.preventDefault();
  const q = els.ytSearchInput.value.trim();
  if (!q) return;
  els.ytSearchBtn.disabled = true;
  els.ytSearchResults.innerHTML = '<div style="color:var(--text-muted);font-size:0.85rem;">Loading...</div>';
  try {
    const { results } = await apiJson(`/api/youtube/search?q=${encodeURIComponent(q)}`);
    els.ytSearchResults.innerHTML = '';
    if (!results || results.length === 0) {
      els.ytSearchResults.appendChild(
        el('div', { style: 'color:var(--text-muted);font-size:0.85rem;', textContent: t('ytSearchEmpty') })
      );
      return;
    }
    for (const item of results) {
      els.ytSearchResults.appendChild(
        el('div', { className: 'yt-result-card' }, [
          el('div', { className: 'yt-result-thumb' }, [
            el('img', { src: item.thumbnail, alt: item.title, loading: 'lazy' }),
            el('span', { className: 'yt-result-dur', textContent: formatDuration(item.duration) }),
          ]),
          el('div', { className: 'yt-result-body' }, [
            el('div', { className: 'yt-result-title', textContent: item.title }),
            el('div', { className: 'yt-result-artist', textContent: item.artist }),
            el('button', {
              type: 'button',
              className: 'btn btn-primary',
              textContent: t('quickConvertBtn'),
              onClick: () => {
                els.ytUrlInput.value = item.url;
                startConversion({
                  url: item.url,
                  title: item.title,
                  artist: item.artist,
                  duration: item.duration,
                  thumbnail: item.thumbnail,
                });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              },
            }),
          ]),
        ])
      );
    }
  } catch (err) {
    els.ytSearchResults.innerHTML = '';
    showToast(err.message);
  } finally {
    els.ytSearchBtn.disabled = false;
  }
}

/* UPLOAD LOCAL MP3 */
async function handleUploadSubmit(e) {
  e.preventDefault();
  const files = els.uploadInput.files;
  if (!files || files.length === 0) {
    showToast(i18n.lang === 'km' ? 'សូមជ្រើសរើសឯកសារចម្រៀងជាមុនសិន' : 'Please select audio files first');
    return;
  }
  const fd = new FormData();
  for (const f of files) fd.append('files', f);
  const artist = els.uploadArtistInput.value.trim();
  if (artist) fd.append('artist', artist);
  const targetPlaylistId = els.uploadPlaylistSelect.value || '';

  els.uploadSubmitBtn.disabled = true;
  els.uploadStatus.textContent = i18n.lang === 'km' ? 'កំពុងបង្ហោះ...' : 'Uploading...';
  try {
    const { tracks } = await apiJson('/api/tracks/upload', { method: 'POST', body: fd });
    if (targetPlaylistId && Array.isArray(tracks)) {
      for (const tr of tracks) {
        await apiJson(`/api/playlists/${encodeURIComponent(targetPlaylistId)}`, {
          method: 'PATCH',
          body: JSON.stringify({ addTrackId: tr.id }),
        }).catch(() => {});
      }
    }
    els.uploadInput.value = '';
    els.uploadFileSummary.classList.add('hidden');
    els.uploadStatus.textContent = `✓ ${t('toastUploaded')} (${tracks?.length || 0})`;
    showToast(t('toastUploaded'));
    await refreshLibrary();
  } catch (err) {
    els.uploadStatus.textContent = err.message;
    showToast(err.message);
  } finally {
    els.uploadSubmitBtn.disabled = false;
  }
}

/* TRACKS MANAGEMENT */
function getFilteredAdminTracks() {
  let list = state.tracks;
  if (state.trackPlaylistFilter !== 'all') {
    const pl = state.playlists.find((p) => p.id === state.trackPlaylistFilter);
    const ids = new Set(pl?.trackIds || []);
    list = list.filter((tr) => ids.has(tr.id));
  }
  const q = state.trackSearch.trim().toLowerCase();
  if (q) {
    list = list.filter(
      (tr) =>
        (tr.title || '').toLowerCase().includes(q) ||
        (tr.artist || '').toLowerCase().includes(q)
    );
  }
  return list;
}

function openTrackPlaylistPicker(track) {
  const buttons = state.playlists.map((pl) =>
    el('button', {
      type: 'button',
      className: 'modal-action-btn',
      textContent: `${pl.name} (${pl.trackIds.length})`,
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

function openTrackInstrumentalModal(track) {
  const km = i18n.lang === 'km';
  const statusEl = el('p', {
    style: 'margin:0 0 12px;font-size:0.86rem;color:var(--text-muted);',
    textContent: track.hasInstrumental
      ? km
        ? '✨ បទនេះមានភ្លេងសុទ្ធ 100% ស្ទូឌីយោរួចហើយ (ពេលអ្នកប្រើចុចខារ៉ាអូខេ នឹងលេងភ្លេងសុទ្ធនេះដោយផ្ទាល់)។'
        : '✨ Studio 100% Instrumental track is attached (Karaoke mode plays it directly).'
      : km
        ? 'មិនទាន់មានភ្លេងសុទ្ធទេ (បច្ចុប្បន្នប្រើ STFT Auto)។ បញ្ចូលឯកសារភ្លេងសុទ្ធ (MP3/M4A/WAV) ខាងក្រោម៖'
        : 'No Studio Instrumental attached yet (using STFT Auto). Upload an instrumental MP3/M4A/WAV below:',
  });

  const fileInput = el('input', {
    type: 'file',
    accept: 'audio/*',
    className: 'input-field',
    style: 'margin-bottom:10px;padding:8px;',
  });

  const uploadBtn = el('button', {
    type: 'button',
    className: 'btn btn-primary',
    textContent: km ? '⬆️ បញ្ចូល / ប្តូរភ្លេងសុទ្ធ' : '⬆️ Upload Instrumental',
    onClick: async () => {
      const file = fileInput.files?.[0];
      if (!file) {
        showToast(km ? 'សូមជ្រើសរើសឯកសារភ្លេងសុទ្ធជាមុន!' : 'Please select an audio file first!');
        return;
      }
      uploadBtn.disabled = true;
      uploadBtn.textContent = km ? 'កំពុងបញ្ចូល...' : 'Uploading...';
      try {
        const fd = new FormData();
        fd.append('file', file);
        await apiJson(`/api/tracks/${encodeURIComponent(track.id)}/instrumental`, {
          method: 'POST',
          body: fd,
        });
        closeModal();
        showToast(km ? '✨ បានបញ្ចូលភ្លេងសុទ្ធ 100% រួចរាល់!' : '✨ Studio Instrumental uploaded!');
        await refreshLibrary();
      } catch (err) {
        showToast(err.message);
        uploadBtn.disabled = false;
        uploadBtn.textContent = km ? '⬆️ បញ្ចូល / ប្តូរភ្លេងសុទ្ធ' : '⬆️ Upload Instrumental';
      }
    },
  });

  const nodes = [statusEl, fileInput, uploadBtn];

  if (track.hasInstrumental && track.instrumentalUrl) {
    nodes.push(
      el('button', {
        type: 'button',
        className: 'modal-action-btn',
        textContent: km ? '▶ ស្តាប់សាកល្បងភ្លេងសុទ្ធ' : '▶ Preview Instrumental',
        onClick: () => {
          els.previewAudio.src = track.instrumentalUrl;
          els.previewAudio.classList.remove('hidden');
          els.previewAudio.play().catch(() => {});
        },
      }),
      el('button', {
        type: 'button',
        className: 'modal-action-btn',
        style: 'color:#f87171;',
        textContent: km ? '🗑️ លុបភ្លេងសុទ្ធចេញ' : '🗑️ Remove Instrumental',
        onClick: async () => {
          try {
            await apiJson(`/api/tracks/${encodeURIComponent(track.id)}/instrumental`, {
              method: 'DELETE',
            });
            closeModal();
            showToast(km ? 'បានលុបភ្លេងសុទ្ធចេញ' : 'Instrumental removed');
            await refreshLibrary();
          } catch (err) {
            showToast(err.message);
          }
        },
      })
    );
  }

  openModal(`${km ? '🎤 ភ្លេងសុទ្ធ' : '🎤 Studio Instrumental'} · ${track.title}`, nodes);
}

function renderTracks() {
  if (!els.trackList) return;
  const filtered = getFilteredAdminTracks();
  els.tracksCount.textContent = `${filtered.length} ${t('tracksCount')}`;
  els.trackList.innerHTML = '';

  const slice = filtered.slice(0, state.trackVisibleLimit);
  for (const tr of slice) {
    const coverSrc = tr.coverUrl || `/api/cover/${encodeURIComponent(tr.id)}`;
    const row = el('div', { className: 'admin-track-row' }, [
      el('div', { className: 'admin-track-left' }, [
        el('img', {
          src: coverSrc,
          alt: tr.title,
          loading: 'lazy',
          onError: (e) => {
            if (!e.target.dataset.fb) {
              e.target.dataset.fb = '1';
              e.target.src = '/icons/icon-192.png';
            }
          },
        }),
        el('div', { className: 'admin-track-meta' }, [
          el('strong', { textContent: tr.title }),
          el('span', {
            textContent: `${tr.artist || '—'} · ${formatDuration(tr.duration)} · ${formatMb(tr.sizeBytes)}${tr.hasInstrumental ? ' · ✨ ភ្លេងសុទ្ធ' : ''}`,
          }),
        ]),
      ]),
      el('div', { className: 'admin-row-actions' }, [
        el('button', {
          type: 'button',
          className: 'admin-mini-btn',
          textContent: '▶',
          title: 'Preview',
          onClick: () => {
            els.previewAudio.src = tr.audioUrl || `/api/stream/${encodeURIComponent(tr.id)}`;
            els.previewAudio.classList.remove('hidden');
            els.previewAudio.play().catch(() => {});
          },
        }),
        el('button', {
          type: 'button',
          className: `admin-mini-btn ${tr.hasInstrumental ? 'active' : ''}`,
          style: tr.hasInstrumental ? 'border-color:rgba(16,185,129,0.65);color:#34d399;' : '',
          textContent: '🎤',
          title: i18n.lang === 'km' ? 'ដាក់ភ្លេងសុទ្ធខារ៉ាអូខេ' : 'Studio Instrumental',
          onClick: () => openTrackInstrumentalModal(tr),
        }),
        el('button', {
          type: 'button',
          className: 'admin-mini-btn',
          textContent: '+PL',
          title: t('addToPlaylist'),
          onClick: () => openTrackPlaylistPicker(tr),
        }),
        el('button', {
          type: 'button',
          className: 'admin-mini-btn',
          textContent: '✏️',
          title: t('editTrack'),
          onClick: async () => {
            const newTitle = window.prompt(t('editTitlePrompt'), tr.title);
            if (newTitle === null) return;
            const newArtist = window.prompt(t('editArtistPrompt'), tr.artist);
            if (newArtist === null) return;
            try {
              await apiJson(`/api/tracks/${encodeURIComponent(tr.id)}`, {
                method: 'PATCH',
                body: JSON.stringify({ title: newTitle, artist: newArtist }),
              });
              showToast('✓');
              await refreshLibrary();
            } catch (err) {
              showToast(err.message);
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'admin-mini-btn danger',
          textContent: '🗑️',
          title: t('deleteTrack'),
          onClick: async () => {
            if (!window.confirm(`${t('confirmDelete')}\n${tr.title}`)) return;
            try {
              await apiJson(`/api/tracks/${encodeURIComponent(tr.id)}`, { method: 'DELETE' });
              showToast('✓');
              await refreshLibrary();
            } catch (err) {
              showToast(err.message);
            }
          },
        }),
      ]),
    ]);
    els.trackList.appendChild(row);
  }

  els.loadMoreBtn.classList.toggle('hidden', filtered.length <= state.trackVisibleLimit);
}

/* PLAYLISTS MANAGEMENT */
function renderPlaylists() {
  if (!els.playlistList) return;
  const km = i18n.lang === 'km';
  const sorted = [...state.playlists].sort((a, b) => (b.trackIds?.length || 0) - (a.trackIds?.length || 0));
  els.playlistsCount.textContent = `${sorted.length}`;
  els.playlistList.innerHTML = '';

  for (const pl of sorted) {
    els.playlistList.appendChild(
      el('div', { className: 'admin-playlist-row' }, [
        el('div', { className: 'admin-track-meta' }, [
          el('strong', { textContent: pl.name }),
          el('span', { textContent: `${pl.trackIds.length} ${t('tracksCount')}` }),
        ]),
        el('div', { className: 'admin-row-actions' }, [
          el('button', {
            type: 'button',
            className: 'admin-mini-btn',
            textContent: km ? '👁️ មើលបទ' : '👁️ View',
            onClick: () => {
              state.trackPlaylistFilter = pl.id;
              state.trackVisibleLimit = PAGE_SIZE;
              els.trackPlaylistFilter.value = pl.id;
              renderTracks();
              switchTab('tracks');
            },
          }),
          el('button', {
            type: 'button',
            className: 'admin-mini-btn',
            textContent: '🔔',
            title: km ? 'ផ្ញើ Notification ប្រកាសអាល់ប៊ុមនេះ' : 'Notify all users about this playlist',
            onClick: async () => {
              const confirmMsg = km
                ? `ផ្ញើ Notification ប្រកាសអាល់ប៊ុម "${pl.name}" (${pl.trackIds.length} បទ) ទៅអ្នកប្រើទាំងអស់មែនទេ?`
                : `Send push notification for "${pl.name}" (${pl.trackIds.length} tracks) to all subscribers?`;
              if (!window.confirm(confirmMsg)) return;
              try {
                const res = await apiJson('/api/push/broadcast', {
                  method: 'POST',
                  body: JSON.stringify({
                    title: `💿 អាល់ប៊ុម / តារាចម្រៀង៖ ${pl.name}`,
                    body: `មានបទចម្រៀងថ្មី (${pl.trackIds.length} បទ) — ចុចដើម្បីស្ដាប់ឥឡូវ!`,
                    playlistId: pl.id,
                  }),
                });
                showToast(
                  km
                    ? `🔔 បានផ្ញើទៅ ${res.sent || 0}/${res.total || 0} ឧបករណ៍!`
                    : `🔔 Sent to ${res.sent || 0}/${res.total || 0} devices!`
                );
              } catch (err) {
                showToast(err.message);
              }
            },
          }),
          el('button', {
            type: 'button',
            className: 'admin-mini-btn',
            textContent: '✏️',
            onClick: async () => {
              const name = window.prompt(km ? 'ឈ្មោះ Playlist ថ្មី៖' : 'New playlist name:', pl.name);
              if (!name || !name.trim()) return;
              try {
                await apiJson(`/api/playlists/${encodeURIComponent(pl.id)}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ name: name.trim() }),
                });
                showToast('✓');
                await refreshLibrary();
              } catch (err) {
                showToast(err.message);
              }
            },
          }),
          el('button', {
            type: 'button',
            className: 'admin-mini-btn danger',
            textContent: '🗑️',
            onClick: async () => {
              const msg = km
                ? `លុប Playlist "${pl.name}" មែនទេ? (បទចម្រៀងមិនត្រូវបានលុបទេ)`
                : `Delete playlist "${pl.name}"? (Tracks stay in library)`;
              if (!window.confirm(msg)) return;
              try {
                await apiJson(`/api/playlists/${encodeURIComponent(pl.id)}`, { method: 'DELETE' });
                showToast('✓');
                await refreshLibrary();
              } catch (err) {
                showToast(err.message);
              }
            },
          }),
        ]),
      ])
    );
  }
}

/* SYSTEM STATUS & CLOUD POOLS */
function renderStatus() {
  const origin = window.location.origin;
  const userUrl = `${origin}/`;
  const adminUrl = `${origin}/admin`;
  if (els.userUrlDisplay) els.userUrlDisplay.textContent = userUrl;
  if (els.adminUrlDisplay) els.adminUrlDisplay.textContent = adminUrl;

  if (els.healthGrid) {
    els.healthGrid.innerHTML = '';
    const h = state.health;
    const km = i18n.lang === 'km';
    const items = [
      { label: km ? 'បទចម្រៀងសរុប' : 'Total Tracks', val: `${state.tracks.length}`, ok: true },
      { label: km ? 'Playlist សរុប' : 'Total Playlists', val: `${state.playlists.length}`, ok: true },
      {
        label: 'Cloud Storage',
        val: h?.cloud?.storageProviderLabel || '—',
        ok: Boolean(h?.cloud?.enabled),
      },
      {
        label: 'YouTube Converter',
        val: h?.converterCloudBuiltIn
          ? km
            ? 'Cloud 24/7 ✓ (មិនបាច់បើក PC)'
            : 'Cloud 24/7 ✓ (Serverless)'
          : h?.converterSupported
          ? km
            ? 'រួចរាល់ ✓'
            : 'Ready ✓'
          : h?.converterRemote
          ? km
            ? 'Remote (Vercel)'
            : 'Remote (Vercel)'
          : km
          ? 'ប្រើលើ PC Local'
          : 'PC Local Only',
        ok: Boolean(h?.converterSupported),
      },
      {
        label: 'AI Lyrics (Gemini)',
        val: h?.ai?.lyricsEnabled ? 'ON ✓' : 'OFF',
        ok: Boolean(h?.ai?.lyricsEnabled),
      },
      {
        label: km ? '🔔 ដំណឹង Push' : '🔔 Push Notifications',
        val: h?.push?.enabled
          ? km
            ? `ON ✓ (${h.push.subscriberCount || 0} ឧបករណ៍)`
            : `ON ✓ (${h.push.subscriberCount || 0} devices)`
          : 'OFF',
        ok: Boolean(h?.push?.enabled),
      },
      {
        label: 'Admin PIN (APP_PASSCODE)',
        val: h?.passcodeRequired ? (km ? 'បានបើកការពារ 🔒' : 'Protected 🔒') : km ? 'មិនទាន់ដាក់ PIN' : 'Not set',
        ok: Boolean(h?.passcodeRequired),
      },
    ];
    for (const item of items) {
      els.healthGrid.appendChild(
        el('div', { className: 'health-item' }, [
          el('strong', { textContent: item.label }),
          el('span', { className: item.ok ? 'ok-text' : '', textContent: item.val }),
        ])
      );
    }
    if (els.pushCountBadge) {
      const count = h?.push?.subscriberCount || 0;
      els.pushCountBadge.textContent = km ? `${count} ឧបករណ៍` : `${count} devices`;
    }
  }

  if (els.poolsList) {
    els.poolsList.innerHTML = '';
    const km = i18n.lang === 'km';
    const byHost = new Map();
    for (const tr of state.tracks) {
      let host = 'Local';
      if (tr.audioUrl && /^https?:\/\//i.test(tr.audioUrl)) {
        try {
          host = new URL(tr.audioUrl).host.toLowerCase();
        } catch {}
      }
      const cur = byHost.get(host) || { count: 0, bytes: 0 };
      cur.count += 1;
      cur.bytes += Number(tr.sizeBytes) || 0;
      byHost.set(host, cur);
    }

    const configuredPools = Array.isArray(state.health?.cloud?.pools)
      ? [...state.health.cloud.pools].sort((a, b) => (a.index || 0) - (b.index || 0))
      : [];

    const displayPools = [];
    const seenHosts = new Set();

    for (const p of configuredPools) {
      const hostKey = String(p.host || '').toLowerCase();
      seenHosts.add(hostKey);
      const stat = byHost.get(hostKey) || { count: 0, bytes: 0 };
      displayPools.push({
        label: `Pool ${p.index} · ${p.host}`,
        count: stat.count,
        bytes: stat.bytes,
        capacityMb: Number(p.capacityMb) || 1024,
        softLimitMb: Number(p.softLimitMb) || 850,
      });
    }

    // Include any track hosts not listed in configuredPools (e.g. Local or external S3)
    let extraIdx = displayPools.length;
    for (const [host, stat] of byHost.entries()) {
      if (seenHosts.has(host)) continue;
      extraIdx += 1;
      displayPools.push({
        label: `Pool ${extraIdx} · ${host}`,
        count: stat.count,
        bytes: stat.bytes,
        capacityMb: 1024,
        softLimitMb: 850,
      });
    }

    if (displayPools.length > 0) {
      const totalUsedMb = displayPools.reduce((sum, p) => sum + p.bytes / (1024 * 1024), 0);
      const totalCapMb = displayPools.reduce((sum, p) => sum + p.capacityMb, 0);
      const totalFreeMb = Math.max(0, totalCapMb - totalUsedMb);
      const totalPct = Math.min(100, Math.round((totalUsedMb / Math.max(1, totalCapMb)) * 100));
      els.poolsList.appendChild(
        el('div', {
          className: 'admin-pool-card',
          style: 'border-color: rgba(var(--accent-rgb), 0.45); background: rgba(var(--accent-rgb), 0.08);',
        }, [
          el('div', { className: 'admin-pool-head' }, [
            el('strong', {
              textContent: km
                ? `សរុបទាំង ${displayPools.length} Pools (${(totalCapMb / 1024).toFixed(0)} GB)`
                : `Total Across ${displayPools.length} Pools (${(totalCapMb / 1024).toFixed(0)} GB)`,
            }),
            el('span', {
              textContent: km
                ? `ប្រើអស់ ${totalUsedMb.toFixed(1)} MB · នៅទំនេរ ${totalFreeMb.toFixed(1)} MB (${totalPct}%)`
                : `Used ${totalUsedMb.toFixed(1)} MB · Free ${totalFreeMb.toFixed(1)} MB (${totalPct}%)`,
            }),
          ]),
          el('div', { className: 'progress-bar' }, [
            el('div', { className: 'progress-fill', style: `width:${totalPct}%` }),
          ]),
        ])
      );
    }

    for (const p of displayPools) {
      const usedMb = p.bytes / (1024 * 1024);
      const freeMb = Math.max(0, p.capacityMb - usedMb);
      const pct = Math.min(100, Math.round((usedMb / p.capacityMb) * 100));
      const isReady = usedMb < p.softLimitMb;
      const statusBadge = isReady
        ? km
          ? `🟢 ទំនេរ ${freeMb.toFixed(0)} MB`
          : `🟢 ${freeMb.toFixed(0)} MB free`
        : km
        ? '🟠 ពេញកម្រិតសុវត្ថិភាព'
        : '🟠 Soft limit reached';

      els.poolsList.appendChild(
        el('div', { className: 'admin-pool-card' }, [
          el('div', { className: 'admin-pool-head' }, [
            el('strong', { textContent: p.label }),
            el('span', {
              textContent: `${p.count} ${t('tracksCount')} · ${usedMb.toFixed(1)} MB / ${p.capacityMb} MB (${pct}%) · ${statusBadge}`,
            }),
          ]),
          el('div', { className: 'progress-bar' }, [
            el('div', { className: 'progress-fill', style: `width:${pct}%` }),
          ]),
        ])
      );
    }
  }

  if (els.qrCard && state.health?.qrDataUrl && state.health?.lanUrls?.length) {
    els.qrCard.classList.remove('hidden');
    els.qrImg.src = state.health.qrDataUrl;
    els.lanUrls.innerHTML = '';
    for (const u of state.health.lanUrls) {
      els.lanUrls.appendChild(el('div', { textContent: `User: ${u}/` }));
      els.lanUrls.appendChild(el('div', { textContent: `Admin: ${u}/admin` }));
    }
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`${t('toastCopiedUrl')} ✓`);
  } catch {
    window.prompt('Copy URL:', text);
  }
}

function bindEvents() {
  els.themeToggle?.addEventListener('click', openThemePickerModal);
  els.langToggle?.addEventListener('click', () => {
    i18n.setLang(i18n.lang === 'km' ? 'en' : 'km');
    applyLanguage();
  });
  els.adminAuthBtn?.addEventListener('click', () => promptPasscodeModal());

  for (const btn of els.tabBtns) {
    btn.addEventListener('click', () => switchTab(btn.dataset.adminTab));
  }

  els.ytPasteBtn?.addEventListener('click', async () => {
    try {
      const txt = await navigator.clipboard.readText();
      if (txt) {
        els.ytUrlInput.value = txt.trim();
        handlePreviewUrl();
      }
    } catch {
      els.ytUrlInput.focus();
    }
  });
  els.ytPreviewBtn?.addEventListener('click', handlePreviewUrl);

  for (const chip of els.qualityChips) {
    chip.addEventListener('click', () => {
      state.selectedBitrate = Number(chip.dataset.bitrate) || 64;
      for (const c of els.qualityChips) c.classList.toggle('active', c === chip);
    });
  }

  els.ytConvertForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = els.ytUrlInput.value.trim();
    if (!url) return;
    const useCustom = state.previewedUrl && !els.ytPreviewCard.classList.contains('hidden');
    await startConversion({
      url,
      title: useCustom ? els.ytCustomTitle.value.trim() : undefined,
      artist: useCustom ? els.ytCustomArtist.value.trim() : undefined,
      duration: useCustom ? state.previewedMeta?.duration : undefined,
      thumbnail: useCustom ? state.previewedMeta?.thumbnail : undefined,
    });
  });

  els.ytSearchForm?.addEventListener('submit', handleYouTubeSearch);

  els.uploadInput?.addEventListener('change', () => {
    const count = els.uploadInput.files?.length || 0;
    if (count > 0) {
      els.uploadFileSummary.textContent = `${count} files selected`;
      els.uploadFileSummary.classList.remove('hidden');
    } else {
      els.uploadFileSummary.classList.add('hidden');
    }
  });
  els.uploadForm?.addEventListener('submit', handleUploadSubmit);

  els.trackSearch?.addEventListener('input', (e) => {
    state.trackSearch = e.target.value;
    state.trackVisibleLimit = PAGE_SIZE;
    renderTracks();
  });
  els.trackPlaylistFilter?.addEventListener('change', (e) => {
    state.trackPlaylistFilter = e.target.value;
    state.trackVisibleLimit = PAGE_SIZE;
    renderTracks();
  });
  els.refreshBtn?.addEventListener('click', refreshLibrary);
  els.loadMoreBtn?.addEventListener('click', () => {
    state.trackVisibleLimit += PAGE_SIZE;
    renderTracks();
  });

  els.createPlaylistForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = els.newPlaylistName.value.trim();
    if (!name) return;
    try {
      await apiJson('/api/playlists', { method: 'POST', body: JSON.stringify({ name }) });
      els.newPlaylistName.value = '';
      showToast(`${name} ✓`);
      await refreshLibrary();
    } catch (err) {
      showToast(err.message);
    }
  });

  els.copyUserUrlBtn?.addEventListener('click', () => copyText(`${window.location.origin}/`));
  els.copyAdminUrlBtn?.addEventListener('click', () => copyText(`${window.location.origin}/admin`));
  els.pushForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = els.pushTitleInput?.value.trim() || '';
    const body = els.pushBodyInput?.value.trim() || '';
    const playlistId = els.pushPlaylistSelect?.value || '';
    if (!title && !body) return;
    if (els.pushSubmitBtn) els.pushSubmitBtn.disabled = true;
    try {
      const res = await apiJson('/api/push/broadcast', {
        method: 'POST',
        body: JSON.stringify({ title, body, ...(playlistId ? { playlistId } : {}) }),
      });
      const km = i18n.lang === 'km';
      const msg = km
        ? `✓ បានផ្ញើជោគជ័យទៅ ${res.sent || 0}/${res.total || 0} ឧបករណ៍`
        : `✓ Delivered to ${res.sent || 0}/${res.total || 0} devices`;
      if (els.pushStatus) els.pushStatus.textContent = msg;
      showToast(msg);
      if (els.pushTitleInput) els.pushTitleInput.value = '';
      if (els.pushBodyInput) els.pushBodyInput.value = '';
      refreshHealth();
    } catch (err) {
      if (els.pushStatus) els.pushStatus.textContent = err.message;
      showToast(err.message);
    } finally {
      if (els.pushSubmitBtn) els.pushSubmitBtn.disabled = false;
    }
  });
  els.analyticsRefreshBtn?.addEventListener('click', async () => {
    await refreshAnalytics();
    showToast('✓');
  });

  bindIntroControls();
  bindYtCookiesControls();

  els.modalCloseBtn?.addEventListener('click', closeModal);
  els.modalBackdrop?.addEventListener('click', (e) => {
    if (e.target === els.modalBackdrop) closeModal();
  });
}

/* APP INTRO VOICE (RECORD / UPLOAD / SETTINGS) */
let introState = null;
let introMediaRecorder = null;
let introMediaStream = null;
let introRecordedChunks = [];
let introRecordedBlob = null;
let introRecordedUrl = null;
let introRecordTick = null;
let introRecordStartedAt = 0;

function encodeMonoWavFromAudioBuffer(audioBuffer, targetRate = 22050) {
  const srcRate = audioBuffer.sampleRate || 44100;
  const channels = audioBuffer.numberOfChannels || 1;
  const srcLen = audioBuffer.length;
  const mono = new Float32Array(srcLen);
  for (let ch = 0; ch < channels; ch += 1) {
    const data = audioBuffer.getChannelData(ch);
    for (let i = 0; i < srcLen; i += 1) {
      mono[i] += data[i] / channels;
    }
  }

  const outRate = Math.min(srcRate, targetRate);
  const ratio = srcRate / outRate;
  const outLen = Math.max(1, Math.floor(srcLen / ratio));
  const pcm = new Int16Array(outLen);
  for (let i = 0; i < outLen; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = mono[idx] || 0;
    const s1 = mono[Math.min(idx + 1, srcLen - 1)] || 0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }

  const dataBytes = pcm.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, outRate, true);
  view.setUint32(28, outRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  new Int16Array(buffer, 44).set(pcm);
  return new Blob([buffer], { type: 'audio/wav' });
}

async function convertBlobToUniversalWav(rawBlob) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  if (!AudioCtx) return rawBlob;
  const ctx = new AudioCtx();
  try {
    const arrayBuf = await rawBlob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
    return encodeMonoWavFromAudioBuffer(decoded, 22050);
  } catch {
    return rawBlob;
  } finally {
    ctx.close().catch(() => {});
  }
}

function renderIntroState() {
  const km = i18n.lang === 'km';
  const info = introState;
  if (!info || !info.hasAudio) {
    if (els.introBadge) els.introBadge.textContent = km ? 'មិនទាន់មានសំឡេង' : 'Not set';
    els.introCurrentBox?.classList.add('hidden');
    if (els.introPlayer) els.introPlayer.removeAttribute('src');
    return;
  }

  if (els.introBadge) {
    els.introBadge.textContent = info.enabled
      ? km
        ? '🔊 កំពុងបើក ✓'
        : '🔊 Enabled ✓'
      : km
        ? '🔇 បានបិទ'
        : '🔇 Paused';
  }
  els.introCurrentBox?.classList.remove('hidden');
  const kb = Math.max(1, Math.round((Number(info.sizeBytes) || 0) / 1024));
  if (els.introFilename) {
    els.introFilename.textContent = `${info.fileName || 'intro.wav'} (${kb} KB)`;
  }
  if (els.introToggleBtn) {
    els.introToggleBtn.textContent = info.enabled
      ? km
        ? '🟢 កំពុងបើក (ចុចដើម្បីបិទ)'
        : '🟢 ON (Tap to Pause)'
      : km
        ? '⚪ បានបិទ (ចុចដើម្បីបើក)'
        : '⚪ OFF (Tap to Enable)';
  }
  const volPct = Math.round((Number(info.volume) || 0.85) * 100);
  if (els.introVolume) els.introVolume.value = String(volPct);
  if (els.introVolumeLabel) els.introVolumeLabel.textContent = `${volPct}%`;
  if (els.introPlayer && info.audioUrl) {
    const src = info.directUrl
      ? `${info.directUrl}${info.directUrl.includes('?') ? '&' : '?'}v=${encodeURIComponent(info.updatedAt || '1')}`
      : info.audioUrl;
    if (els.introPlayer.src !== new URL(src, window.location.origin).href) {
      els.introPlayer.src = src;
    }
    els.introPlayer.volume = Math.max(0.1, Math.min(1, volPct / 100));
  }
}

async function refreshIntroConfig() {
  try {
    const data = await apiJson('/api/intro');
    introState = data?.intro || null;
    renderIntroState();
  } catch {
    // Ignore
  }
}

function clearRecordedIntroDraft() {
  introRecordedBlob = null;
  if (introRecordedUrl) {
    URL.revokeObjectURL(introRecordedUrl);
    introRecordedUrl = null;
  }
  if (els.introRecordedPlayer) els.introRecordedPlayer.removeAttribute('src');
  els.introRecordedWrap?.classList.add('hidden');
  if (els.introRecordTimer) els.introRecordTimer.textContent = '';
}

async function uploadIntroBlob(blob, fileName) {
  const km = i18n.lang === 'km';
  if (!blob || blob.size < 64) {
    showToast(km ? 'ឯកសារសំឡេងមិនត្រឹមត្រូវទេ' : 'Invalid audio file');
    return;
  }
  if (blob.size > 4 * 1024 * 1024) {
    showToast(km ? 'សំឡេងធំពេក (អតិបរមា 4 MB)' : 'Audio too large (max 4 MB)');
    return;
  }

  const fd = new FormData();
  fd.append('audio', blob, fileName);
  fd.append('enabled', 'true');
  const vol = (Number(els.introVolume?.value) || 85) / 100;
  fd.append('volume', String(vol));

  const headers = {};
  if (state.passcode) headers['x-app-passcode'] = state.passcode;

  if (els.introStatus) els.introStatus.textContent = km ? 'កំពុងរក្សាទុកសំឡេង...' : 'Uploading intro sound...';
  const res = await fetch('/api/intro', { method: 'POST', headers, body: fd });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (els.introStatus) els.introStatus.textContent = data.error || 'Upload failed';
    throw new Error(data.error || 'Upload failed');
  }
  introState = data.intro;
  renderIntroState();
  const okMsg = km
    ? '✓ បានរក្សាទុកសំឡេងស្វាគមន៍រួចរាល់! ពេលគេបើកអេបនឹងលឺសំឡេងនេះ'
    : '✓ Intro voice saved! Listeners will hear it on app open.';
  if (els.introStatus) els.introStatus.textContent = okMsg;
  showToast(okMsg);
}

function stopMicRecorder() {
  if (introRecordTick) {
    clearInterval(introRecordTick);
    introRecordTick = null;
  }
  try {
    if (introMediaRecorder && introMediaRecorder.state !== 'inactive') {
      introMediaRecorder.stop();
    }
  } catch {}
  try {
    introMediaStream?.getTracks().forEach((tr) => tr.stop());
  } catch {}
  introMediaStream = null;
  els.introRecordBtn?.classList.remove('hidden');
  els.introStopBtn?.classList.add('hidden');
}

function bindIntroControls() {
  els.introRecordBtn?.addEventListener('click', async () => {
    const km = i18n.lang === 'km';
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      showToast(
        km
          ? 'Browser នេះមិនគាំទ្រថតសំឡេងផ្ទាល់ទេ — សូមជ្រើសឯកសារសំឡេងខាងក្រោមជំនួសវិញ'
          : 'Mic recording unsupported here — please upload an audio file below'
      );
      return;
    }

    clearRecordedIntroDraft();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      introMediaStream = stream;
      introRecordedChunks = [];

      const mimeCandidates = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'];
      const chosenMime = mimeCandidates.find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
      const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
      introMediaRecorder = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) introRecordedChunks.push(ev.data);
      };

      recorder.onstop = async () => {
        const rawType = recorder.mimeType || chosenMime || 'audio/webm';
        const rawBlob = new Blob(introRecordedChunks, { type: rawType });
        if (els.introRecordTimer) {
          els.introRecordTimer.textContent = km ? 'កំពុងបំប្លែងសំឡេង...' : 'Preparing audio...';
        }
        const wavBlob = await convertBlobToUniversalWav(rawBlob);
        introRecordedBlob = wavBlob;
        introRecordedUrl = URL.createObjectURL(wavBlob);
        if (els.introRecordedPlayer) {
          els.introRecordedPlayer.src = introRecordedUrl;
        }
        els.introRecordedWrap?.classList.remove('hidden');
        const kb = Math.max(1, Math.round(wavBlob.size / 1024));
        if (els.introRecordTimer) {
          els.introRecordTimer.textContent = km
            ? `✓ ថតរួច (${kb} KB) — ចុចស្តាប់ ឬចុច «រក្សាទុក»`
            : `✓ Recorded (${kb} KB) — preview or save`;
        }
      };

      recorder.start();
      introRecordStartedAt = Date.now();
      els.introRecordBtn?.classList.add('hidden');
      els.introStopBtn?.classList.remove('hidden');
      if (els.introRecordTimer) {
        els.introRecordTimer.textContent = km ? '🔴 កំពុងថត... 0:00' : '🔴 Recording... 0:00';
      }
      introRecordTick = setInterval(() => {
        const sec = Math.floor((Date.now() - introRecordStartedAt) / 1000);
        const mm = Math.floor(sec / 60);
        const ss = String(sec % 60).padStart(2, '0');
        if (els.introRecordTimer) {
          els.introRecordTimer.textContent = km ? `🔴 កំពុងថត... ${mm}:${ss}` : `🔴 Recording... ${mm}:${ss}`;
        }
        if (sec >= 30) {
          stopMicRecorder();
        }
      }, 250);
    } catch (err) {
      stopMicRecorder();
      showToast(err?.message || (km ? 'មិនអាចបើកមីក្រូហ្វូនបានទេ' : 'Microphone access denied'));
    }
  });

  els.introStopBtn?.addEventListener('click', stopMicRecorder);
  els.introDiscardRecordedBtn?.addEventListener('click', clearRecordedIntroDraft);

  els.introSaveRecordedBtn?.addEventListener('click', async () => {
    if (!introRecordedBlob) return;
    if (els.introSaveRecordedBtn) els.introSaveRecordedBtn.disabled = true;
    try {
      const ext = introRecordedBlob.type.includes('wav')
        ? 'wav'
        : introRecordedBlob.type.includes('mp4')
          ? 'm4a'
          : 'webm';
      await uploadIntroBlob(introRecordedBlob, `my-intro-voice.${ext}`);
      clearRecordedIntroDraft();
    } catch (err) {
      showToast(err.message);
    } finally {
      if (els.introSaveRecordedBtn) els.introSaveRecordedBtn.disabled = false;
    }
  });

  els.introUploadForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const file = els.introFileInput?.files?.[0];
    if (!file) return;
    if (els.introUploadBtn) els.introUploadBtn.disabled = true;
    try {
      await uploadIntroBlob(file, file.name);
      if (els.introFileInput) els.introFileInput.value = '';
    } catch (err) {
      showToast(err.message);
    } finally {
      if (els.introUploadBtn) els.introUploadBtn.disabled = false;
    }
  });

  els.introToggleBtn?.addEventListener('click', async () => {
    if (!introState?.hasAudio) return;
    try {
      const data = await apiJson('/api/intro', {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !introState.enabled }),
      });
      introState = data.intro;
      renderIntroState();
      showToast('✓');
    } catch (err) {
      showToast(err.message);
    }
  });

  els.introVolume?.addEventListener('input', () => {
    const pct = Number(els.introVolume.value) || 85;
    if (els.introVolumeLabel) els.introVolumeLabel.textContent = `${pct}%`;
    if (els.introPlayer) els.introPlayer.volume = Math.max(0.1, Math.min(1, pct / 100));
  });

  els.introVolume?.addEventListener('change', async () => {
    if (!introState?.hasAudio) return;
    const vol = (Number(els.introVolume.value) || 85) / 100;
    try {
      const data = await apiJson('/api/intro', {
        method: 'PATCH',
        body: JSON.stringify({ volume: vol }),
      });
      introState = data.intro;
      renderIntroState();
      showToast('✓');
    } catch (err) {
      showToast(err.message);
    }
  });

  els.introDeleteBtn?.addEventListener('click', async () => {
    const km = i18n.lang === 'km';
    const msg = km ? 'តើអ្នកចង់លុបសំឡេងស្វាគមន៍នេះមែនទេ?' : 'Delete the app intro voice?';
    if (!window.confirm(msg)) return;
    try {
      const data = await apiJson('/api/intro', { method: 'DELETE' });
      introState = data.intro;
      renderIntroState();
      if (els.introStatus) els.introStatus.textContent = '';
      showToast(km ? 'បានលុបសំឡេងស្វាគមន៍ ✓' : 'Intro voice removed ✓');
    } catch (err) {
      showToast(err.message);
    }
  });
}

async function refreshYtCookiesStatus() {
  try {
    const data = await apiJson('/api/youtube/cookies/status');
    const km = i18n.lang === 'km';
    const ok = Boolean(data?.configured);
    if (els.ytCookiesBadge) {
      els.ytCookiesBadge.textContent = ok
        ? km
          ? '🟢 បានភ្ជាប់រួច ✓'
          : '🟢 Connected ✓'
        : km
          ? 'មិនទាន់ភ្ជាប់'
          : 'Not set';
    }
    els.ytCookiesDeleteBtn?.classList.toggle('hidden', !ok || data?.source === 'env');
  } catch {}
}

function bindYtCookiesControls() {
  els.ytCookiesSaveBtn?.addEventListener('click', async () => {
    const km = i18n.lang === 'km';
    const file = els.ytCookiesFile?.files?.[0];
    if (!file) {
      showToast(km ? 'សូមជ្រើសឯកសារ cookies.txt ជាមុនសិន' : 'Please select cookies.txt first');
      return;
    }
    if (els.ytCookiesSaveBtn) els.ytCookiesSaveBtn.disabled = true;
    try {
      const text = await file.text();
      await apiJson('/api/youtube/cookies', {
        method: 'POST',
        body: JSON.stringify({ cookies: text }),
      });
      if (els.ytCookiesFile) els.ytCookiesFile.value = '';
      const msg = km
        ? '✓ បានភ្ជាប់ YouTube cookies រួចរាល់! អាច Convert ២៤/៧ ទោះបិទកុំព្យូទ័រ'
        : '✓ YouTube cookies saved! Cloud Convert is ready 24/7.';
      if (els.ytCookiesStatus) els.ytCookiesStatus.textContent = msg;
      showToast(msg);
      await refreshYtCookiesStatus();
    } catch (err) {
      if (els.ytCookiesStatus) els.ytCookiesStatus.textContent = err.message;
      showToast(err.message);
    } finally {
      if (els.ytCookiesSaveBtn) els.ytCookiesSaveBtn.disabled = false;
    }
  });

  els.ytCookiesDeleteBtn?.addEventListener('click', async () => {
    const km = i18n.lang === 'km';
    if (!window.confirm(km ? 'លុប YouTube cookies ចេញមែនទេ?' : 'Delete saved YouTube cookies?')) return;
    try {
      await apiJson('/api/youtube/cookies', { method: 'DELETE' });
      if (els.ytCookiesStatus) els.ytCookiesStatus.textContent = '';
      showToast('✓');
      await refreshYtCookiesStatus();
    } catch (err) {
      showToast(err.message);
    }
  });
}

async function init() {
  applyTheme(state.theme, { persist: false });
  bindEvents();
  applyLanguage();
  await Promise.all([
    refreshAuthStatus(),
    refreshLibrary(),
    refreshHealth(),
    refreshAnalytics(),
    refreshIntroConfig(),
    refreshYtCookiesStatus(),
  ]);
  setInterval(() => {
    if (state.activeTab === 'analytics' && document.visibilityState === 'visible') {
      refreshAnalytics();
    }
  }, 30000);
}

init();
