create table if not exists public.tracks (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  artist text not null default 'Unknown',
  album text not null default 'YouTube MP3',
  duration integer not null default 0,
  bitrate integer not null default 192,
  size_bytes bigint not null default 0,
  audio_path text,
  cover_path text,
  file_name text,
  cover_file text,
  source_url text,
  video_id text,
  favorite boolean not null default false,
  play_count integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.playlists (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.playlist_tracks (
  playlist_id uuid not null references public.playlists(id) on delete cascade,
  track_id uuid not null references public.tracks(id) on delete cascade,
  position integer not null default 0,
  added_at timestamptz not null default now(),
  primary key (playlist_id, track_id)
);

create index if not exists tracks_created_at_idx on public.tracks (created_at desc);
create index if not exists tracks_video_id_idx on public.tracks (video_id) where video_id is not null;
create index if not exists playlist_tracks_track_id_idx on public.playlist_tracks (track_id);
create index if not exists playlist_tracks_playlist_pos_idx on public.playlist_tracks (playlist_id, position, added_at);

alter table public.tracks enable row level security;
alter table public.playlists enable row level security;
alter table public.playlist_tracks enable row level security;

grant usage on schema public to anon, authenticated, service_role;
grant select on public.tracks, public.playlists, public.playlist_tracks to anon, authenticated;
grant all on public.tracks, public.playlists, public.playlist_tracks to service_role;

drop policy if exists "tracks_public_read" on public.tracks;
create policy "tracks_public_read"
  on public.tracks for select
  to anon, authenticated
  using (true);

drop policy if exists "playlists_public_read" on public.playlists;
create policy "playlists_public_read"
  on public.playlists for select
  to anon, authenticated
  using (true);

drop policy if exists "playlist_tracks_public_read" on public.playlist_tracks;
create policy "playlist_tracks_public_read"
  on public.playlist_tracks for select
  to anon, authenticated
  using (true);

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'music',
  'music',
  true,
  157286400,
  array[
    'audio/mpeg',
    'audio/mp4',
    'audio/wav',
    'audio/ogg',
    'audio/flac',
    'audio/aac',
    'audio/webm',
    'audio/opus',
    'image/jpeg',
    'image/png',
    'image/webp'
  ]
)
on conflict (id) do update
set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "music_bucket_public_read" on storage.objects;
create policy "music_bucket_public_read"
  on storage.objects for select
  to anon, authenticated
  using (bucket_id = 'music');
