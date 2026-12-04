import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { IS_VERCEL, resolveBinary } from './config.js';
import { normalizeYouTubeUrl } from './youtubeService.js';

const execFileAsync = promisify(execFile);

const ARTIST_ALIASES = [
  { match: ['ឱក សុគន្ធកញ្ញា', 'aok sokunkanha'], variants: ['ឱក សុគន្ធកញ្ញា', 'Aok Sokunkanha'] },
  { match: ['ពេជ្រ សូលីកា', 'pich solika'], variants: ['Pich Solikah', 'ពេជ្រ សូលីកា', 'Pich Solika'] },
  { match: ['ពេជ្រ សោភា', 'pich sophea'], variants: ['Pich Sophea', 'ពេជ្រ សោភា'] },
];

export function cleanTrackTitleForSearch(title) {
  return String(title || '')
    .split('|')[0]
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\b(official|mv|audio|lyric|lyrics|video|rhm|hd)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getArtistVariants(artist) {
  const raw = String(artist || '').trim();
  const lower = raw.toLowerCase();
  for (const entry of ARTIST_ALIASES) {
    if (entry.match.some((m) => lower.includes(m.toLowerCase()))) {
      return entry.variants;
    }
  }
  return raw ? [raw] : [];
}

function scoreLrcMatch(candidate, cleanTitle, artistVariants, trackDuration) {
  const candTitle = cleanTrackTitleForSearch(candidate.trackName || candidate.name || '').toLowerCase();
  const targetTitle = cleanTitle.toLowerCase();
  if (!candTitle || !targetTitle) return -1;

  let score = 0;
  if (candTitle === targetTitle) {
    score += 100;
  } else if (candTitle.includes(targetTitle) || targetTitle.includes(candTitle)) {
    score += 70;
  } else {
    return -1;
  }

  const candArtist = String(candidate.artistName || '').toLowerCase();
  if (artistVariants.some((v) => candArtist.includes(v.toLowerCase()))) {
    score += 35;
  } else if (artistVariants.length > 0) {
    // Reject unrelated artists when artist is known
    return -1;
  }

  if (trackDuration > 0 && candidate.duration > 0) {
    const diff = Math.abs(candidate.duration - trackDuration);
    if (diff > 45) return -1;
    score += Math.max(0, 20 - diff);
  }

  if (candidate.syncedLyrics) score += 25;
  return score;
}

export async function searchLrclib(track) {
  const cleanTitle = cleanTrackTitleForSearch(track.title);
  if (!cleanTitle) return null;

  const artistVariants = getArtistVariants(track.artist);
  const queries = new Set([cleanTitle]);
  for (const artist of artistVariants) {
    queries.add(`${cleanTitle} ${artist}`);
    queries.add(artist);
  }

  let best = null;
  let bestScore = -1;

  for (const q of queries) {
    try {
      const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
        headers: { 'User-Agent': 'SoraSound/1.0' },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) continue;
      const list = await res.json();
      if (!Array.isArray(list)) continue;

      for (const item of list) {
        if (!item?.syncedLyrics && !item?.plainLyrics) continue;
        const score = scoreLrcMatch(item, cleanTitle, artistVariants, track.duration || 0);
        if (score > bestScore) {
          bestScore = score;
          best = item;
        }
      }
      if (bestScore >= 140) break;
    } catch {
      // Ignore transient network timeouts
    }
  }

  if (!best) return null;
  return (best.syncedLyrics || best.plainLyrics || '').trim() || null;
}

