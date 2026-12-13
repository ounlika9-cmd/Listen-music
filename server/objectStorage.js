import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { getExternalStorageConfig } from './config.js';

function sha256Hex(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmacSha256(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function encodeS3Path(objectKey) {
  return objectKey
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function formatAmzDate(date = new Date()) {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

function buildS3TargetUrl(cfg, objectKey) {
  const encodedBucket = encodeURIComponent(cfg.bucket);
  const encodedKey = encodeS3Path(objectKey);
  return `${cfg.endpoint}/${encodedBucket}/${encodedKey}`;
}

function encodeAwsRfc3986(str) {
  return encodeURIComponent(str).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );
}

function buildCanonicalQueryString(searchParams) {
  const entries = [];
  for (const [k, v] of searchParams.entries()) {
    entries.push([encodeAwsRfc3986(k), encodeAwsRfc3986(v)]);
  }
  entries.sort(([aK, aV], [bK, bV]) => (aK === bK ? aV.localeCompare(bV) : aK.localeCompare(bK)));
  return entries.map(([k, v]) => `${k}=${v}`).join('&');
}

function signS3Request({
  method,
  targetUrl,
  body = '',
  extraHeaders = {},
  region,
  accessKeyId,
  secretAccessKey,
}) {
  const parsed = new URL(targetUrl);
  const { amzDate, dateStamp } = formatAmzDate();
  const payloadHash = sha256Hex(body ?? '');

  const baseHeaders = {
    host: parsed.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  for (const [k, v] of Object.entries(extraHeaders)) {
    if (v !== undefined && v !== null && String(v) !== '') {
      baseHeaders[k.toLowerCase()] = String(v).trim();
    }
  }

  const sortedNames = Object.keys(baseHeaders).sort();
  const canonicalHeaders = sortedNames.map((k) => `${k}:${baseHeaders[k]}\n`).join('');
  const signedHeaders = sortedNames.join(';');

  const canonicalUri = parsed.pathname || '/';
  const canonicalQuery = buildCanonicalQueryString(parsed.searchParams);
  const canonicalRequest = [
    method.toUpperCase(),
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');

  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, 's3');
  const kSigning = hmacSha256(kService, 'aws4_request');
  const signature = crypto.createHmac('sha256', kSigning).update(stringToSign).digest('hex');

  return {
    ...baseHeaders,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
}

export function isExternalStorageConfigured() {
  return getExternalStorageConfig().configured;
}

export function extractExternalObjectKey(storedUrlOrPath) {
  if (!storedUrlOrPath || !/^https?:\/\//i.test(storedUrlOrPath)) {
    return null;
  }
  const cfg = getExternalStorageConfig();
  if (!cfg.publicUrl) return null;

  const prefix = `${cfg.publicUrl}/`;
  if (!storedUrlOrPath.startsWith(prefix)) {
    return null;
  }
  const rawRel = storedUrlOrPath.slice(prefix.length).split('?')[0];
  return rawRel
    .split('/')
    .map((seg) => decodeURIComponent(seg))
    .join('/');
}

export async function uploadToExternalStorage(storagePath, filePathOrBuffer, contentType) {
  const cfg = getExternalStorageConfig();
  if (!cfg.configured) {
    throw new Error('External S3/R2/B2 object storage is not fully configured.');
  }

  const body = Buffer.isBuffer(filePathOrBuffer)
    ? filePathOrBuffer
    : await fs.readFile(filePathOrBuffer);

  const targetUrl = buildS3TargetUrl(cfg, storagePath);
  const headers = signS3Request({
    method: 'PUT',
    targetUrl,
    body,
    extraHeaders: {
      'content-type': contentType || 'application/octet-stream',
      'cache-control': 'public, max-age=31536000',
    },
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
  });

  const res = await fetch(targetUrl, {
    method: 'PUT',
    headers,
    body,
    signal: AbortSignal.timeout(120000),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Object storage upload failed (HTTP ${res.status}): ${errText.slice(0, 200)}`);
  }

  return `${cfg.publicUrl}/${encodeS3Path(storagePath)}`;
}

export async function headExternalObject(storagePath) {
  const cfg = getExternalStorageConfig();
  if (!cfg.configured) {
    return { exists: false, status: 0, contentLength: 0 };
  }
  const targetUrl = buildS3TargetUrl(cfg, storagePath);
  const headers = signS3Request({
    method: 'HEAD',
    targetUrl,
    body: '',
    region: cfg.region,
    accessKeyId: cfg.accessKeyId,
    secretAccessKey: cfg.secretAccessKey,
  });
  const res = await fetch(targetUrl, {
    method: 'HEAD',
    headers,
    signal: AbortSignal.timeout(15000),
  });
  return {
    exists: res.ok,
    status: res.status,
    contentLength: Number(res.headers.get('content-length')) || 0,
    contentType: res.headers.get('content-type') || '',
  };
}

export async function verifyExternalStorageConnection() {
  const cfg = getExternalStorageConfig();
  if (!cfg.configured) {
    return {
      ok: false,
      configured: false,
      error:
        'Missing OBJECT_STORAGE_* environment variables (ENDPOINT, BUCKET, ACCESS_KEY_ID, SECRET_ACCESS_KEY, PUBLIC_URL).',
    };
  }

  const probeKey = `_sorasound_probe/${crypto.randomUUID()}.txt`;
  const probePayload = Buffer.from(`sorasound-ok-${Date.now()}`, 'utf8');
  let publicUrl = '';
  let publicReadOk = false;
  let corsOk = false;
  let publicStatus = 0;

  try {
    publicUrl = await uploadToExternalStorage(probeKey, probePayload, 'text/plain; charset=utf-8');

    const getRes = await fetch(publicUrl, {
      method: 'GET',
      headers: { Origin: 'https://sorasound.local' },
      signal: AbortSignal.timeout(20000),
    });
    publicStatus = getRes.status;
    const text = await getRes.text().catch(() => '');
    publicReadOk = getRes.ok && text === probePayload.toString('utf8');
    const allowOrigin = getRes.headers.get('access-control-allow-origin') || '';
    corsOk = allowOrigin === '*' || allowOrigin === 'https://sorasound.local';

    return {
      ok: publicReadOk,
      configured: true,
      provider: cfg.providerLabel,
      bucket: cfg.bucket,
      region: cfg.region,
      endpoint: cfg.endpoint,
      publicUrl: cfg.publicUrl,
      capacityGb: cfg.capacityGb,
      uploadOk: true,
      publicReadOk,
      publicStatus,
      corsOk,
      error: publicReadOk
        ? null
        : `Upload succeeded, but public URL returned HTTP ${publicStatus}. Check OBJECT_STORAGE_PUBLIC_URL and bucket public access.`,
    };
  } catch (err) {
    return {
      ok: false,
      configured: true,
      provider: cfg.providerLabel,
      bucket: cfg.bucket,
      region: cfg.region,
      endpoint: cfg.endpoint,
      publicUrl: cfg.publicUrl,
      capacityGb: cfg.capacityGb,
      uploadOk: Boolean(publicUrl),
      publicReadOk,
      publicStatus,
      corsOk,
      error: err?.message || 'Unknown storage verification error',
    };
  } finally {
    if (publicUrl) {
      await removeFromExternalStorage([publicUrl]).catch(() => {});
    }
  }
}

export async function removeFromExternalStorage(pathsOrUrls) {
  const cfg = getExternalStorageConfig();
  if (!cfg.configured) return;

  const keys = (Array.isArray(pathsOrUrls) ? pathsOrUrls : [pathsOrUrls])
    .map((p) => extractExternalObjectKey(p))
    .filter(Boolean);

  await Promise.all(
    keys.map(async (key) => {
      try {
        const targetUrl = buildS3TargetUrl(cfg, key);
        const headers = signS3Request({
          method: 'DELETE',
          targetUrl,
          region: cfg.region,
          accessKeyId: cfg.accessKeyId,
          secretAccessKey: cfg.secretAccessKey,
        });
        await fetch(targetUrl, {
          method: 'DELETE',
          headers,
          signal: AbortSignal.timeout(15000),
        });
      } catch {
        // Best-effort cleanup
      }
    })
  );
}
