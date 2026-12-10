'use strict';
// Image reading and writing in pure JavaScript (Jimp), with WebP added through
// Google's codec compiled to WebAssembly (@jsquash/webp). Nothing to compile on
// the host. Loaded on first use, to keep start-up quick.
const fs = require('fs');
const path = require('path');

let loading;
async function load() {
  const { createJimp } = require('@jimp/core');
  const { defaultFormats, defaultPlugins } = require('jimp');
  // The codec builds its result with the browser's ImageData, which Node lacks.
  globalThis.ImageData ||= class ImageData {
    constructor(data, width, height) { Object.assign(this, { data, width, height }); }
  };
  const root = path.dirname(require.resolve('@jsquash/webp/package.json'));
  const codec = async (kind) => {
    const factory = (await import(`@jsquash/webp/codec/${kind}/webp_${kind}.js`)).default;
    // Handing over the bytes avoids fetch(), which cannot read local files.
    return factory({ noInitialRun: true, wasmBinary: fs.readFileSync(path.join(root, 'codec', kind, `webp_${kind}.wasm`)) });
  };
  const { defaultOptions } = await import('@jsquash/webp/meta.js');
  let decoder;
  let encoder;
  const webp = () => ({
    mime: 'image/webp',
    hasAlpha: true,
    decode: async (data) => {
      decoder ||= codec('dec');
      const out = (await decoder).decode(data);
      if (!out) throw new Error('Not a WebP image');
      return { data: Buffer.from(out.data), width: out.width, height: out.height };
    },
    encode: async (bitmap, { quality = 100 } = {}) => {
      encoder ||= codec('enc');
      const out = (await encoder).encode(bitmap.data, bitmap.width, bitmap.height, { ...defaultOptions, quality });
      if (!out) throw new Error('WebP encoding failed');
      return Buffer.from(out);
    },
  });
  return createJimp({ formats: [...defaultFormats, webp], plugins: defaultPlugins });
}

// The Jimp class, ready for jpeg, png and webp.
const imageClass = () => { loading ||= load(); return loading; };

module.exports = { imageClass };
