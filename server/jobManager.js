import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { addTrack, updateTrack } from './libraryStore.js';
import { findLyricsForTrack } from './lyricsService.js';
import { notifyNewTracks } from './pushService.js';
import { convertYouTubeToMp3 } from './youtubeService.js';

class ConversionJobManager {
  constructor() {
    this.jobs = new Map();
    this.emitter = new EventEmitter();
  }

  startJob({ url, title, artist, duration, thumbnail, bitrate }) {
    const id = crypto.randomUUID();
    const controller = new AbortController();

    const job = {
      id,
      url,
      status: 'queued',
      stage: 'queued',
      percent: 0,
      message: 'Queued...',
      track: null,
      error: null,
      createdAt: new Date().toISOString(),
      controller,
    };

    this.jobs.set(id, job);
    this.#pruneOldJobs();

    // Run asynchronously so the POST returns jobId immediately
    (async () => {
      try {
        job.status = 'running';
        const track = await convertYouTubeToMp3({
          url,
          title,
          artist,
          duration,
          thumbnail,
          bitrate,
          signal: controller.signal,
          onProgress: (progress) => {
            job.stage = progress.stage;
            job.percent = progress.percent;
            job.message = progress.message;
            this.#emitUpdate(job);
          },
        });

        const saved = await addTrack(track);
        job.status = 'completed';
        job.stage = 'completed';
        job.percent = 100;
        job.message = 'Conversion completed';
        job.track = saved;
        this.#emitUpdate(job);

        // Notify subscribed listener devices & enrich lyrics in background
        notifyNewTracks([saved]).catch(() => {});
        this.#attachLyricsInBackground(saved);
      } catch (err) {
        job.status = 'failed';
        job.stage = 'failed';
        job.error = err.message || 'Conversion failed';
        job.message = job.error;
        this.#emitUpdate(job);
      }
    })();

    return this.getPublicJob(id);
  }

  #attachLyricsInBackground(track) {
    if (!track?.id) return;
    (async () => {
      try {
        const { lyrics } = await findLyricsForTrack(track);
        if (lyrics) {
          await updateTrack(track.id, { lyrics });
        }
      } catch {
        // Lyrics lookup is best-effort background enrichment
      }
    })();
  }

  getPublicJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;
    const { controller: _controller, ...publicFields } = job;
    return publicFields;
  }

  cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    if (job.status === 'running' || job.status === 'queued') {
      job.controller.abort();
      return true;
    }
    return false;
  }

  subscribe(id, listener) {
    const eventName = `job:${id}`;
    this.emitter.on(eventName, listener);
    return () => this.emitter.off(eventName, listener);
  }

  #emitUpdate(job) {
    const { controller: _controller, ...publicFields } = job;
    this.emitter.emit(`job:${job.id}`, publicFields);
  }

  #pruneOldJobs() {
    if (this.jobs.size <= 30) return;
    const entries = [...this.jobs.entries()];
    for (const [id, job] of entries.slice(0, entries.length - 30)) {
      if (job.status === 'completed' || job.status === 'failed') {
        this.jobs.delete(id);
      }
    }
  }
}

export const jobManager = new ConversionJobManager();
