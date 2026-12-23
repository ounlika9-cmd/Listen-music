export const KHMER_NEW_YEAR_PLAYLIST_NAME = 'កម្រងបទចូលឆ្នាំ';
export const KHMER_DANCE_PLAYLIST_NAME = 'បទញ៉ាក់';
export const KHMER_KANTRUM_PLAYLIST_NAME = 'កន្ទ្រឹម';

const SPECIAL_PLAYLIST_KEYWORDS = [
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
  'កន្តឹ្រម',
  'kantrum',
  'kontrum',
  'kantreum',
  'បទបរទេស',
  'បរទេស',
  'international',
  'english hits',
];

const KHMER_NEW_YEAR_REGEX = new RegExp(
  [
    'ចូលឆ្នាំ',
    'ឆ្នាំថ្មី',
    'សង្ក្រាន្ត',
    'សង្រ្កាន្ត',
    'ទេវតាឆ្នាំថ្មី',
    'ខែចែត្រ',
    'រាំវង់',
    'សារ៉ាវ៉ាន់',
    'សារ៉ាវ៉ាន',
    'រាំក្បាច់',
    'កន្ទ្រឹម',
    'កន្រ្ទឹម',
    'ម៉ាឌីហ្សុន',
    'ម៉ាឌីហ្សូន',
    'ឡាំលាវ',
    'តាលុង',
    'ចោលឈូង',
    'បោះអង្គញ់',
    'លាក់កន្សែង',
    'ទាញព្រ័ត្រ',
    'ស្គរដី',
    'ឆៃយ៉ាំ',
    '\\bkhmer\\s*new\\s*year\\b',
    '\\bsangkran\\b',
    '\\bromvong\\b',
    '\\bsaravan\\b',
    '\\bkantrum\\b',
    '\\bmadihzon\\b',
    '\\bchoul\\s*chnam\\b',
  ].join('|'),
  'i'
);

const KHMER_DANCE_REGEX = new RegExp(
  [
    'ញ៉ាក់',
    'កន្ត្រាក់',
    'កន្រ្តាក់',
    'បាសបុក',
    'បុកបាស',
    'ធុងបាស់',
    'បែកស្លុយ',
    'ហុយដី',
    'រាំវក់',
    'រាំដាច់',
    '\\bremix\\b',
    '\\bvinahouse\\b',
    '\\bvina\\s*house\\b',
    '\\b3cha\\b',
    '\\bedm\\b',
    '\\bclub\\s*mix\\b',
    '\\bparty\\s*mix\\b',
    '\\bdance\\s*mix\\b',
    '\\bbreakmix\\b',
    '\\bdisco\\b',
    '\\bdj\\b',
    '\\bfunky\\b',
    '\\bbass\\s*boost\\b',
  ].join('|'),
  'i'
);

