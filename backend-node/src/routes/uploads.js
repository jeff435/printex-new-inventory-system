'use strict';
// Port of backend/app/uploads/router.py. The photo is checked, shrunk if huge
// and saved again, in pure JavaScript so it installs on any cPanel host.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const settings = require('../config');
const v = require('../validate');
const { AppError, invalid } = require('../errors');
const { putObject } = require('../lib/r2');
const { imageClass } = require('../lib/images');

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const FOLDERS = ['avatars', 'brands', 'categories', 'products'];
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_SIDE = 2000;
const MAX_PIXELS = 90e6; // a tiny file can unpack to gigabytes

const receive = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1, fields: 5, parts: 6 } }).single('file');
const readUpload = (req, res) => new Promise((resolve, reject) => {
  receive(req, res, (err) => {
    if (!err) resolve(req.file);
    else if (err.code === 'LIMIT_FILE_SIZE') reject(invalid('Image must be smaller than 5MB'));
    else reject(invalid('file: Field required'));
  });
});

const pngPixels = (raw) => (raw.length > 24 && raw.readUInt32BE(0) === 0x89504e47 ? raw.readUInt32BE(16) * raw.readUInt32BE(20) : 0);

// Decode, shrink to fit, and encode again in the declared format.
async function process_(raw, mediaType) {
  if (pngPixels(raw) > MAX_PIXELS) throw invalid('File is not a valid image');
  const Image = await imageClass();
  let image;
  try {
    image = await Image.read(raw);
  } catch {
    throw invalid('File is not a valid image');
  }
  if (Math.max(image.width, image.height) > MAX_SIDE) image.scaleToFit({ w: MAX_SIDE, h: MAX_SIDE });
  return image.getBuffer(mediaType, mediaType === 'image/png' ? {} : { quality: 88 });
}

module.exports = (r) => {
  r.post('/uploads/image', 'catalog', async (req, res) => {
    const file = await readUpload(req, res);
    if (!file) throw invalid('file: Field required');
    const { folder } = v.query(req, { folder: v.def(v.str(), 'products') });
    if (!FOLDERS.includes(folder)) throw invalid(`folder must be one of: ${FOLDERS.join(', ')}`);
    const ext = TYPES[file.mimetype];
    if (!ext) throw invalid('Only JPEG, PNG or WEBP images are allowed');
    if (!file.buffer.length) throw invalid('Uploaded file is empty');
    if (file.buffer.length > MAX_BYTES) throw invalid('Image must be smaller than 5MB');

    const data = await process_(file.buffer, file.mimetype);
    const key = `${folder}/${crypto.randomUUID()}.${ext}`;

    // Without cloud storage, keep the photo on this server, served at /media.
    if (!(settings.R2_ACCOUNT_ID && settings.R2_ACCESS_KEY_ID && settings.R2_SECRET_ACCESS_KEY)) {
      const target = path.join(settings.MEDIA_DIR, key);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
      return { url: `/media/${key}`, key };
    }
    try {
      await putObject(settings, key, data, {
        'content-type': file.mimetype, 'cache-control': 'public, max-age=31536000, immutable',
      });
    } catch (e) {
      throw new AppError(502, `Failed to upload image to storage: ${e.message}`, 'UPLOAD_FAILED');
    }
    return { url: `${settings.R2_PUBLIC_URL.replace(/\/+$/, '')}/${key}`, key };
  });
};
