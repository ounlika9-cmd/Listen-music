import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '..');

const envPath = path.join(ROOT_DIR, '.env');
if (process.env.SORASOUND_DISABLE_ENV !== '1' && fs.existsSync(envPath)) {
  try {
    process.loadEnvFile?.(envPath);
  } catch {
    // Ignore malformed or missing .env
  }
}

export const IS_VERCEL = process.env.VERCEL === '1';

export function isVercelRuntime() {
  return process.env.VERCEL === '1';
}
export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
export const STORAGE_DIR = IS_VERCEL
  ? path.join(os.tmpdir(), 'sorasound-storage')
  : path.join(ROOT_DIR, 'storage');
export const AUDIO_DIR = path.join(STORAGE_DIR, 'audio');
export const COVERS_DIR = path.join(STORAGE_DIR, 'covers');
export const TEMP_DIR = path.join(STORAGE_DIR, 'tmp');
export const LIBRARY_PATH = path.join(STORAGE_DIR, 'library.json');

export const PORT = Number(process.env.PORT) || 3000;

export function getSupabaseConfig() {
  return {
    url: (process.env.SUPABASE_URL || '').trim().replace(/\/+$/, ''),
    publishableKey: (process.env.SUPABASE_PUBLISHABLE_KEY || '').trim(),
    secretKey: (process.env.SUPABASE_SECRET_KEY || '').trim(),
    bucket: (process.env.SUPABASE_BUCKET || 'music').trim() || 'music',
  };
}

export function getSupabaseStoragePools() {
  const primary = getSupabaseConfig();
  const pools = [];
  if (primary.url) {
    pools.push({
      index: 1,
      isPrimary: true,
      url: primary.url,
      secretKey: primary.secretKey,
      bucket: primary.bucket,
    });
  }

  for (let i = 2; i <= 10; i += 1) {
    const url = (process.env[`SUPABASE_STORAGE_${i}_URL`] || '').trim().replace(/\/+$/, '');
    const secretKey = (process.env[`SUPABASE_STORAGE_${i}_SECRET_KEY`] || '').trim();
    const bucket = (process.env[`SUPABASE_STORAGE_${i}_BUCKET`] || primary.bucket || 'music').trim() || 'music';
    if (url) {
      pools.push({
        index: i,
        isPrimary: false,
        url,
        secretKey,
        bucket,
      });
    }
  }
  return pools;
}

export function getSupabasePoolSoftLimitBytes() {
  const mb = Number(process.env.SUPABASE_POOL_SOFT_LIMIT_MB);
  const effectiveMb = Number.isFinite(mb) && mb > 0 ? mb : 850;
  return Math.round(effectiveMb * 1024 * 1024);
}

export function getExternalStorageConfig() {
  const bucket = (process.env.OBJECT_STORAGE_BUCKET || '').trim();
  let endpoint = (process.env.OBJECT_STORAGE_ENDPOINT || '').trim().replace(/\/+$/, '');
  if (bucket && endpoint.endsWith(`/${bucket}`)) {
    endpoint = endpoint.slice(0, -(bucket.length + 1));
  }

  let region = (process.env.OBJECT_STORAGE_REGION || '').trim();
  if (!region || region.toLowerCase() === 'auto') {
    const b2Match = endpoint.match(/^https?:\/\/s3\.([a-z0-9-]+)\.backblazeb2\.com/i);
    if (b2Match) {
      region = b2Match[1].toLowerCase();
    } else {
      region = 'auto';
    }
  }

  const accessKeyId = (process.env.OBJECT_STORAGE_ACCESS_KEY_ID || '').trim();
  const secretAccessKey = (process.env.OBJECT_STORAGE_SECRET_ACCESS_KEY || '').trim();
  const publicUrl = (process.env.OBJECT_STORAGE_PUBLIC_URL || '').trim().replace(/\/+$/, '');
  const capacityGbRaw = Number(process.env.OBJECT_STORAGE_CAPACITY_GB);
  const capacityGb = Number.isFinite(capacityGbRaw) && capacityGbRaw > 0 ? capacityGbRaw : 10;

  let providerLabel = 'S3 Object Storage';
  const hostHint = `${endpoint} ${publicUrl}`.toLowerCase();
  if (hostHint.includes('r2.cloudflarestorage.com') || hostHint.includes('.r2.dev')) {
    providerLabel = 'Cloudflare R2';
  } else if (hostHint.includes('backblazeb2.com')) {
    providerLabel = 'Backblaze B2';
  }

  return {
    configured: Boolean(endpoint && bucket && accessKeyId && secretAccessKey && publicUrl),
    endpoint,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    publicUrl,
    capacityGb,
    providerLabel,
  };
}

export function getAppPasscode() {
  return (process.env.APP_PASSCODE || '').trim();
}

export function getGeminiConfig() {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
  const apiBaseUrl = (
    process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com'
  )
    .trim()
    .replace(/\/+$/, '');
  return {
    configured: Boolean(apiKey),
    apiKey,
    model,
    apiBaseUrl,
  };
}

export function getConverterApiUrl() {
  const raw = (process.env.CONVERTER_API_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin + parsed.pathname.replace(/\/+$/, '');
    }
  } catch {
    return '';
  }
  return '';
}

export function ensureStorageDirs() {
  for (const dir of [STORAGE_DIR, AUDIO_DIR, COVERS_DIR, TEMP_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Resolves an executable on Windows/Unix, including WinGet link & package directories
 * so newly installed tools work even if the current shell has an older PATH.
 */
export function resolveBinary(binaryName) {
  const isWin = process.platform === 'win32';
  const exeName = isWin && !binaryName.endsWith('.exe') ? `${binaryName}.exe` : binaryName;

  const pathEntries = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidateDirs = [...pathEntries];

  if (isWin && process.env.LOCALAPPDATA) {
    const wingetLinks = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
    candidateDirs.push(wingetLinks);

    const wingetPackages = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetPackages)) {
      try {
        for (const pkg of fs.readdirSync(wingetPackages)) {
          const pkgPath = path.join(wingetPackages, pkg);
          candidateDirs.push(pkgPath);
          // Check one and two levels deeper for bin directories (e.g. Gyan.FFmpeg)
          for (const entry of safeReadDirs(pkgPath)) {
            candidateDirs.push(entry);
            candidateDirs.push(path.join(entry, 'bin'));
            for (const nested of safeReadDirs(entry)) {
              candidateDirs.push(nested);
              candidateDirs.push(path.join(nested, 'bin'));
            }
          }
        }
      } catch {
        // Ignore permission/read issues during directory scan
      }
    }
  }

  for (const dir of candidateDirs) {
    const fullPath = path.join(dir, exeName);
    if (fs.existsSync(fullPath)) {
      return fullPath;
    }
  }

  return binaryName;
}

function safeReadDirs(parentDir) {
  try {
    return fs
      .readdirSync(parentDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(parentDir, d.name));
  } catch {
    return [];
  }
}

export function getLanUrls(port = PORT) {
  const interfaces = os.networkInterfaces();
  const urls = [];

  for (const ifaceList of Object.values(interfaces)) {
    if (!ifaceList) continue;
    for (const iface of ifaceList) {
      if (iface.family === 'IPv4' && !iface.internal) {
        urls.push(`http://${iface.address}:${port}`);
      }
    }
  }

  return urls;
}