// Known Khmer/romanized alias groups so slight spelling differences still auto-link accurately
const ARTIST_ALIAS_GROUPS = [
  ['វណ្ណដា', 'vannda'],
  ['សុគន្ធ និសា', 'សុគន្ធនីសា', 'sokun nisa'],
  ['មាស សុខសោភា', 'meas soksophea'],
  ['វ៉ាន់ នីឡា', 'វ៉ាន់នីឡា', 'vann nila'],
  ['អ៊ីវ៉ា', 'eva'],
  ['ពេជ្រ សោភា', 'pich sophea'],
  ['ពេជ្រ សូលីកា', 'pich solika'],
  ['ស៊ូ ស៊ីរីកា', 'ស៊ីរីកា', 'sou siryka'],
  ['ឱក សុគន្ធកញ្ញា', 'aok sokunkanha'],
  ['គៀត សុវណ្ណាឡាង', 'kiet sovannalang'],
  ['ព្រាប សុវត្ថិ', 'ព្រាប សុវត្តិ', 'preap sovath'],
  ['ទេព បូព្រឹក', 'ទេព បូព្រឹក្ស', 'tep boprek'],
  ['សុខ ពិសី', 'សុខពិសី', 'sok pisey'],
  ['ខេមរៈ សិរីមន្ត', 'ខេមរះ សិរីមន្ត', 'khemarak sereymun'],
  ['ឆាយ វីរៈយុទ្ធ', 'ឆាយ វិរៈយុទ្ធ', 'chhay virakyuth'],
  ['វី ឌីណែត', 'វីឌីណែត', 'vy dyneth'],
  ['តន់ ចន្ទសីម៉ា', 'តន់ចន្ទសីម៉ា', 'ton chanseyma'],
  ['ឆន សុវណ្ណរាជ', 'ឆន សុវណ្ណារាជ', 'chhorn sovannareach'],
  ['រ៉ាប៊ី', 'រ៉ា ប៊ី', 'រ៉ាបុី', 'rabee'],
  ['យូរី', 'យូ រី', 'yuri'],
  ['រ៉េត ស៊ូហ្សាណា', 'រ៉េតស៊ូហ្សាណា', 'ស៊ូហ្សាណា', 'reth suzana'],
  ['នីកូ', 'នី កូ', 'nico', 'niko'],
  ['ប៉ាច គីមមួយ', 'ប៉ាចគីមមួយ', 'pach kimmouy'],
  ['ខេម', 'khem'],
  ['នី រតនា', 'នីរតនា', 'ny ratana'],
  ['គូម៉ា', 'គូ ម៉ា', 'kuma'],
  ['ណុប បាយ៉ារិទ្ធ', 'ណុប បាយ៉ារិទ្ធិ', 'ណុប ប៉ាយ៉ារិទ្ធ', 'nop bayarith', 'nop bayyareth'],
  ['សុគន្ធ ថេរ៉ាយុ', 'សុគន្ធថេរ៉ាយុ', 'sokun therayu'],
  ['សួស វីហ្សា', 'សួស វីសា', 'សួសវីហ្សា', 'sous viza', 'sous visa'],
  ['សុខ ស្រីនាង', 'សុក ស្រីនាង', 'sok sreyneang'],
  ['ឈិន ម៉ានិច្ច', 'ឈិនម៉ានិច្ច', 'ឈិន ម៉ានិច', 'chhin mannich', 'chhin manich'],
  ['កែវ វាសនា', 'កែវវាសនា', 'keo veasna'],
  ['ស៊ីន ស៊ីសាមុត', 'ស៊ិន ស៊ីសាមុត', 'sinn sisamouth', 'sin sisamouth'],
  ['ប៉ែន រ៉ន', 'ប៉ែនរ៉ន', 'pen ran', 'pan ron', 'pen ron'],
  ['រស់ សេរីសុទ្ធា', 'រស់ សិរីសុទ្ធា', 'ros sereysothea'],
  ['ហួយ មាស', 'ហួយមាស', 'houy meas'],
  ['កែវ សារ៉ាត់', 'កែវសារ៉ាត់', 'keo sarath'],
  ['សូ សាវឿន', 'សូសាវឿន', 'so savoeun'],
  ['សុង សេងហន', 'សុង សេងហ៊ន', 'song senghorn'],
  ['ណូយ វ៉ាន់ណេត', 'ណយ វ៉ាន់ណេត', 'noy vanneth'],
  ['ម៉េង កែវពេជ្ជតា', 'មេង កែវពេជ្ជតា', 'ម៉េង កែវពេជ្រចិន្តា', 'meng keopichenda', 'meng keopichda'],
  ['step'],
  ['ខាត់ សួស្តី', 'ខាត់ សួស្ដី', 'khat suosdey'],
  ['ខាត់ សុឃីម', 'ខាត់ សុខីម', 'ខាត់សុឃីម', 'khat sokhim', 'khat sokim'],
  ['ពែកមី', 'ពែក មី', 'pekmi', 'peakmi'],
  ['ចឺម', 'នាយ ចឺម', 'neay jerm'],
  ['ព្រះនាង ជេនណា', 'ព្រះនាង នរោត្តម ជេនណា', 'នរោត្តម ជេនណា', 'ជេនណា', 'jenna norodom', 'princess jenna'],
];

