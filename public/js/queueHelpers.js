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
