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

function hasExactReleaseDate(track) {
  const explicitDate = String(track?.releaseDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(explicitDate)) return true;
  const album = String(track?.album || '').trim();
  return /\b(?:19|20)\d{2}-\d{2}-\d{2}\b/.test(album);
}

export const NEW_RELEASE_WINDOW_DAYS = 30;
export const RECENT_UPLOAD_WINDOW_DAYS = 7;
export const MAX_NEW_RELEASES = 20;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Returns true if the track was recently released (within the last 30 days by releaseDate)
 * OR freshly uploaded within the last 7 days without an older release year.
 */
export function isRecentlyReleasedTrack(track, nowMs = Date.now()) {
  if (!track) return false;
  const { releaseDate, releaseYear } = getTrackReleaseMeta(track);
  const currentYear = new Date(nowMs).getUTCFullYear();

  if (hasExactReleaseDate(track) && releaseDate) {
    const relMs = Date.parse(`${releaseDate}T00:00:00Z`);
    if (Number.isFinite(relMs)) {
      const ageMs = nowMs - relMs;
      if (ageMs >= -2 * DAY_MS && ageMs <= NEW_RELEASE_WINDOW_DAYS * DAY_MS) {
        return true;
      }
    }
  }

  const createdRaw = String(track.createdAt || '').trim();
  if (createdRaw) {
    const createdMs = Date.parse(createdRaw);
    if (Number.isFinite(createdMs)) {
      const addedAgeMs = nowMs - createdMs;
      const isCurrentOrUnknownYear = releaseYear === 0 || releaseYear >= currentYear;
      if (
        isCurrentOrUnknownYear &&
        addedAgeMs >= -DAY_MS &&
        addedAgeMs <= RECENT_UPLOAD_WINDOW_DAYS * DAY_MS
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Returns a Set of track IDs for the top `limit` (default 20) newest recent releases.
 * Any recent release older than the top `limit` automatically overflows into its year section.
 */
export function getNewReleaseIdSet(
  tracks,
  { limit = MAX_NEW_RELEASES, nowMs = Date.now() } = {}
) {
  if (!Array.isArray(tracks) || tracks.length === 0) return new Set();
  const maxCount = Number.isFinite(limit) && limit >= 0 ? Math.floor(limit) : MAX_NEW_RELEASES;
  if (maxCount === 0) return new Set();

  const recent = [];
  for (const track of tracks) {
    if (!track?.id) continue;
    if (isRecentlyReleasedTrack(track, nowMs)) {
      const meta = getTrackReleaseMeta(track);
      recent.push({ track, releaseDate: meta.releaseDate });
    }
  }
  recent.sort(compareTrackRecency);
  return new Set(recent.slice(0, maxCount).map((item) => item.track.id));
}

/**
 * Interleaves artists while strictly preserving newest-first recency:
 * track #1 is always the newest track, and each subsequent slot picks the
 * newest remaining track from a different artist when available.
 */
export function interleaveByArtistPreservingRecency(tracks) {
  if (!Array.isArray(tracks) || tracks.length <= 2) {
    return Array.isArray(tracks) ? [...tracks] : [];
  }

  const remaining = tracks.filter(Boolean);
  const result = [];
  let lastArtist = null;

  while (remaining.length > 0) {
    let pickIdx = 0;
    if (lastArtist !== null) {
      const diffIdx = remaining.findIndex((tr) => normalizeArtistKey(tr.artist) !== lastArtist);
      if (diffIdx !== -1) {
        pickIdx = diffIdx;
      }
    }
    const [picked] = remaining.splice(pickIdx, 1);
    result.push(picked);
    lastArtist = normalizeArtistKey(picked.artist);
  }

  return result;
}

function compareTrackRecency(a, b) {
  if (a.releaseDate !== b.releaseDate) {
    return b.releaseDate.localeCompare(a.releaseDate);
  }
  const ca = String(a.track?.createdAt || '');
  const cb = String(b.track?.createdAt || '');
  return cb.localeCompare(ca);
}

/**
 * Sorts up to `maxNewReleases` (default 20) newly released tracks strictly at the very top
 * (newest date / added first). Any older recent tracks beyond the cap automatically fall
 * back into their release year bucket (2026 -> 2025 -> ...).
 * When `mixArtists` is true, interleaves artists while preserving recency inside each year
 * so newer songs are never buried behind prolific artists.
 */
export function sortTracksByReleaseYear(
  tracks,
  {
    mixArtists = false,
    prioritizeNewReleases = true,
    maxNewReleases = MAX_NEW_RELEASES,
    newReleaseIds = null,
    nowMs = Date.now(),
  } = {}
) {
  if (!Array.isArray(tracks) || tracks.length <= 1) {
    return Array.isArray(tracks) ? [...tracks] : [];
  }

  const allowedNewIds = prioritizeNewReleases
    ? newReleaseIds instanceof Set
      ? newReleaseIds
      : getNewReleaseIdSet(tracks, { limit: maxNewReleases, nowMs })
    : null;

  const justReleased = [];
  const byYear = new Map();

  for (const track of tracks) {
    const meta = getTrackReleaseMeta(track);
    if (allowedNewIds && track?.id && allowedNewIds.has(track.id)) {
      justReleased.push({ track, releaseDate: meta.releaseDate });
      continue;
    }
    if (!byYear.has(meta.releaseYear)) {
      byYear.set(meta.releaseYear, []);
    }
    byYear.get(meta.releaseYear).push({ track, releaseDate: meta.releaseDate });
  }

  const output = [];

  if (justReleased.length > 0) {
    justReleased.sort(compareTrackRecency);
    output.push(...justReleased.map((item) => item.track));
  }

  const sortedYears = [...byYear.keys()].sort((a, b) => b - a);
  for (const year of sortedYears) {
    const bucket = byYear.get(year);
    bucket.sort(compareTrackRecency);
    const yearTracks = bucket.map((item) => item.track);
    if (mixArtists && yearTracks.length > 2) {
      output.push(...interleaveByArtistPreservingRecency(yearTracks));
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
