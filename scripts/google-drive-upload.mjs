#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import { resolve, basename } from 'node:path';

const ROOT = process.cwd();
const UPLOAD_CHUNK_SIZE = 8 * 1024 * 1024; // multiple of Drive's 256 KiB requirement
const FOLDER_NAME = 'KNCC Secure Backups';
const APP_PROPERTY_KEY = 'kncc_backup_app';
const APP_PROPERTY_VALUE = 'kncc-rfid-attendance';

function parseEnv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    values[match[1]] = value;
  }
  return values;
}

async function loadLocalConfig() {
  for (const filename of ['.env.local', '.env.backup.local']) {
    try {
      const values = parseEnv(await readFile(resolve(ROOT, filename), 'utf8'));
      for (const [key, value] of Object.entries(values)) process.env[key] ??= value;
    } catch { /* optional environment file */ }
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function fileDigest(filePath, algorithm) {
  const hash = createHash(algorithm);
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function readJson(response, context) {
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch { data = { raw }; }
  if (!response.ok) {
    const detail = data?.error?.message || data?.error_description || data?.raw || response.statusText;
    throw new Error(`${context} failed (HTTP ${response.status}): ${detail}`);
  }
  return data;
}

async function getAccessToken() {
  const { GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN } = process.env;
  assert(GOOGLE_OAUTH_CLIENT_ID && GOOGLE_OAUTH_CLIENT_SECRET && GOOGLE_OAUTH_REFRESH_TOKEN,
    'Missing Google OAuth credentials. Configure .env.backup.local with the Google Drive authorization helper.');
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: GOOGLE_OAUTH_CLIENT_ID,
      client_secret: GOOGLE_OAUTH_CLIENT_SECRET,
      refresh_token: GOOGLE_OAUTH_REFRESH_TOKEN,
      grant_type: 'refresh_token',
    }),
  });
  const data = await readJson(response, 'Google OAuth token refresh');
  assert(data.access_token, 'Google did not return an access token.');
  return data.access_token;
}

async function driveJson(accessToken, url, options = {}, context = 'Google Drive API') {
  const response = await fetch(url, {
    ...options,
    headers: { Authorization: `Bearer ${accessToken}`, ...(options.headers || {}) },
  });
  return readJson(response, context);
}

async function getBackupFolder(accessToken) {
  const configuredId = process.env.GOOGLE_DRIVE_FOLDER_ID?.trim();
  if (configuredId) {
    const encoded = encodeURIComponent(configuredId);
    const folder = await driveJson(accessToken,
      `https://www.googleapis.com/drive/v3/files/${encoded}?fields=id,name,mimeType,trashed`, {}, 'Google Drive folder lookup');
    assert(folder.mimeType === 'application/vnd.google-apps.folder' && !folder.trashed,
      'GOOGLE_DRIVE_FOLDER_ID is not an accessible, active Google Drive folder.');
    return folder.id;
  }

  const query = `name='${FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false and appProperties has { key='${APP_PROPERTY_KEY}' and value='${APP_PROPERTY_VALUE}' }`;
  const searchUrl = new URL('https://www.googleapis.com/drive/v3/files');
  searchUrl.search = new URLSearchParams({ q: query, spaces: 'drive', pageSize: '100', fields: 'files(id,name,mimeType)' }).toString();
  const result = await driveJson(accessToken, searchUrl, {}, 'Google Drive backup folder search');
  if (result.files?.length) return result.files[0].id;

  const created = await driveJson(accessToken, 'https://www.googleapis.com/drive/v3/files?fields=id,name,mimeType', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder',
      description: 'Private encrypted KNCC PostgreSQL application-schema backups.',
      appProperties: { [APP_PROPERTY_KEY]: APP_PROPERTY_VALUE },
    }),
  }, 'Google Drive backup folder creation');
  assert(created.id, 'Google Drive did not return a backup folder ID.');
  return created.id;
}

async function uploadResumable(accessToken, filePath, folderId, mimeType = 'application/octet-stream') {
  const fileStat = await stat(filePath);
  assert(fileStat.isFile() && fileStat.size > 0, `Backup file is missing or empty: ${filePath}`);
  const fileName = basename(filePath);
  const initResponse = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,name,size,md5Checksum,createdTime', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Type': mimeType,
      'X-Upload-Content-Length': String(fileStat.size),
    },
    body: JSON.stringify({
      name: fileName,
      mimeType,
      parents: [folderId],
      description: 'Encrypted KNCC application database backup. AES-256-GCM protected.',
      appProperties: { [APP_PROPERTY_KEY]: APP_PROPERTY_VALUE },
    }),
  });
  if (!initResponse.ok) await readJson(initResponse, `Google Drive upload session for ${fileName}`);
  const sessionUrl = initResponse.headers.get('location');
  assert(sessionUrl, `Google Drive did not return a resumable upload URL for ${fileName}.`);

  const fileHandle = await open(filePath, 'r');
  let offset = 0;
  let finalMetadata = null;
  let noProgressResponses = 0;
  try {
    while (offset < fileStat.size) {
      const length = Math.min(UPLOAD_CHUNK_SIZE, fileStat.size - offset);
      const chunk = Buffer.allocUnsafe(length);
      const { bytesRead } = await fileHandle.read(chunk, 0, length, offset);
      assert(bytesRead === length, `Could not read complete upload chunk for ${fileName}.`);
      const end = offset + length - 1;
      let attempt = 0;
      while (true) {
        const response = await fetch(sessionUrl, {
          method: 'PUT',
          redirect: 'manual',
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Length': String(length),
            'Content-Range': `bytes ${offset}-${end}/${fileStat.size}`,
          },
          body: chunk,
        });

        if (response.status === 308) {
          const range = response.headers.get('range');
          const acknowledgedEnd = range ? Number(range.match(/-(\d+)$/)?.[1]) : -1;
          const nextOffset = Number.isFinite(acknowledgedEnd) && acknowledgedEnd >= 0 ? acknowledgedEnd + 1 : 0;
          if (nextOffset <= offset) {
            noProgressResponses += 1;
            if (noProgressResponses > 5) throw new Error(`Google Drive upload made no progress for ${fileName}.`);
          } else {
            noProgressResponses = 0;
          }
          offset = nextOffset;
          break;
        }
        if (response.ok) {
          finalMetadata = await readJson(response, `Google Drive final upload for ${fileName}`);
          offset = fileStat.size;
          break;
        }
        if ((response.status === 429 || response.status >= 500) && attempt < 5) {
          attempt += 1;
          await new Promise((resolveDelay) => setTimeout(resolveDelay, Math.min(1000 * (2 ** attempt), 15000)));
          continue;
        }
        await readJson(response, `Google Drive upload for ${fileName}`);
      }
    }
  } finally {
    await fileHandle.close();
  }

  assert(finalMetadata?.id, `Google Drive upload did not complete for ${fileName}.`);
  const localMd5 = await fileDigest(filePath, 'md5');
  assert(Number(finalMetadata.size) === fileStat.size, `Uploaded size verification failed for ${fileName}.`);
  if (finalMetadata.md5Checksum) assert(finalMetadata.md5Checksum === localMd5, `Google Drive MD5 verification failed for ${fileName}.`);
  return { ...finalMetadata, localSize: fileStat.size, localMd5 };
}

