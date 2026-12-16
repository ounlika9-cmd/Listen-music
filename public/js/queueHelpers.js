export function rankPopularTracks(tracks, limit = 50) {
  if (!Array.isArray(tracks) || tracks.length === 0) return [];
  const engaged = [];
  const discovery = [];

  for (const track of tracks) {
    if (!track) continue;
    const plays = Number(track.playCount) || 0;
    if (plays > 0 || track.favorite) {
      engaged.push(track);
    } else {
      discovery.push(track);
    }
  }

  engaged.sort((a, b) => {
    const playDiff = (Number(b.playCount) || 0) - (Number(a.playCount) || 0);
    if (playDiff !== 0) return playDiff;
    const favDiff = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
    if (favDiff !== 0) return favDiff;
    return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
  });

  const diverseRest = interleaveByArtist(discovery);
  const combined = [...engaged, ...diverseRest];
  return Number.isFinite(limit) && limit > 0 ? combined.slice(0, limit) : combined;
}

export function normalizeArtistKey(artist) {
  const raw = String(artist || '').trim();
  if (!raw) return 'unknown';
  const lower = raw.toLowerCase();

  if (lower.includes('ឱក សុគន្ធកញ្ញា') || lower.includes('aok sokunkanha')) {
    return 'ឱក សុគន្ធកញ្ញា';
  }
  if (lower.includes('ពេជ្រ សូលីកា') || lower.includes('pich solika')) {
    return 'ពេជ្រ សូលីកា';
  }
  if (lower.includes('ពេជ្រ សោភា') || lower.includes('pich sophea')) {
    return 'ពេជ្រ សោភា';
  }
  return lower;
}

/**
 * Reorders a track list so artists alternate maximally and consecutive songs
 * by the same artist are avoided whenever another artist has remaining tracks.
 * If startTrackId is provided, that track is placed first.
 */
export function interleaveByArtist(tracks, startTrackId = null) {
  if (!Array.isArray(tracks) || tracks.length <= 1) {
    return Array.isArray(tracks) ? [...tracks] : [];
  }

  let anchor = null;
  const groups = new Map();

  for (const track of tracks) {
    if (!track) continue;
    if (startTrackId && track.id === startTrackId && !anchor) {
      anchor = track;
      continue;
    }
    const key = normalizeArtistKey(track.artist);
    const list = groups.get(key) || [];
    list.push(track);
    groups.set(key, list);
  }

  const result = [];
  let lastArtist = null;

  if (anchor) {
    result.push(anchor);
    lastArtist = normalizeArtistKey(anchor.artist);
  }

  while (groups.size > 0) {
    const entries = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
    let chosenEntry = entries.find(([key]) => key !== lastArtist);
    if (!chosenEntry) {
      chosenEntry = entries[0];
    }

    const [artistKey, bucket] = chosenEntry;
    const nextTrack = bucket.shift();
    if (nextTrack) {
      result.push(nextTrack);
      lastArtist = artistKey;
    }
    if (bucket.length === 0) {
      groups.delete(artistKey);
    }
  }

  return result;
}

/**
 * Parses LRC synced lines (`[mm:ss.xx] text`) or plain text lyrics.
 */