function cleanText(value) {
  return String(value || '')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .trim();
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isSpecialCollectionPlaylist(playlist) {
  const low = cleanText(playlist?.name).toLowerCase();
  return SPECIAL_PLAYLIST_KEYWORDS.some((kw) => low.includes(kw.toLowerCase()));
}

export function isKhmerNewYearPlaylist(playlist) {
  const low = cleanText(playlist?.name).toLowerCase();
  return (
    low === KHMER_NEW_YEAR_PLAYLIST_NAME ||
    low.includes('ចូលឆ្នាំ') ||
    low.includes('khmer new year')
  );
}

export function isKhmerDancePlaylist(playlist) {
  const low = cleanText(playlist?.name).toLowerCase();
  return (
    low === KHMER_DANCE_PLAYLIST_NAME ||
    low.includes('បទញ៉ាក់') ||
    low.includes('ញ៉ាក់') ||
    low.includes('khmer dance')
  );
}

const KHMER_KANTRUM_REGEX =
  /កន្ទ្រឹម|កន្រ្ទឹម|កន្ទឹ្រម|កន្ត្រឹម|កន្រ្តឹម|កន្តឹ្រម|កន្ទ្រឺម|\bkantrum\b|\bkontrum\b|\bkantreum\b/i;

export function isKhmerKantrumPlaylist(playlist) {
  const low = cleanText(playlist?.name).toLowerCase();
  return (
    low === KHMER_KANTRUM_PLAYLIST_NAME ||
    low.includes('កន្ទ្រឹម') ||
    low.includes('កន្រ្ទឹម') ||
    low.includes('កន្ទឹ្រម') ||
    low.includes('កន្ត្រឹម') ||
    low.includes('កន្រ្តឹម') ||
    low.includes('kantrum') ||
    low.includes('kontrum')
  );
}

export function isKhmerKantrumTrack(track) {
  const title = cleanText(track?.title);
  const album = cleanText(track?.album);
  const effectiveAlbum = /^youtube\s*mp3$/i.test(album) ? '' : album;
  const hay = `${title} ${effectiveAlbum}`.trim();
  if (!hay) return false;
  return KHMER_KANTRUM_REGEX.test(hay);
}

/**
 * Returns true if a track's title/album identifies a Khmer New Year or
 * traditional festive Khmer New Year dance rhythm (Romvong, Saravan, Kantrum, etc.).
 */
export function isKhmerNewYearTrack(track) {
  const title = cleanText(track?.title);
  const album = cleanText(track?.album);
  const effectiveAlbum = /^youtube\s*mp3$/i.test(album) ? '' : album;
  const hay = `${title} ${effectiveAlbum}`.trim();
  if (!hay) return false;
  return KHMER_NEW_YEAR_REGEX.test(hay);
}

/**
 * Returns true if a track's title/album identifies a Khmer Dance / Remix / Club / Bass / ញ៉ាក់ track.
 */
export function isKhmerDanceTrack(track) {
  const title = cleanText(track?.title);
  const album = cleanText(track?.album);
  const effectiveAlbum = /^youtube\s*mp3$/i.test(album) ? '' : album;
  const hay = `${title} ${effectiveAlbum}`.trim();
  if (!hay) return false;
  return KHMER_DANCE_REGEX.test(hay);
}

function getAliasesForPlaylistName(playlistName) {
  const name = cleanText(playlistName);
  const low = name.toLowerCase();
  const group = ARTIST_ALIAS_GROUPS.find((g) => g.some((al) => al.toLowerCase() === low));
  const list = group ? [...group] : [name];
  if (!list.some((al) => al.toLowerCase() === low)) {
    list.unshift(name);
  }
  return list;
}

function matchesArtistName(haystack, playlistName) {
  const rawHay = cleanText(haystack);
  if (!rawHay) return false;
  const aliases = getAliasesForPlaylistName(playlistName);
  const lowName = cleanText(playlistName).toLowerCase();

  // Strip potentially colliding longer artist names before testing short substrings
  let safeHay = rawHay;
  if (lowName === 'ខេម' || lowName === 'khem') {
    safeHay = safeHay.replace(/ខេមរ[ៈះ]\s*សិរីមន្ត|khemarak(\s*sereymun)?/gi, ' ');
  } else if (lowName === 'អ៊ីវ៉ា' || lowName === 'eva') {
    safeHay = safeHay.replace(/លី\s*អ៊ីវ៉ាធីណា|អ៊ីវ៉ាធីណា|ly\s*evatina|evatina/gi, ' ');
  }
  const lowSafe = safeHay.toLowerCase();

  for (const alias of aliases) {
    const al = cleanText(alias).toLowerCase();
    if (!al) continue;
    // Pure ASCII short names (like "step", "eva", "khem", "yuri") require word boundaries
    if (/^[a-z0-9\s]+$/i.test(al)) {
      const rx = new RegExp(`\\b${escapeRegExp(al)}\\b`, 'i');
      if (rx.test(lowSafe)) return true;
    } else if (lowSafe.includes(al)) {
      return true;
    }
  }
  return false;
}

/**
 * Finds all target playlist IDs that `track` should automatically belong to
 * (without duplicating the track record itself):
 *  1. The Khmer New Year playlist (`កម្រងបទចូលឆ្នាំ`) if `isKhmerNewYearTrack(track)`
 *  2. Any matching artist playlists based on `track.artist` or featured credits in `track.title`
 */
export function findAutoTargetPlaylistIds(track, playlists = []) {
  const targetIds = new Set();
  if (!track || !Array.isArray(playlists) || playlists.length === 0) {
    return [];
  }

  // 1. Auto-route Khmer New Year songs into កម្រងបទចូលឆ្នាំ
  if (isKhmerNewYearTrack(track)) {
    const nyPl = playlists.find((p) => isKhmerNewYearPlaylist(p));
    if (nyPl?.id) {
      targetIds.add(nyPl.id);
    }
  }

  // 2. Auto-route Khmer Dance / Remix / ញ៉ាក់ songs into បទញ៉ាក់
  if (isKhmerDanceTrack(track)) {
    const dancePl = playlists.find((p) => isKhmerDancePlaylist(p));
    if (dancePl?.id) {
      targetIds.add(dancePl.id);
    }
  }

  // 2b. Auto-route Kantrum songs into កន្ទ្រឹម
  if (isKhmerKantrumTrack(track)) {
    const kantrumPl = playlists.find((p) => isKhmerKantrumPlaylist(p));
    if (kantrumPl?.id) {
      targetIds.add(kantrumPl.id);
    }
  }

  // 3. Auto-route into matching artist playlist(s)
  const artistField = cleanText(track.artist);
  const titleField = cleanText(track.title);
  // Check artist field + featured credits in title (e.g. "(ft. ខេម)" or "feat. Step")
  const featuredMatch = titleField.match(/(?:\(|\[|\b)(?:ft\.?|feat\.?|featuring)\s*([^)\]]+)/i);
  const artistSearchHaystack = `${artistField} ${featuredMatch ? featuredMatch[1] : ''}`.trim();

  for (const pl of playlists) {
    if (!pl?.id || isSpecialCollectionPlaylist(pl)) continue;
    if (matchesArtistName(artistSearchHaystack, pl.name)) {
      targetIds.add(pl.id);
    }
  }

  return [...targetIds];
}
