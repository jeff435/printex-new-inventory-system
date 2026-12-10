'use strict';
// Is this server ready to run the API?  npm run check
// (cPanel: "Run JS script" > check). Reads settings, opens the database and tries
// the two folders the app writes to. It changes nothing in the database, sends
// nothing outside apart from that connection, and never prints a password or key.
const fs = require('fs');
const path = require('path');

let failed = false;
const ok = (text) => console.log(`  ok    ${text}`);
const bad = (text, fix) => { failed = true; console.log(`  FAIL  ${text}\n        ${fix}`); };

function writable(label, dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `.check-${process.pid}`);
    fs.writeFileSync(file, 'x');
    fs.unlinkSync(file);
    ok(`${label} can be written to: ${dir}`);
  } catch (e) {
    bad(`${label} cannot be written to: ${dir} (${e.code || e.message})`, `Give the app permission, or set ${label} to another folder.`);
  }
}

async function main() {
  console.log(`Printex API check, Node ${process.versions.node}`);
  if (Number(process.versions.node.split('.')[0]) >= 18) ok('Node version');
  else bad('Node is too old', 'Choose Node 18 or newer in "Setup Node.js App".');

  let settings;
  let db;
  try {
    settings = require('../src/config');
    db = require('../src/db');
    require('../src/server').createApp();
    ok('Packages installed and the app loads');
  } catch (e) {
    bad(`The app does not load: ${e.message.split('\n')[0]}`, 'Run "Run NPM Install" and try again.');
    return;
  }

  for (const name of ['DATABASE_URL', 'JWT_SECRET']) {
    if (settings[name]) ok(`${name} is set`);
    else bad(`${name} is missing`, 'Add it under "Environment variables" (copy the value the current backend uses).');
  }

  if (settings.DATABASE_URL) {
    let where = 'the database';
    try {
      const { host, port } = db.parseDatabaseUrl(settings.DATABASE_URL);
      where = `${host}:${port}`;
      await db.one('SELECT 1 AS one');
      ok(`Connected to the database at ${where}`);
      const table = await db.one("SELECT to_regclass('public.users') AS name");
      if (table.name) ok('The tables are there');
      else bad('The database is empty', 'Check DATABASE_URL points at the live database, not a new one.');
    } catch (e) {
      bad(`Cannot use ${where}: ${e.code || ''} ${e.message}`,
        'If it times out or is refused, ask the host to allow outgoing connections to that address and port.');
    } finally {
      await db.end().catch(() => {});
    }
  }

  writable('MEDIA_DIR', settings.MEDIA_DIR);
  writable('DATA_DIR', settings.DATA_DIR);

  const features = {
    'Photo storage in Cloudflare R2': ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY'],
    'Assistant: Gemini': ['GEMINI_API_KEY'],
    'Assistant: Groq, and the public chat': ['GROQ_API_KEY'],
    'Assistant: xAI Grok': ['XAI_API_KEY'],
    'Web and photo search through Google': ['GOOGLE_SEARCH_API_KEY', 'GOOGLE_SEARCH_CX'],
    'Email': ['RESEND_API_KEY'],
    'Text messages': ['AT_API_KEY'],
    'M-Pesa': ['MPESA_CONSUMER_KEY', 'MPESA_CONSUMER_SECRET', 'MPESA_PASSKEY'],
    'Card payments': ['FLW_SECRET_KEY', 'FLW_WEBHOOK_SECRET'],
  };
  console.log('\nOptional (off until set):');
  for (const [feature, names] of Object.entries(features)) {
    console.log(`  ${names.every((n) => settings[n]) ? 'on ' : 'off'}   ${feature} (${names.join(', ')})`);
  }
}

main().then(() => {
  console.log(failed ? '\nNot ready: fix the FAIL lines above.' : '\nReady.');
  process.exitCode = failed ? 1 : 0;
});
