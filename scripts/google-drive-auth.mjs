#!/usr/bin/env node
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const ROOT = process.cwd();
const CONFIG_PATH = resolve(ROOT, '.env.backup.local');
const REDIRECT_URI = 'http://localhost:53682/oauth2callback';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';

function parseEnv(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    let value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1).replace(/\\(["\\])/g, '$1');
    } else if (value.startsWith("'") && value.endsWith("'")) {
      value = value.slice(1, -1).replace(/'\\''/g, "'");
    }
    values[match[1]] = value;
  }
  return values;
}

let existing = '';
try { existing = await readFile(CONFIG_PATH, 'utf8'); } catch { /* first-time setup */ }
const config = parseEnv(existing);
const clientId = process.env.GOOGLE_OAUTH_CLIENT_ID || config.GOOGLE_OAUTH_CLIENT_ID;
const clientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET || config.GOOGLE_OAUTH_CLIENT_SECRET;

if (!clientId || !clientSecret) {
  console.error('Set GOOGLE_OAUTH_CLIENT_ID and GOOGLE_OAUTH_CLIENT_SECRET in .env.backup.local first.');
  console.error('Copy .env.backup.example to .env.backup.local and fill in the Google OAuth client values.');
  process.exit(1);
}

const state = randomBytes(24).toString('hex');
const authorizationUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
authorizationUrl.search = new URLSearchParams({
  client_id: clientId,
  redirect_uri: REDIRECT_URI,
  response_type: 'code',
  scope: SCOPE,
  access_type: 'offline',
  prompt: 'consent',
  state,
  include_granted_scopes: 'true',
}).toString();

const server = createServer(async (request, response) => {
  const callbackUrl = new URL(request.url || '/', REDIRECT_URI);
  if (callbackUrl.pathname !== '/oauth2callback') {
    response.writeHead(404).end('Not found');
    return;
  }
  if (callbackUrl.searchParams.get('state') !== state) {
    response.writeHead(400).end('Invalid OAuth state. Close this page and retry.');
    server.close();
    process.exitCode = 1;
    return;
  }
  const error = callbackUrl.searchParams.get('error');
  const code = callbackUrl.searchParams.get('code');
  if (error || !code) {
    response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(`Google authorization was not completed: ${error || 'missing authorization code'}. You may close this tab.`);
    console.error(`Google authorization failed: ${error || 'missing authorization code'}`);
    server.close();
    process.exitCode = 1;
    return;
  }

  try {
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: REDIRECT_URI,
        grant_type: 'authorization_code',
      }),
    });
    const tokenData = await tokenResponse.json();
    if (!tokenResponse.ok) throw new Error(tokenData.error_description || tokenData.error || `HTTP ${tokenResponse.status}`);
    if (!tokenData.refresh_token) {
      throw new Error('Google did not return a refresh token. Revoke the previous app grant in your Google Account and run this authorization again.');
    }

    config.GOOGLE_OAUTH_CLIENT_ID = clientId;
    config.GOOGLE_OAUTH_CLIENT_SECRET = clientSecret;
    config.GOOGLE_OAUTH_REFRESH_TOKEN = tokenData.refresh_token;
    const shellQuote = (value) => `'${String(value).replace(/'/g, "'\\''")}'`;
    const output = [
      '# KNCC Google Drive backup credentials. Keep this file private.',
      '# This file is ignored by Git (.env*.local).',
      ...Object.entries(config).map(([key, value]) => `${key}=${shellQuote(value)}`),
      '',
    ].join('\n');
    await writeFile(CONFIG_PATH, output, { mode: 0o600 });
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    response.end('<h2>KNCC Google Drive authorization completed.</h2><p>The refresh token was saved in the local .env.backup.local file. You may close this window.</p>');
    console.log('Google Drive authorization successful. Refresh token saved to .env.backup.local.');
  } catch (error) {
    response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end(`Authorization failed: ${error instanceof Error ? error.message : 'Unknown error'}`);
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  } finally {
    server.close();
  }
});

server.listen(53682, '127.0.0.1', () => {
  console.log('\nOpen this URL in your browser and sign in to the Google account that should own KNCC backups:\n');
  console.log(authorizationUrl.toString());
  console.log('\nWaiting for Google OAuth callback on http://localhost:53682 ...');
});
