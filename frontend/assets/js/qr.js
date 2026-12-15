/* Minimal QR code generator (byte mode).

   Used to draw a student's ticket as a QR code so the gate can scan it.
   Written here rather than loaded from a CDN or an image service: the fest
   runs on free hosting and a ticket must still render if the network is
   unreliable at the venue.

   Supports versions 1-10 with error-correction level M, which is far more
   than a ticket ID such as GEU-7K3QX9 needs. */
(function (global) {
  'use strict';

  /* ---------- Galois field tables for Reed-Solomon ---------- */
  const EXP = new Uint8Array(512);
  const LOG = new Uint8Array(256);
  (function buildTables() {
    let x = 1;
    for (let i = 0; i < 255; i += 1) {
      EXP[i] = x;
      LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
  }());

  function mul(a, b) {
    if (a === 0 || b === 0) return 0;
    return EXP[LOG[a] + LOG[b]];
  }

  /* Generator polynomial for `count` error-correction codewords. */
  function rsPolynomial(count) {
    let poly = [1];
    for (let i = 0; i < count; i += 1) {
      const next = new Array(poly.length + 1).fill(0);
      for (let j = 0; j < poly.length; j += 1) {
        next[j] ^= poly[j];
        next[j + 1] ^= mul(poly[j], EXP[i]);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecCount) {
    const gen = rsPolynomial(ecCount);
    const result = new Array(ecCount).fill(0);
    for (const byte of data) {
      const factor = byte ^ result[0];
      result.shift();
      result.push(0);
      for (let i = 0; i < gen.length - 1; i += 1) {
        result[i] ^= mul(gen[i + 1], factor);
      }
    }
    return result;
  }

  /* ---------- version tables (error-correction level M) ----------
     [total codewords, EC codewords per block, blocks in group 1,
      data codewords per block in group 1, blocks in group 2,
      data codewords per block in group 2] */
  const VERSIONS = {
    1: [26, 10, 1, 16, 0, 0],
    2: [44, 16, 1, 28, 0, 0],
    3: [70, 26, 1, 44, 0, 0],
    4: [100, 18, 2, 32, 0, 0],
    5: [134, 24, 2, 43, 0, 0],
    6: [172, 16, 4, 27, 0, 0],
    7: [196, 18, 4, 31, 0, 0],
    8: [242, 22, 2, 38, 2, 39],
    9: [292, 22, 3, 36, 2, 37],
    10: [346, 26, 4, 43, 1, 44]
  };

  /* Centre coordinates of the alignment patterns, by version. */
  const ALIGNMENT = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30],
    6: [6, 34], 7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50]
  };

  /* Pre-computed format information for level M and masks 0-7. */
  const FORMAT_BITS = [
    0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0
  ];

  function dataCapacity(version) {
    const [, ecPerBlock, g1Blocks, g1Words, g2Blocks, g2Words] = VERSIONS[version];
    return g1Blocks * g1Words + g2Blocks * g2Words;
  }

  function encodeData(text, version) {
    const bytes = [];
    for (const ch of unescape(encodeURIComponent(text))) bytes.push(ch.charCodeAt(0));

    const capacity = dataCapacity(version);
    const bits = [];
    const push = (value, length) => {
      for (let i = length - 1; i >= 0; i -= 1) bits.push((value >> i) & 1);
    };

    push(0b0100, 4);                                  // byte mode
    push(bytes.length, version <= 9 ? 8 : 16);        // character count
    for (const b of bytes) push(b, 8);

    /* terminator, then pad to a whole byte */
    const maxBits = capacity * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i += 1) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const words = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
      words.push(byte);
    }
    /* pad bytes alternate 0xEC / 0x11 */
    const PAD = [0xec, 0x11];
    let p = 0;
    while (words.length < capacity) { words.push(PAD[p % 2]); p += 1; }
    return words;
  }

  /* Splits data into blocks, adds EC words and interleaves both. */
  function buildCodewords(words, version) {
    const [, ecPerBlock, g1Blocks, g1Words, g2Blocks, g2Words] = VERSIONS[version];
    const blocks = [];
    let at = 0;
    for (let i = 0; i < g1Blocks; i += 1) { blocks.push(words.slice(at, at + g1Words)); at += g1Words; }
    for (let i = 0; i < g2Blocks; i += 1) { blocks.push(words.slice(at, at + g2Words)); at += g2Words; }

    const ecBlocks = blocks.map(b => rsEncode(b, ecPerBlock));
    const out = [];
    const longest = Math.max(...blocks.map(b => b.length));
    for (let i = 0; i < longest; i += 1) {
      for (const block of blocks) if (i < block.length) out.push(block[i]);
    }
    for (let i = 0; i < ecPerBlock; i += 1) {
      for (const block of ecBlocks) out.push(block[i]);
    }
    return out;
  }

  function buildMatrix(codewords, version, mask) {
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(null));
    const reserved = Array.from({ length: size }, () => new Array(size).fill(false));

    const setFinder = (row, col) => {
      for (let r = -1; r <= 7; r += 1) {
        for (let c = -1; c <= 7; c += 1) {
          const rr = row + r;
          const cc = col + c;
          if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
          const edge = r === -1 || r === 7 || c === -1 || c === 7;
          const ring = (r >= 0 && r <= 6 && (c === 0 || c === 6)) || (c >= 0 && c <= 6 && (r === 0 || r === 6));
          const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          modules[rr][cc] = !edge && (ring || core) ? 1 : 0;
          reserved[rr][cc] = true;
        }
      }
    };
    setFinder(0, 0);
    setFinder(0, size - 7);
    setFinder(size - 7, 0);

    /* timing patterns */
    for (let i = 8; i < size - 8; i += 1) {
      const bit = i % 2 === 0 ? 1 : 0;
      modules[6][i] = bit; reserved[6][i] = true;
      modules[i][6] = bit; reserved[i][6] = true;
    }

    /* alignment patterns */
    const centres = ALIGNMENT[version];
    for (const r of centres) {
      for (const c of centres) {
        if (reserved[r][c]) continue;
        for (let dr = -2; dr <= 2; dr += 1) {
          for (let dc = -2; dc <= 2; dc += 1) {
            const ring = Math.max(Math.abs(dr), Math.abs(dc));
            modules[r + dr][c + dc] = ring === 1 ? 0 : 1;
            reserved[r + dr][c + dc] = true;
          }
        }
      }
    }

    /* dark module and reserved format areas */
    modules[size - 8][8] = 1;
    reserved[size - 8][8] = true;
    for (let i = 0; i < 9; i += 1) {
      if (!reserved[8][i]) { modules[8][i] = 0; reserved[8][i] = true; }
      if (!reserved[i][8]) { modules[i][8] = 0; reserved[i][8] = true; }
    }
    for (let i = 0; i < 8; i += 1) {
      if (!reserved[8][size - 1 - i]) { modules[8][size - 1 - i] = 0; reserved[8][size - 1 - i] = true; }
      if (!reserved[size - 1 - i][8]) { modules[size - 1 - i][8] = 0; reserved[size - 1 - i][8] = true; }
    }

    /* version information (version 7 and up) */
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i += 1) {
        const bit = (bits >> i) & 1;
        const a = Math.floor(i / 3);
        const b = i % 3;
        modules[size - 11 + b][a] = bit; reserved[size - 11 + b][a] = true;
        modules[a][size - 11 + b] = bit; reserved[a][size - 11 + b] = true;
      }
    }

    /* data, laid out in a zig-zag from the bottom right */
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
    ][mask];

    let bitIndex = 0;
    const totalBits = codewords.length * 8;
    let upward = true;
    for (let right = size - 1; right > 0; right -= 2) {
      if (right === 6) right = 5; // skip the vertical timing column
      for (let step = 0; step < size; step += 1) {
        const row = upward ? size - 1 - step : step;
        for (const col of [right, right - 1]) {
          if (reserved[row][col]) continue;
          let bit = 0;
          if (bitIndex < totalBits) {
            bit = (codewords[bitIndex >> 3] >> (7 - (bitIndex & 7))) & 1;
            bitIndex += 1;
          }
          modules[row][col] = maskFn(row, col) ? bit ^ 1 : bit;
        }
      }
      upward = !upward;
    }

    /* Format information, written most-significant bit first. Each bit goes
       in two places so the format survives damage to one corner. */
    const format = FORMAT_BITS[mask];
    const firstCopy = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    const secondCopy = [
      [size - 1, 8], [size - 2, 8], [size - 3, 8], [size - 4, 8],
      [size - 5, 8], [size - 6, 8], [size - 7, 8],
      [8, size - 8], [8, size - 7], [8, size - 6], [8, size - 5],
      [8, size - 4], [8, size - 3], [8, size - 2], [8, size - 1]
    ];
    for (let i = 0; i < 15; i += 1) {
      const bit = (format >> (14 - i)) & 1;
      modules[firstCopy[i][0]][firstCopy[i][1]] = bit;
      modules[secondCopy[i][0]][secondCopy[i][1]] = bit;
    }

    return modules;
  }

  /** Returns the QR matrix for `text` as an array of rows of 0/1. */
  function encode(text, options) {
    const opts = options || {};
    const str = String(text == null ? '' : text);
    let version = Number(opts.version) || 0;
    if (!version) {
      const byteLength = unescape(encodeURIComponent(str)).length;
      for (let v = 1; v <= 10; v += 1) {
        const header = 4 + (v <= 9 ? 8 : 16);
        if (dataCapacity(v) * 8 >= header + byteLength * 8) { version = v; break; }
      }
      if (!version) throw new Error('Text is too long for this QR encoder.');
    }
    const mask = opts.mask === undefined ? 0 : Number(opts.mask);
    const words = encodeData(str, version);
    return buildMatrix(buildCodewords(words, version), version, mask);
  }

  /** Draws the matrix into a <canvas>, sized to fill it. */
  function draw(canvas, text, options) {
    const opts = options || {};
    const modules = encode(text, opts);
    const size = modules.length;
    const quiet = opts.quiet === undefined ? 4 : Number(opts.quiet);
    const scale = Math.max(1, Math.floor((Number(opts.size) || 240) / (size + quiet * 2)));
    const pixels = (size + quiet * 2) * scale;

    canvas.width = pixels;
    canvas.height = pixels;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = opts.background || '#ffffff';
    ctx.fillRect(0, 0, pixels, pixels);
    ctx.fillStyle = opts.foreground || '#000000';
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (modules[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    return canvas;
  }

  const QR = { encode, draw };
  if (typeof module !== 'undefined' && module.exports) module.exports = QR;
  global.QR = QR;
}(typeof window !== 'undefined' ? window : globalThis));
