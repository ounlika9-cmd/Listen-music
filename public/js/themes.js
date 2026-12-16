export const THEME_STORAGE_KEY = 'sorasound_theme';
export const DEFAULT_THEME_ID = 'christmas';

export const APP_THEMES = [
  {
    id: 'christmas',
    mode: 'light',
    hasSnow: true,
    hasChristmasDecor: true,
    themeColor: '#C81E3A',
    bg: '#fff8f8',
    surface: '#ffffff',
    accent: '#dc2626',
    accent2: '#ef4444',
    secondary: '#16a34a',
    nameKey: 'themeChristmasName',
    descKey: 'themeChristmasDesc',
  },
  {
    id: 'amber',
    mode: 'dark',
    themeColor: '#090B10',
    bg: '#090b10',
    surface: '#171d2b',
    accent: '#f59e0b',
    accent2: '#fb923c',
    secondary: '#10b981',
    nameKey: 'themeAmberName',
    descKey: 'themeAmberDesc',
  },
  {
    id: 'ocean',
    mode: 'dark',
    themeColor: '#060D18',
    bg: '#060d18',
    surface: '#111d30',
    accent: '#38bdf8',
    accent2: '#06b6d4',
    secondary: '#6366f1',
    nameKey: 'themeOceanName',
    descKey: 'themeOceanDesc',
  },
  {
    id: 'rose',
    mode: 'dark',
    themeColor: '#120812',
    bg: '#120812',
    surface: '#241226',
    accent: '#f43f5e',
    accent2: '#ec4899',
    secondary: '#a855f7',
    nameKey: 'themeRoseName',
    descKey: 'themeRoseDesc',
  },
  {
    id: 'emerald',
    mode: 'dark',
    themeColor: '#06110D',
    bg: '#06110d',
    surface: '#10241d',
    accent: '#10b981',
    accent2: '#34d399',
    secondary: '#14b8a6',
    nameKey: 'themeEmeraldName',
    descKey: 'themeEmeraldDesc',
  },
  {
    id: 'daylight',
    mode: 'light',
    themeColor: '#F4F6FB',
    bg: '#f4f6fb',
    surface: '#ffffff',
    accent: '#4f46e5',
    accent2: '#7c3aed',
    secondary: '#0ea5e9',
    nameKey: 'themeDaylightName',
    descKey: 'themeDaylightDesc',
  },
];

export function normalizeThemeId(id) {
  if (typeof id !== 'string') return DEFAULT_THEME_ID;
  const clean = id.trim().toLowerCase();
  return APP_THEMES.some((theme) => theme.id === clean) ? clean : DEFAULT_THEME_ID;
}

export function getThemeById(id) {
  const validId = normalizeThemeId(id);
  return APP_THEMES.find((theme) => theme.id === validId) || APP_THEMES[0];
}
