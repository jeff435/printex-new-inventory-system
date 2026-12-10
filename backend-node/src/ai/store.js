'use strict';
// Short-lived values: chat sessions, the chat rate limit, photo search results.
// The Python API keeps these in Redis. cPanel has none, so each value is a small
// file, shared by every process of the app and kept across restarts.
const fs = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const settings = require('../config');

const LONGEST = 3600 * 1000; // nothing is kept longer than this
const fileFor = (key) => path.join(settings.DATA_DIR, `${crypto.createHash('sha256').update(key).digest('hex')}.json`);

async function get(key) {
  try {
    const { expires, value } = JSON.parse(await fs.readFile(fileFor(key), 'utf8'));
    return expires > Date.now() ? value : null;
  } catch (e) {
    if (e.code === 'ENOENT' || e instanceof SyntaxError) return null;
    throw e;
  }
}

// Delete expired files now and then, so conversations do not stay on disk.
let swept = 0;
async function sweep() {
  if (Date.now() - swept < 10 * 60 * 1000) return;
  swept = Date.now();
  try {
    for (const name of await fs.readdir(settings.DATA_DIR)) {
      const file = path.join(settings.DATA_DIR, name);
      const { mtimeMs } = await fs.stat(file);
      if (Date.now() - mtimeMs > LONGEST) await fs.unlink(file);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('Could not tidy old sessions:', e.message);
  }
}

async function set(key, value, ttlSeconds) {
  await fs.mkdir(settings.DATA_DIR, { recursive: true, mode: 0o700 });
  const target = fileFor(key);
  const temp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const text = JSON.stringify({ expires: Date.now() + ttlSeconds * 1000, value });
  await fs.writeFile(temp, text, { mode: 0o600 });
  try {
    await fs.rename(temp, target); // replaces the old value in one step
  } catch (e) {
    // Windows refuses while another process has the file open.
    if (e.code !== 'EPERM' && e.code !== 'EACCES') throw e;
    await fs.writeFile(target, text, { mode: 0o600 });
    await fs.unlink(temp);
  }
  await sweep();
}

module.exports = { get, set };