async function listFolderFiles(accessToken, folderId) {
  const all = [];
  let pageToken;
  do {
    const url = new URL('https://www.googleapis.com/drive/v3/files');
    url.search = new URLSearchParams({
      q: `'${folderId}' in parents and trashed=false`,
      spaces: 'drive',
      pageSize: '1000',
      orderBy: 'createdTime desc',
      fields: 'nextPageToken,files(id,name,createdTime,appProperties)',
      ...(pageToken ? { pageToken } : {}),
    }).toString();
    const result = await driveJson(accessToken, url, {}, 'Google Drive backup listing');
    all.push(...(result.files || []));
    pageToken = result.nextPageToken;
  } while (pageToken);
  return all;
}

async function applyRemoteRetention(accessToken, folderId) {
  const retentionDays = Number(process.env.KNCC_BACKUP_RETENTION_DAYS || 30);
  assert(Number.isInteger(retentionDays) && retentionDays >= 1, 'KNCC_BACKUP_RETENTION_DAYS must be an integer of at least 1.');
  const files = await listFolderFiles(accessToken, folderId);
  const groups = new Map();
  for (const file of files) {
    const match = file.name?.match(/^(kncc-public-\d{8}T\d{6}Z\.dump\.enc)(\.sha256)?$/);
    if (!match) continue;
    const group = groups.get(match[1]) || { name: match[1], createdTime: file.createdTime, ids: [] };
    group.createdTime = group.createdTime && file.createdTime ? (group.createdTime > file.createdTime ? group.createdTime : file.createdTime) : (group.createdTime || file.createdTime);
    group.ids.push(file.id);
    groups.set(match[1], group);
  }
  const ordered = [...groups.values()].sort((a, b) => new Date(b.createdTime || 0) - new Date(a.createdTime || 0));
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const candidates = ordered.filter((group, index) => index >= 3 && new Date(group.createdTime || 0).getTime() < cutoff);
  for (const group of candidates) {
    for (const id of group.ids) {
      const response = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      if (response.status !== 204 && !response.ok) await readJson(response, 'Google Drive retention cleanup');
    }
    console.log(`Removed expired remote backup set: ${group.name}`);
  }
}

async function main() {
  await loadLocalConfig();
  const [backupArg, checksumArg] = process.argv.slice(2);
  assert(backupArg, 'Usage: node scripts/google-drive-upload.mjs BACKUP.dump.enc BACKUP.dump.enc.sha256');
  const backupPath = resolve(ROOT, backupArg);
  const checksumPath = resolve(ROOT, checksumArg || `${backupArg}.sha256`);
  const [backupStat] = await Promise.all([stat(backupPath), stat(checksumPath)]);
  assert(backupStat.size > 0, 'Encrypted backup is empty.');
  const checksumText = await readFile(checksumPath, 'utf8');
  const expectedSha256 = checksumText.trim().split(/\s+/)[0];
  const actualSha256 = await fileDigest(backupPath, 'sha256');
  assert(/^[a-f0-9]{64}$/i.test(expectedSha256) && expectedSha256.toLowerCase() === actualSha256,
    'Local SHA-256 sidecar does not match the encrypted backup; refusing upload.');

  const accessToken = await getAccessToken();
  const folderId = await getBackupFolder(accessToken);
  console.log(`Uploading encrypted backup (${backupStat.size.toLocaleString()} bytes) to private Google Drive folder...`);
  const backupMetadata = await uploadResumable(accessToken, backupPath, folderId);
  const checksumMetadata = await uploadResumable(accessToken, checksumPath, folderId, 'text/plain');
  console.log(`Verified encrypted backup: ${backupMetadata.name} (Drive ID ${backupMetadata.id})`);
  console.log(`Verified checksum: ${checksumMetadata.name}`);
  await applyRemoteRetention(accessToken, folderId);
  console.log('Google Drive backup completed successfully. Files remain private to the connected Google account.');
}

main().catch((error) => {
  console.error(`Google Drive backup failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
