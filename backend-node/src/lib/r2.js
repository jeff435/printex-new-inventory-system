'use strict';
// Upload to Cloudflare R2 (S3-compatible) with a hand-made AWS v4 signature,
// so no large SDK is needed.
const crypto = require('crypto');

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();

// The signed headers for a PUT of `body` to https://<host><path>.
function signPut({ host, path, body, headers, accessKey, secretKey, region = 'auto', now = new Date() }) {
  const amzDate = now.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const payload = sha256(body);
  const all = { ...headers, host, 'x-amz-content-sha256': payload, 'x-amz-date': amzDate };
  const names = Object.keys(all).map((k) => k.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const signedHeaders = names.join(';');
  const canonical = ['PUT', path, '', ...names.map((n) => `${n}:${lower[n]}`), '', signedHeaders, payload].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = ['s3', 'aws4_request'].reduce(hmac, hmac(hmac(`AWS4${secretKey}`, day), region));
  const signature = hmac(key, toSign).toString('hex');
  delete lower.host; // fetch sets it
  lower.authorization = `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return lower;
}

async function putObject(settings, key, body, headers) {
  const host = `${settings.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`;
  const path = `/${settings.R2_BUCKET_NAME}/${key.split('/').map(encodeURIComponent).join('/')}`;
  const signed = signPut({
    host, path, body, headers, accessKey: settings.R2_ACCESS_KEY_ID, secretKey: settings.R2_SECRET_ACCESS_KEY,
  });
  const res = await fetch(`https://${host}${path}`, { method: 'PUT', headers: signed, body });
  if (!res.ok) throw new Error(`storage answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

module.exports = { putObject, signPut };
