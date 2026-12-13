import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { AUDIO_DIR, IS_VERCEL, getGeminiConfig, resolveBinary } from './config.js';
import { getPublicStorageUrl } from './supabaseClient.js';
import { normalizeYouTubeUrl } from './youtubeService.js';

const execFileAsync = promisify(execFile);

const MIME_BY_EXT = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.opus': 'audio/opus',
};

const MAX_AI_AUDIO_BYTES = 18 * 1024 * 1024;

const ARTIST_ALIASES = [
  { match: ['ឱក សុគន្ធកញ្ញា', 'aok sokunkanha'], variants: ['ឱក សុគន្ធកញ្ញា', 'Aok Sokunkanha'] },
  { match: ['ពេជ្រ សូលីកា', 'pich solika'], variants: ['Pich Solikah', 'ពេជ្រ សូលីកា', 'Pich Solika'] },
  { match: ['ពេជ្រ សោភា', 'pich sophea'], variants: ['Pich Sophea', 'ពេជ្រ សោភា'] },
  { match: ['វណ្ណដា', 'vannda'], variants: ['VannDa', 'វណ្ណដា'] },
  { match: ['វ៉ាន់ នីឡា', 'វ៉ាន់នីឡា', 'vanilla'], variants: ['វ៉ាន់ នីឡា', 'Vanilla'] },
  { match: ['មាស សុខសោភា', 'meas soksophea'], variants: ['Meas Soksophea', 'មាស សុខសោភា'] },
  { match: ['អ៊ីវ៉ា', 'eva'], variants: ['អ៊ីវ៉ា', 'Eva'] },
  { match: ['ស៊ូ ស៊ីរីកា', 'sou siryka'], variants: ['Sou Siryka', 'ស៊ូ ស៊ីរីកា'] },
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

const YT_HTTP_HEADERS = {
  'Accept-Language': 'km,en;q=0.9',
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

function cleanKhmerLyricText(text) {
  return String(text || '')
    .replace(/\u200B/g, '')
    .replace(/ณ์/g, 'ណ៍')
    .replace(/[\u0E00-\u0E7F]+/g, (m) => (/[\u1780-\u17FF]/.test(text) ? '' : m))
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isAiLyricsConfigured() {
  return getGeminiConfig().configured;
}

export function sanitizeAiLrcOutput(rawText, durationSec = 0) {
  const cleaned = String(rawText || '')
    .replace(/^```(?:lrc|text|lyrics)?\s*/i, '')
    .replace(/```\s*$/i, '')
    .trim();

  if (!cleaned) return null;

  const lines = cleaned.split(/\r?\n/);
  const lrcLines = [];
  const plainLines = [];
  const maxAllowedSec = durationSec > 0 ? durationSec + 15 : Infinity;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;

    // Skip obvious AI preamble / markdown headings
    if (/^(here\s+(are|is)|note:|lyrics\s*:|#+\s)/i.test(trimmed)) continue;

    const match = trimmed.match(/^\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*(.*)$/);
    if (match) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const fracRaw = match[3] || '00';
      const fracSec = Number(`0.${fracRaw}`);
      const totalSec = mins * 60 + secs + fracSec;
      const text = cleanKhmerLyricText(match[4]);

      if (!text || /^(\[?instrumental\]?|\[?music\]?|\[?intro\]?|\[?outro\]?|\.\.\.|♪+)$/i.test(text)) {
        continue;
      }
      if (totalSec > maxAllowedSec) continue;

      const normFrac = String(Math.min(99, Math.round(fracSec * 100))).padStart(2, '0');
      const normTs = `[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${normFrac}]`;
      lrcLines.push({ time: totalSec, line: `${normTs} ${text}` });
    } else if (trimmed.length <= 160) {
      const cleanPlain = cleanKhmerLyricText(trimmed);
      if (cleanPlain) plainLines.push(cleanPlain);
    }
  }

  if (lrcLines.length >= 3) {
    lrcLines.sort((a, b) => a.time - b.time);
    return lrcLines.map((x) => x.line).join('\n');
  }

  if (plainLines.length >= 4) {
    return plainLines.join('\n');
  }

  return null;
}

async function fetchYouTubeWatchLyricsHttp(videoId) {
  if (!videoId) return null;
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: YT_HTTP_HEADERS,
      signal: AbortSignal.timeout(7000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const match = html.match(/ytInitialPlayerResponse\s*=\s*(\{.+?\});\s*(?:var\s+meta|<\/script>)/s);
    if (!match) return null;

    const playerResp = JSON.parse(match[1]);
    const captionTracks = playerResp?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const humanCap = captionTracks.find(
      (c) => c?.kind !== 'asr' && /^(km|en)/i.test(c?.languageCode || '') && c?.baseUrl
    );
    if (humanCap?.baseUrl) {
      const capRes = await fetch(`${humanCap.baseUrl}&fmt=json3`, {
        headers: YT_HTTP_HEADERS,
        signal: AbortSignal.timeout(6000),
      });
      if (capRes.ok) {
        const capText = await capRes.text();
        if (capText.trim().startsWith('{')) {
          const capJson = JSON.parse(capText);
          const capLines = [];
          for (const ev of capJson.events || []) {
            if (!Array.isArray(ev.segs)) continue;
            const text = cleanKhmerLyricText(ev.segs.map((s) => s.utf8 || '').join(''));
            if (!text || /^\[.*\]$/.test(text)) continue;
            capLines.push(`${formatLrcTimestamp(ev.tStartMs || 0)} ${text}`);
          }
          if (capLines.length >= 6) {
            return { lyrics: capLines.join('\n'), synced: true, source: 'youtube_http_captions' };
          }
        }
      }
    }

    const desc = playerResp?.videoDetails?.shortDescription || '';
    const fromDesc = extractLyricsFromDescription(desc);
    if (fromDesc) {
      return { lyrics: fromDesc, synced: false, source: 'youtube_http_description' };
    }
    return null;
  } catch {
    return null;
  }
}

async function fetchYouTubeReferenceLyricsHttp(track) {
  if (process.env.SORASOUND_DISABLE_ENV === '1') return null;

  if (track.videoId) {
    const direct = await fetchYouTubeWatchLyricsHttp(track.videoId);
    if (direct) return direct;
  }

  const cleanTitle = cleanTrackTitleForSearch(track.title);
  if (!cleanTitle) return null;
  const artist = getArtistVariants(track.artist)[0] || '';

  try {
    const q = `${cleanTitle} ${artist} lyrics`.trim();
    const searchRes = await fetch(
      `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
      {
        headers: YT_HTTP_HEADERS,
        signal: AbortSignal.timeout(7000),
      }
    );
    if (!searchRes.ok) return null;
    const html = await searchRes.text();
    const videoIds = [
      ...new Set([...html.matchAll(/"videoId":"([a-zA-Z0-9_-]{11})"/g)].map((m) => m[1])),
    ]
      .filter((id) => id !== track.videoId)
      .slice(0, 3);

    const results = await Promise.all(videoIds.map((id) => fetchYouTubeWatchLyricsHttp(id)));
    const syncedHit = results.find((r) => r?.synced);
    if (syncedHit) return syncedHit;
    const descHit = results.find((r) => r?.lyrics);
    if (descHit) return descHit;
  } catch {
    // Best-effort lookup
  }
  return null;
}

async function loadTrackAudioForAi(track) {
  if (track.audioPath) {
    const publicUrl = getPublicStorageUrl(track.audioPath);
    if (publicUrl) {
      const res = await fetch(publicUrl, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) {
        throw new Error(`Could not download track audio for AI (HTTP ${res.status})`);
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      const ext = path.extname(track.audioPath.split('?')[0]).toLowerCase();
      const headerMime = (res.headers.get('content-type') || '').split(';')[0].trim();
      const mimeType =
        (headerMime && headerMime.startsWith('audio/') ? headerMime : '') ||
        MIME_BY_EXT[ext] ||
        'audio/mp4';
      return { buffer, mimeType };
    }
  }

  if (track.fileName) {
    const filePath = path.join(AUDIO_DIR, path.basename(track.fileName));
    const buffer = await fs.readFile(filePath);
    const ext = path.extname(filePath).toLowerCase();
    return { buffer, mimeType: MIME_BY_EXT[ext] || 'audio/mpeg' };
  }

  throw new Error('Track audio file is unavailable for AI transcription.');
}

async function transcribeWithDedicatedModel(cfg, base64Audio, mimeType) {
  if (!cfg.apiBaseUrl.includes('googleapis.com')) {
    return '';
  }
  try {
    const endpoint = `${cfg.apiBaseUrl}/v1beta/models/gemini-3.5-transcribe:generateContent`;
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                inline_data: {
                  mime_type: mimeType,
                  data: base64Audio,
                },
              },
              {
                text: 'Transcribe every vocal word sung or rapped in this song accurately in its original language (proper Khmer Unicode script for Khmer vocals, English for English vocals).',
              },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout(22000),
    });
    if (!res.ok) return '';
    const payload = await res.json();
    return (payload?.candidates?.[0]?.content?.parts || [])
      .map((p) => p?.text || '')
      .join(' ')
      .trim();
  } catch {
    return '';
  }
}

function buildAiLyricsPrompt(track, { referenceLyrics = '', referenceKind = 'none' } = {}) {
  const durationLabel =
    track.duration > 0
      ? `${Math.floor(track.duration / 60)}:${String(Math.round(track.duration % 60)).padStart(2, '0')}`
      : 'unknown';

  const baseInstructions = [
    'អ្នកគឺជាអ្នកជំនាញភាសាខ្មែរ និងអ្នកកែសម្រួលទំនុកច្រៀងកម្ពុជា (Expert Native Khmer & Multilingual Lyrics Transcriber and Aligner)។',
    'សូមស្តាប់ឯកសារសំឡេងភ្ជាប់មកជាមួយយ៉ាងយកចិត្តទុកដាក់ និងបង្កើតទំនុកច្រៀង Sync តាមភ្លេងជាទម្រង់ LRC ([MM:SS.xx])។',
    '',
    `Song Title: ${track.title || 'Unknown'}`,
    `Artist: ${track.artist || 'Unknown'}`,
    `Track Duration: ${durationLabel}`,
    '',
    'ច្បាប់ដាច់ខាត (Strict Rules):',
    '1. បង្ហាញតែជួរ LRC សុទ្ធតាមទម្រង់ [MM:SS.xx] ទំនុកច្រៀង ប៉ុណ្ណោះ (ហាមសរសេរ markdown ``` ការពន្យល់ ចំណងជើង ឬ Credit)។',
    '2. សម្រាប់ភាសាខ្មែរ៖ សរសេរអក្ខរាវិរុទ្ធខ្មែរឱ្យត្រឹមត្រូវ ១០០% តាមវចនានុក្រមសម្តេចជួនណាត និងអត្ថន័យជាក់ស្តែងនៃបទចម្រៀង។',
    '3. សរសេរជាឃ្លាខ្មែរធម្មតា (លុបចន្លោះដកឃ្លាគ្រប់ព្យាង្គដែលចេញពី ASR) ហើយហាមលាយអក្សរថៃ ឬពាក្យខ្មែរគ្មានន័យដាច់ខាត។',
    '4. កែពាក្យស្តាប់ច្រឡំសំឡេងឱ្យត្រឹមត្រូវតាមអត្ថន័យ (ឧ. សំ→សុំ, ចង→ចង់, ឈុំ→ឈប់, ទ្វេរ→ទ្វេ, ក្រែង→គ្រែ, បោល→បោក, សួត→សួរ, ក្រំគ្រា→គ្រាំគ្រា, រមនា→រងា, កោស្យាល→ខួរក្បាល)។',
    '5. កំណត់ម៉ោង [MM:SS.xx] ឱ្យស៊ីគ្នាពិតប្រាកដទៅនឹងពេលអ្នកច្រៀងចាប់ផ្តើមច្រៀងជួរនីមួយៗក្នុងសំឡេង។',
    '6. រក្សាភាសាដើមតាមអ្នកច្រៀង (ខ្មែរសរសេរខ្មែរ អង់គ្លេសសរសេរអង់គ្លេស)។',
  ];

  const ref = String(referenceLyrics || '').trim();
  if (ref && !/\[\d{1,2}:\d{1,2}/.test(ref)) {
    if (referenceKind === 'official') {
      baseInstructions.push(
        '',
        'ទំនុកច្រៀងផ្លូវការសម្រាប់យោង (Official Reference Lyrics — រក្សាអក្ខរាវិរុទ្ធខ្មែរត្រឹមត្រូវពីអត្ថបទនេះ ហើយស្តាប់សំឡេងដើម្បីដាក់ម៉ោង [MM:SS.xx] ឱ្យត្រឹមត្រូវតាមការច្រៀងពិត):',
        ref.slice(0, 5000)
      );
    } else if (referenceKind === 'asr') {
      baseInstructions.push(
        '',
        'អត្ថបទចម្លងពីសំឡេង (Raw Speech Transcript — ប្រើជាជំនួយដើម្បីកុំឱ្យបាត់ពាក្យ ប៉ុន្តែត្រូវកែអក្ខរាវិរុទ្ធខ្មែរឱ្យត្រូវតាមអត្ថន័យ លុបចន្លោះដកឃ្លាគ្រប់ព្យាង្គ និងផ្ទៀងផ្ទាត់ម៉ោង [MM:SS.xx] តាមសំឡេង):',
        ref.slice(0, 6000)
      );
    }
  }

  return baseInstructions.join('\n');
}

async function proofreadKhmerLrcWithAi(cfg, track, lrcText) {
  if (!cfg.apiBaseUrl.includes('googleapis.com')) return lrcText;
  if (!/[\u1780-\u17FF]/.test(lrcText)) return lrcText;

  const originalLineCount = lrcText.split('\n').filter(Boolean).length;
  const proofPrompt = [
    'អ្នកគឺជាអ្នកកែអក្ខរាវិរុទ្ធភាសាខ្មែរជំនាញ (Native Cambodian Khmer Proofreader)។',
    `ខាងក្រោមជាទំនុកច្រៀង LRC នៃបទ "${track.title || ''}" ច្រៀងដោយ ${track.artist || ''} ដែលនៅមានពាក្យខ្មែរខ្លះសរសេរខុសអក្ខរាវិរុទ្ធ ឬស្តាប់សំឡេងច្រឡំ។`,
    '',
    'សូមកែតម្រូវតែកំហុសអក្ខរាវិរុទ្ធខ្មែរ និងពាក្យគ្មានន័យឱ្យក្លាយជាពាក្យខ្មែរត្រឹមត្រូវតាមវចនានុក្រម និងសាច់រឿងបទចម្រៀង៖',
    '- រក្សាម៉ោង [MM:SS.xx] គ្រប់ជួរឱ្យដូចដើម ១០០% (កុំប្តូរម៉ោង និងកុំលុបជួរ)។',
    '- កែពាក្យស្តាប់ច្រឡំដូចជា សំ→សុំ, ចង→ចង់, ឈុំ→ឈប់, សួត→សួរ, បោល→បោក, ក្រែង→គ្រែ, កោស្យាល→ខួរក្បាល, ទ្វេរ→ទ្វេ, នំ→ខ្ញុំ, សូម្បី→សុំបែក តាមអត្ថន័យជាក់ស្តែង។',
    '- បង្ហាញតែជួរ LRC ដែលបានកែរួចប៉ុណ្ណោះ កុំសរសេរការពន្យល់។',
    '',
    lrcText,
  ].join('\n');

  const models = [cfg.model, 'gemini-3-flash-preview', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  for (const model of models) {
    try {
      const endpoint = `${cfg.apiBaseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: proofPrompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 4096,
            ...(!/lite/i.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
          },
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!res.ok) continue;
      const payload = await res.json();
      const raw = (payload?.candidates?.[0]?.content?.parts || [])
        .filter((p) => !p?.thought)
        .map((p) => p?.text || '')
        .join('\n')
        .trim();
      const sanitized = sanitizeAiLrcOutput(raw, track.duration || 0);
      if (sanitized) {
        const newCount = sanitized.split('\n').filter(Boolean).length;
        if (newCount >= Math.max(3, Math.floor(originalLineCount * 0.75))) {
          return sanitized;
        }
      }
    } catch {
      // Fall back to unproofread LRC
    }
  }
  return lrcText;
}

export async function generateLyricsWithAi(track, { existingLyrics = '' } = {}) {
  const cfg = getGeminiConfig();
  if (!cfg.configured) {
    const err = new Error(
      'AI Lyrics requires GEMINI_API_KEY in .env / Vercel Environment Variables (free at aistudio.google.com/apikey).'
    );
    err.status = 503;
    err.code = 'AI_NOT_CONFIGURED';
    throw err;
  }

  // Stage 1a: Load audio & check for human-written reference lyrics in parallel
  const [audioData, ytRef] = await Promise.all([
    loadTrackAudioForAi(track),
    existingLyrics && !/\[\d{1,2}:\d{1,2}/.test(existingLyrics)
      ? Promise.resolve(null)
      : fetchYouTubeReferenceLyricsHttp(track).catch(() => null),
  ]);

  // If YouTube already has human-uploaded synced captions, return them directly (100% accurate!)
  if (ytRef?.synced && ytRef.lyrics) {
    const sanitizedYt = sanitizeAiLrcOutput(ytRef.lyrics, track.duration || 0);
    if (sanitizedYt) {
      return { lyrics: sanitizedYt, source: ytRef.source, model: 'youtube-human-captions' };
    }
  }

  const { buffer, mimeType } = audioData;
  if (buffer.length > MAX_AI_AUDIO_BYTES) {
    const err = new Error('Audio file is larger than 18 MB limit for direct AI transcription.');
    err.status = 413;
    throw err;
  }

  const base64Audio = buffer.toString('base64');

  // Determine best reference text: official YouTube/user unsynced lyrics OR dedicated speech-to-text model
  let referenceLyrics = '';
  let referenceKind = 'none';
  if (existingLyrics && !/\[\d{1,2}:\d{1,2}/.test(existingLyrics)) {
    referenceLyrics = existingLyrics;
    referenceKind = 'official';
  } else if (ytRef?.lyrics) {
    referenceLyrics = ytRef.lyrics;
    referenceKind = 'official';
  } else {
    // Stage 1b: Dedicated speech-to-text transcription (gemini-3.5-transcribe) for sharp Khmer words
    const asrText = await transcribeWithDedicatedModel(cfg, base64Audio, mimeType);
    if (asrText && asrText.length >= 40) {
      referenceLyrics = asrText;
      referenceKind = 'asr';
    }
  }

  // Stage 2: Audio-aligned LRC generation + Khmer orthography normalization
  const prompt = buildAiLyricsPrompt(track, { referenceLyrics, referenceKind });
  const modelsToTry = [cfg.model, 'gemini-3-flash-preview', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'].filter(
    (m, i, arr) => m && arr.indexOf(m) === i
  );

  let lastError = null;
  for (const model of modelsToTry) {
    const endpoint = `${cfg.apiBaseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const generationConfig = {
      temperature: 0.1,
      maxOutputTokens: 4096,
      ...(!/lite/i.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    };
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': cfg.apiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                {
                  inline_data: {
                    mime_type: mimeType,
                    data: base64Audio,
                  },
                },
                { text: prompt },
              ],
            },
          ],
          generationConfig,
        }),
        signal: AbortSignal.timeout(30000),
      });

      if (!res.ok) {
        const errBody = await res.text().catch(() => '');
        const msg = `Gemini API error (HTTP ${res.status}): ${errBody.slice(0, 220)}`;
        lastError = new Error(msg);
        if ([404, 429, 500, 503].includes(res.status)) {
          continue;
        }
        throw lastError;
      }

      const payload = await res.json();
      const rawText = (payload?.candidates?.[0]?.content?.parts || [])
        .filter((p) => !p?.thought)
        .map((p) => p?.text || '')
        .join('\n')
        .trim();

      let sanitized = sanitizeAiLrcOutput(rawText, track.duration || 0);
      if (sanitized) {
        // Stage 3: Fast text-only Native Khmer Proofreader pass when not already from official text
        if (referenceKind !== 'official') {
          sanitized = await proofreadKhmerLrcWithAi(cfg, track, sanitized);
        }
        return {
          lyrics: sanitized,
          source: referenceKind === 'official' ? 'gemini_ai_official_sync' : 'gemini_ai',
          model,
        };
      }
      lastError = new Error('AI could not detect clear vocal lyrics in this track.');
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error('AI lyrics generation failed.');
}

export async function findLyricsForTrack(track, { mode = 'auto' } = {}) {
  if (mode === 'ai') {
    return generateLyricsWithAi(track, { existingLyrics: track.lyrics || '' });
  }

  const fromLrclib = await searchLrclib(track);
  if (fromLrclib && /\[\d{1,2}:\d{2}/.test(fromLrclib)) {
    return { lyrics: fromLrclib, source: 'lrclib' };
  }

  if (isAiLyricsConfigured()) {
    try {
      return await generateLyricsWithAi(track, {
        existingLyrics: fromLrclib || track.lyrics || '',
      });
    } catch {
      if (fromLrclib) {
        return { lyrics: fromLrclib, source: 'lrclib' };
      }
    }
  } else if (fromLrclib) {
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
