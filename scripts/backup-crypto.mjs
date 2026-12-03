#!/usr/bin/env node
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [mode, inputPath, outputPath] = process.argv.slice(2);
const passphrase = process.env.KNCC_BACKUP_PASSPHRASE;
const MAGIC = Buffer.from("KNCCBK01", "ascii");

function fail(message) {
  console.error(message);
  process.exit(1);
}

if (!passphrase || passphrase.length < 20) fail("KNCC_BACKUP_PASSPHRASE must be at least 20 characters.");
if (!['encrypt', 'decrypt'].includes(mode) || !inputPath || !outputPath) {
  fail("Usage: node scripts/backup-crypto.mjs encrypt|decrypt INPUT OUTPUT");
}

const source = readFileSync(inputPath);
if (mode === "encrypt") {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const key = scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(source), cipher.final()]);
  const tag = cipher.getAuthTag();
  writeFileSync(outputPath, Buffer.concat([MAGIC, salt, iv, tag, ciphertext]), { mode: 0o600 });
  console.log(`Encrypted ${source.length} bytes using AES-256-GCM.`);
} else {
  const headerLength = MAGIC.length + 16 + 12 + 16;
  if (source.length < headerLength || !source.subarray(0, MAGIC.length).equals(MAGIC)) {
    fail("Invalid or unsupported KNCC backup file.");
  }
  const salt = source.subarray(8, 24);
  const iv = source.subarray(24, 36);
  const tag = source.subarray(36, 52);
  const ciphertext = source.subarray(52);
  const key = scryptSync(passphrase, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 });
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    writeFileSync(outputPath, plaintext, { mode: 0o600 });
    console.log(`Authenticated and decrypted ${plaintext.length} bytes.`);
  } catch {
    fail("Backup authentication failed. The passphrase is wrong or the file was changed.");
  }
}