function formatLrcTimestamp(ms) {
  const totalSec = Math.max(0, ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `[${String(mins).padStart(2, '0')}:${secs.toFixed(2).padStart(5, '0')}]`;
}

async function extractSubtitlesFromInfo(info) {
  const subs = info?.subtitles || {};
  const langPriority = ['km', 'km-KH', 'en', ...Object.keys(subs)];

  for (const lang of langPriority) {
    if (!lang || lang === 'live_chat' || !Array.isArray(subs[lang])) continue;
    const json3Track = subs[lang].find((s) => s.ext === 'json3');
    if (!json3Track?.url) continue;
    const capRes = await fetch(json3Track.url, { signal: AbortSignal.timeout(8000) });
    if (!capRes.ok) continue;
    const capJson = await capRes.json();
    const lines = [];
    for (const ev of capJson.events || []) {
      if (!Array.isArray(ev.segs)) continue;
      const text = ev.segs.map((s) => s.utf8 || '').join('').replace(/\s+/g, ' ').trim();
      if (!text || /^\[.*\]$/.test(text)) continue;
      lines.push(`${formatLrcTimestamp(ev.tStartMs || 0)} ${text}`);
    }
    if (lines.length >= 4) {
      return lines.join('\n');
    }
  }
  return null;
}

export function extractLyricsFromDescription(description) {
  const rawLines = String(description || '').split(/\r?\n/);
  const skipPattern =
    /(https?:\/\/|youtu\.be|facebook|instagram|tiktok|youtube|subscribe|copyright|all rights|thank you for watching|please let|official mv|official audio|official url|follow|executive|creative consultant|creative director|composer|melody|production|producer|director|assist|focus puller|gaffer|crews|rhm|hang meas|design|channel\s*:|original by|music reproduced|cover by|photographic|lyric video|dp\s*:|ac\s*:|ad\s*:|សូមកុំ|គ្មានបំណងបំពាន|អរគុណសម្រាប់ការទស្សនា|ទស្សនា\s*full|ស្ដាប់បទពេញ|^បទ\s*[:៖]|^ច្រៀង\s*[:៖]|^ប្រភព\s*[:៖]|^រចនា\s*[:៖]|^និពន្ធ|^សម្រួលតន្ត្រី|^ច្រៀងដោយ|^ទំនុកច្រៀង\s*[:៖]|^អត្ថបទចម្រៀង\s*[:៖]?$|^សរសេរ|^#|^•|^-{3,}|^={3,}|^\*{4,}|^\.{4,}|[▬▓▒░]{3,})/i;

  const creditColonLines = rawLines.filter((l) => /^[A-Za-z\s.&/]{2,28}:\s*\S+/.test(l.trim())).length;
  if (creditColonLines >= 5) return null;

  const kept = [];
  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (kept.length > 0 && kept[kept.length - 1] !== '') {
        kept.push('');
      }
      continue;
    }
    if (skipPattern.test(trimmed)) continue;
    if (trimmed.length > 140) continue;
    kept.push(trimmed);
  }

  while (kept[0] === '') kept.shift();
  while (kept[kept.length - 1] === '') kept.pop();

  const nonEmpty = kept.filter(Boolean);
  const khmerLines = nonEmpty.filter((l) => /[\u1780-\u17FF]/.test(l));
  if (nonEmpty.length < 12 || khmerLines.length < 8) return null;

  return kept.join('\n');
}

export async function fetchYouTubeUploadedSubtitles(track) {
  if (IS_VERCEL) return null;
  const rawUrl = track.sourceUrl || (track.videoId ? `https://www.youtube.com/watch?v=${track.videoId}` : null);
  const normalized = normalizeYouTubeUrl(rawUrl);
  if (!normalized) return null;

  const ytdlp = resolveBinary('yt-dlp');
  try {
    const { stdout } = await execFileAsync(
      ytdlp,
      [
        '--no-warnings',
        '--no-playlist',
        '--skip-download',
        '--dump-single-json',
        '--js-runtimes',
        `node:${process.execPath}`,
        normalized.url,
      ],
      { timeout: 20000, maxBuffer: 10 * 1024 * 1024 }
    );
    const info = JSON.parse(stdout);
    const fromSubs = await extractSubtitlesFromInfo(info);
    if (fromSubs) return { lyrics: fromSubs, source: 'youtube_subtitles' };

    const fromDesc = extractLyricsFromDescription(info.description);
    if (fromDesc) return { lyrics: fromDesc, source: 'youtube_description' };
    return null;
  } catch {
    return null;
  }
}

export async function searchYouTubeLyricVideos(track) {
  if (IS_VERCEL) return null;
  const cleanTitle = cleanTrackTitleForSearch(track.title);
  if (!cleanTitle) return null;

  const ytdlp = resolveBinary('yt-dlp');
  const artist = getArtistVariants(track.artist)[0] || '';
  try {
    const { stdout } = await execFileAsync(
      ytdlp,
      [
        '--no-warnings',
        '--skip-download',
        '--dump-single-json',
        '--js-runtimes',
        `node:${process.execPath}`,
        `ytsearch4:${cleanTitle} ${artist} lyrics`,
      ],
      { timeout: 25000, maxBuffer: 20 * 1024 * 1024 }
    );
    const parsed = JSON.parse(stdout);
    const entries = (parsed.entries || []).filter((e) => {
      if (!e || !e.title) return false;
      const cand = cleanTrackTitleForSearch(e.title).toLowerCase();
      if (!cand.includes(cleanTitle.toLowerCase())) return false;
      if (track.duration > 0 && e.duration > 0 && Math.abs(e.duration - track.duration) > 45) {
        return false;
      }
      return true;
    });

    for (const entry of entries) {
      const fromSubs = await extractSubtitlesFromInfo(entry);
      if (fromSubs) return { lyrics: fromSubs, source: 'youtube_lyric_subtitles' };
    }
    for (const entry of entries) {
      const fromDesc = extractLyricsFromDescription(entry.description);
      if (fromDesc) return { lyrics: fromDesc, source: 'youtube_lyric_description' };
    }
    return null;
  } catch {
    return null;
  }
}

export async function findLyricsForTrack(track) {
  const fromLrclib = await searchLrclib(track);
  if (fromLrclib) {
    return { lyrics: fromLrclib, source: 'lrclib' };
  }

  const fromOwnVideo = await fetchYouTubeUploadedSubtitles(track);
  if (fromOwnVideo) {
    return fromOwnVideo;
  }

  const fromLyricSearch = await searchYouTubeLyricVideos(track);
  if (fromLyricSearch) {
    return fromLyricSearch;
  }

  return { lyrics: null, source: null };
}