export function parseLyrics(rawLyrics) {
  const text = String(rawLyrics || '').trim();
  if (!text) return { synced: false, lines: [] };

  const lines = text.split(/\r?\n/);
  const lrcPattern = /^\s*\[(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)$/;
  const syncedLines = [];

  for (const line of lines) {
    const match = line.match(lrcPattern);
    if (match) {
      const mins = Number(match[1]);
      const secs = Number(match[2]);
      const fracRaw = match[3] || '0';
      const frac = Number(fracRaw) / (fracRaw.length === 3 ? 1000 : fracRaw.length === 2 ? 100 : 10);
      const timeSec = mins * 60 + secs + frac;
      const body = match[4].trim();
      if (body) {
        syncedLines.push({ time: timeSec, text: body });
      }
    }
  }

  if (syncedLines.length >= 2) {
    syncedLines.sort((a, b) => a.time - b.time);
    return { synced: true, lines: syncedLines };
  }

  const plainLines = lines
    .map((l) => l.replace(/^\s*\[\d{1,3}:\d{2}(?:\.\d{1,3})?\]\s*/, '').trim())
    .map((l) => ({ time: null, text: l }));

  return { synced: false, lines: plainLines };
}

const LRC_PREFIX_RE = /^(\s*\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)(.*)$/;

function splitLyricLine(rawLine) {
  const str = String(rawLine ?? '');
  const match = str.match(LRC_PREFIX_RE);
  if (match) {
    return {
      prefix: match[1],
      timestampKey: match[1].trim(),
      text: match[2],
    };
  }
  return {
    prefix: '',
    timestampKey: '',
    text: str,
  };
}

function normalizeLyricLineKey(text) {
  return String(text || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * When a user edits a repeated lyric line once (e.g. fixing a typo in a chorus),
 * automatically propagates the exact fix to all other untouched lines that had
 * the exact same original text — preserving each line's own [mm:ss.xx] timestamp.
 */
export function propagateRepeatedLyricEdits(originalRaw, editedRaw) {
  const origLines = String(originalRaw || '').split(/\r?\n/);
  const editLines = String(editedRaw || '').split(/\r?\n/);

  const origParsed = origLines.map(splitLyricLine);
  const editParsed = editLines.map(splitLyricLine);

  const origByTs = new Map();
  for (const item of origParsed) {
    if (item.timestampKey && !origByTs.has(item.timestampKey)) {
      origByTs.set(item.timestampKey, item);
    }
  }

  const sameLineCount = origParsed.length === editParsed.length;
  const replacementByOldKey = new Map();
  const manuallyEditedIndices = new Set();

  for (let i = 0; i < editParsed.length; i += 1) {
    const edited = editParsed[i];
    let orig = null;
    if (edited.timestampKey && origByTs.has(edited.timestampKey)) {
      orig = origByTs.get(edited.timestampKey);
    } else if (sameLineCount) {
      orig = origParsed[i];
    }
    if (!orig) continue;

    const oldKey = normalizeLyricLineKey(orig.text);
    const newText = edited.text.trim();
    const newKey = normalizeLyricLineKey(newText);

    if (oldKey && newKey && oldKey !== newKey) {
      manuallyEditedIndices.add(i);
      replacementByOldKey.set(oldKey, newText);
    }
  }

  if (replacementByOldKey.size === 0) {
    return { lyrics: String(editedRaw || ''), autoFixedCount: 0 };
  }

  let autoFixedCount = 0;
  const finalLines = editParsed.map((item, idx) => {
    if (manuallyEditedIndices.has(idx)) {
      return editLines[idx];
    }
    const key = normalizeLyricLineKey(item.text);
    if (key && replacementByOldKey.has(key)) {
      autoFixedCount += 1;
      return `${item.prefix}${replacementByOldKey.get(key)}`;
    }
    return editLines[idx];
  });

  return {
    lyrics: finalLines.join('\n'),
    autoFixedCount,
  };
}

/**
 * Replaces every occurrence of `findText` inside lyric bodies (never altering LRC timestamps).
 */
export function replaceLyricPhrasePreserveTimestamps(rawLyrics, findText, replaceText) {
  const needle = String(findText || '');
  if (!needle) {
    return { lyrics: String(rawLyrics || ''), replacedCount: 0 };
  }
  const replacement = String(replaceText ?? '');
  const lines = String(rawLyrics || '').split(/\r?\n/);
  let replacedCount = 0;

  const updatedLines = lines.map((rawLine) => {
    const { prefix, text } = splitLyricLine(rawLine);
    if (!text.includes(needle)) return rawLine;
    const parts = text.split(needle);
    replacedCount += parts.length - 1;
    return `${prefix}${parts.join(replacement)}`;
  });

  return {
    lyrics: updatedLines.join('\n'),
    replacedCount,
  };
}

/**
 * Normalizes a persisted filter chip order against the canonical default list,
 * removing unknown/duplicate IDs and appending any newly introduced chips.
 */
export function normalizeFilterOrder(savedOrder, defaultOrder) {
  const defaults = Array.isArray(defaultOrder) ? [...defaultOrder] : [];
  const validSet = new Set(defaults);
  const result = [];
  if (Array.isArray(savedOrder)) {
    for (const id of savedOrder) {
      if (validSet.has(id) && !result.includes(id)) {
        result.push(id);
      }
    }
  }
  for (const id of defaults) {
    if (!result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

/**
 * Moves `fromId` before or after `toId` inside an ordered list of chip IDs.
 */
export function reorderFilterItems(order, fromId, toId, insertAfter = false) {
  if (!Array.isArray(order) || !fromId || !toId || fromId === toId) {
    return Array.isArray(order) ? [...order] : [];
  }
  const list = [...order];
  const fromIdx = list.indexOf(fromId);
  const toIdx = list.indexOf(toId);
  if (fromIdx === -1 || toIdx === -1) return list;

  list.splice(fromIdx, 1);
  const nextToIdx = list.indexOf(toId);
  const targetIdx = insertAfter ? nextToIdx + 1 : nextToIdx;
  list.splice(targetIdx, 0, fromId);
  return list;
}

/**
 * Extracts normalized `{ releaseDate, releaseYear }` from a track's explicit fields or `album`.
 */
export function getTrackReleaseMeta(track) {
  const explicitDate = String(track?.releaseDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) {
    return { releaseDate: explicitDate, releaseYear: Number(explicitDate.slice(0, 4)) };
  }
  const explicitYear = Number(track?.releaseYear);
  if (Number.isInteger(explicitYear) && explicitYear >= 1950 && explicitYear <= 2099) {
    return { releaseDate: `${explicitYear}-01-01`, releaseYear: explicitYear };
  }
  const album = String(track?.album || '').trim();
  const fullDateMatch = album.match(/\b((?:19|20)\d{2}-\d{2}-\d{2})\b/);
  if (fullDateMatch) {
    return { releaseDate: fullDateMatch[1], releaseYear: Number(fullDateMatch[1].slice(0, 4)) };
  }
  const yearOnlyMatch = album.match(/^(?:19|20)\d{2}$/);
  if (yearOnlyMatch) {
    const yr = Number(yearOnlyMatch[0]);
    return { releaseDate: `${yr}-01-01`, releaseYear: yr };
  }
  return { releaseDate: '', releaseYear: 0 };
}

/**
 * Sorts tracks newest release year first (e.g. 2026 -> 2025 -> 2024 -> ... -> unknown),
 * and newest release date / createdAt first within each year.
 * When `mixArtists` is true, interleaves artists WITHIN each year bucket so
 * newly released years always remain strictly at the top.
 */
export function sortTracksByReleaseYear(tracks, { mixArtists = false } = {}) {
  if (!Array.isArray(tracks) || tracks.length <= 1) {
    return Array.isArray(tracks) ? [...tracks] : [];
  }

  const byYear = new Map();
  for (const track of tracks) {
    const { releaseYear, releaseDate } = getTrackReleaseMeta(track);
    if (!byYear.has(releaseYear)) {
      byYear.set(releaseYear, []);
    }
    byYear.get(releaseYear).push({ track, releaseDate });
  }

  const sortedYears = [...byYear.keys()].sort((a, b) => b - a);
  const output = [];

  for (const year of sortedYears) {
    const bucket = byYear.get(year);
    bucket.sort((a, b) => {
      if (a.releaseDate !== b.releaseDate) {
        return b.releaseDate.localeCompare(a.releaseDate);
      }
      const ca = String(a.track?.createdAt || '');
      const cb = String(b.track?.createdAt || '');
      return cb.localeCompare(ca);
    });
    const yearTracks = bucket.map((item) => item.track);
    if (mixArtists && yearTracks.length > 2) {
      output.push(...interleaveByArtist(yearTracks));
    } else {
      output.push(...yearTracks);
    }
  }

  return output;
}

/**
 * Determines the next playable index in a queue, optionally restricting to
 * cached offline tracks when the device is offline and skipping tracks in `skipIds`.
 */
export function findNextPlayableIndex({
  queue = [],
  currentIndex = -1,
  shuffle = false,
  repeat = 'all',
  isOffline = false,
  offlineIds = null,
  skipIds = null,
  randomFn = Math.random,
} = {}) {
  if (!Array.isArray(queue) || queue.length === 0) return -1;

  const filterOffline = Boolean(isOffline && offlineIds && offlineIds.size > 0);
  const isPlayable = (idx) => {
    const tr = queue[idx];
    if (!tr) return false;
    if (skipIds && skipIds.has(tr.id)) return false;
    if (filterOffline && !offlineIds.has(tr.id)) return false;
    return true;
  };

  if (shuffle && queue.length > 1) {
    const currentArtist =
      currentIndex >= 0 && currentIndex < queue.length
        ? normalizeArtistKey(queue[currentIndex]?.artist)
        : '';
    const otherArtistIndices = [];
    const fallbackIndices = [];
    for (let i = 0; i < queue.length; i += 1) {
      if (i === currentIndex || !isPlayable(i)) continue;
      fallbackIndices.push(i);
      if (normalizeArtistKey(queue[i]?.artist) !== currentArtist) {
        otherArtistIndices.push(i);
      }
    }
    const pool = otherArtistIndices.length > 0 ? otherArtistIndices : fallbackIndices;
    if (pool.length > 0) {
      const r = Math.min(0.999999, Math.max(0, Number(randomFn()) || 0));
      return pool[Math.floor(r * pool.length)];
    }
    if (
      repeat === 'all' &&
      currentIndex >= 0 &&
      currentIndex < queue.length &&
      isPlayable(currentIndex)
    ) {
      return currentIndex;
    }
    return -1;
  }

  for (let i = Math.max(0, currentIndex + 1); i < queue.length; i += 1) {
    if (isPlayable(i)) return i;
  }

  if (repeat === 'all') {
    const limit = currentIndex >= 0 ? Math.min(currentIndex + 1, queue.length) : queue.length;
    for (let i = 0; i < limit; i += 1) {
      if (isPlayable(i)) return i;
    }
  }

  return -1;
}

/**
 * Determines the previous playable index in a queue, skipping uncached tracks while offline.
 */
export function findPrevPlayableIndex({
  queue = [],
  currentIndex = -1,
  repeat = 'all',
  isOffline = false,
  offlineIds = null,
  skipIds = null,
} = {}) {
  if (!Array.isArray(queue) || queue.length === 0) return -1;

  const filterOffline = Boolean(isOffline && offlineIds && offlineIds.size > 0);
  const isPlayable = (idx) => {
    const tr = queue[idx];
    if (!tr) return false;
    if (skipIds && skipIds.has(tr.id)) return false;
    if (filterOffline && !offlineIds.has(tr.id)) return false;
    return true;
  };

  for (let i = currentIndex - 1; i >= 0; i -= 1) {
    if (isPlayable(i)) return i;
  }

  if (repeat === 'all') {
    for (let i = queue.length - 1; i >= Math.max(0, currentIndex); i -= 1) {
      if (isPlayable(i)) return i;
    }
  }

  return -1;
}

function hashStringSeed(str) {
  let h = 2166136261;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

/**
 * Estimates an approximate musical BPM (76..138) from track title/artist cues so
 * dance/New Year tracks pulse energetically while slow classics breathe gently.
 */
export function estimateTrackBpm(track) {
  const text = `${track?.title || ''} ${track?.artist || ''}`.toLowerCase();
  const seed = hashStringSeed(track?.id || text);
  if (/remix|ញ៉ាក់|3cha|club|bass|បាស|edm|hip.?hop|rap|រាំវង់|រាំក្បាច់|សារ៉ាវ៉ាន់|កន្ទ្រឹម|ចូលឆ្នាំ|សង្ក្រាន្ត|dance|party|trap/.test(text)) {
    return Math.round(124 + seed * 14);
  }
  if (/ស៊ីន ស៊ីសាមុត|រស់ សេរីសុទ្ធា|ប៉ែន រ៉ន|ហួយ មាស|កែវ សារ៉ាត់|សូ សាវឿន|សុង សេងហន|ណូយ វ៉ាន់ណេត|ម៉េង កែវពេជ្ជតា|acoustic|ballad|slow/.test(text)) {
    return Math.round(80 + seed * 16);
  }
  return Math.round(102 + seed * 20);
}

/**
 * Computes a smooth music-reactive color & spectrum frame. Uses real Web Audio FFT
 * bands when `fftData` is provided, and falls back to a time-locked harmonic beat
 * envelope synchronized to `timeSec * playbackRate` so pure `<audio>` playback stays
 * 100% immune to mobile CORS / lock-screen AudioContext glitches.
 */
export function computeBeatReactiveFrame({
  timeSec = 0,
  track = null,
  playbackRate = 1,
  binCount = 28,
  fftData = null,
} = {}) {
  const safeBins = Math.max(8, Math.min(64, Math.floor(binCount) || 28));
  const t = Math.max(0, Number(timeSec) || 0);
  const rate = Math.max(0.5, Math.min(2, Number(playbackRate) || 1));
  const seed = hashStringSeed(track?.id || track?.title || 'sorasound');

  if (fftData && fftData.bins && fftData.bins.length > 0) {
    const bass = Math.max(0, Math.min(1, Number(fftData.bass) || 0));
    const mid = Math.max(0, Math.min(1, Number(fftData.mid) || 0));
    const high = Math.max(0, Math.min(1, Number(fftData.high) || 0));
    const energy = Math.max(0, Math.min(1, Number(fftData.energy) || (bass * 0.5 + mid * 0.35 + high * 0.15)));
    const baseHue = (seed * 360 + t * 22 + bass * 42) % 360;
    const bins = new Array(safeBins);
    for (let i = 0; i < safeBins; i += 1) {
      const srcIdx = Math.min(fftData.bins.length - 1, Math.floor((i / safeBins) * fftData.bins.length));
      bins[i] = Math.max(0.06, Math.min(1, Number(fftData.bins[srcIdx]) || 0));
    }
    return {
      liveFft: true,
      bpm: estimateTrackBpm(track),
      bass,
      mid,
      high,
      energy,
      hue1: Math.round(baseHue),
      hue2: Math.round((baseHue + 68 + mid * 35) % 360),
      hue3: Math.round((baseHue + 185 + high * 45) % 360),
      bins,
    };
  }

  const bpm = estimateTrackBpm(track);
  const effectiveBpm = bpm * rate;
  const beats = (t * effectiveBpm) / 60;
  const beatPhase = beats - Math.floor(beats); // 0..1 inside each quarter-note beat
  const halfBeatPhase = (beats * 2) - Math.floor(beats * 2);
  const barPos = Math.floor(beats) % 4; // 0,1,2,3 (4/4 groove)

  // Musical phrase lift (verses calm -> chorus lifts)
  const phraseLift = 0.72 + 0.28 * Math.sin(beats * 0.196 + seed * Math.PI * 2);

  // Kick punch decays sharply on every beat for big, dramatic RGB radial flares
  const kickAccent = barPos === 0 ? 1.0 : barPos === 2 ? 0.94 : 0.82;
  const kick = Math.exp(-beatPhase * 4.8) * kickAccent;

  // Snare/clap hits on beats 2 & 4 (barPos 1 & 3) + vocal mid-range swell
  const snareHit = barPos === 1 || barPos === 3 ? Math.exp(-beatPhase * 5.6) : 0.2 * Math.exp(-beatPhase * 5);
  const vocalSwell = 0.5 + 0.5 * Math.sin(beats * 0.785 + seed * 9.4) * Math.cos(beats * 0.37 + 0.8);

  // Crisp hi-hat offbeat shimmer
  const hat = Math.exp(-halfBeatPhase * 7.2) * 0.75 + 0.25 * (0.5 + 0.5 * Math.sin(beats * 3.14 + seed * 5));

  const bass = Math.max(0.12, Math.min(1, (0.18 + kick * 0.88) * phraseLift));
  const mid = Math.max(0.12, Math.min(1, (0.16 + snareHit * 0.56 + vocalSwell * 0.34) * phraseLift));
  const high = Math.max(0.1, Math.min(1, (0.12 + hat * 0.78) * phraseLift));
  const energy = Math.max(0.12, Math.min(1, bass * 0.52 + mid * 0.3 + high * 0.18));

  // Smoothly cycling vibrant concert hues pushed strongly on each bass beat
  const baseHue = (seed * 360 + beats * 10.5 + kick * 32) % 360;
  const hue1 = Math.round(baseHue);
  const hue2 = Math.round((baseHue + 120 + mid * 32) % 360);
  const hue3 = Math.round((baseHue + 240 + high * 36) % 360);

  const bins = new Array(safeBins);
  for (let i = 0; i < safeBins; i += 1) {
    const norm = i / (safeBins - 1); // 0 = bass, 0.5 = mid, 1 = treble
    const wave =
      0.5 +
      0.5 *
        Math.sin(
          beats * (2.2 + norm * 4.4) + i * 0.58 + seed * 12.0
        );
    const wave2 =
      0.5 +
      0.5 *
        Math.cos(
          beats * (1.35 + (1 - norm) * 3.2) - i * 0.42 + seed * 7.3
        );
    const bandWeight =
      norm < 0.34
        ? bass * 0.96 + mid * 0.18
        : norm < 0.7
          ? mid * 0.86 + bass * 0.3 + high * 0.16
          : high * 0.92 + mid * 0.24;
    const raw = bandWeight * (0.34 + wave * 0.48 + wave2 * 0.34);
    bins[i] = Math.max(0.08, Math.min(1, Math.pow(raw, 1.12)));
  }

  return {
    liveFft: false,
    bpm,
    bass,
    mid,
    high,
    energy,
    hue1,
    hue2,
    hue3,
    bins,
  };
}
