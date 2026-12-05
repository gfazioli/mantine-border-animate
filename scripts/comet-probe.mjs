#!/usr/bin/env node
/**
 * comet-probe — measures the comet tail (`variant="beam" beamMode="comet"`) on real pixels.
 *
 *   node scripts/comet-probe.mjs                     # working tree against origin/master
 *   node scripts/comet-probe.mjs --base v3.2.2 --out /tmp/comet --only 'straight-white-*'
 *   node scripts/comet-probe.mjs --src /tmp/candidate --base none
 *   node scripts/comet-probe.mjs --perf              # 10 s main-thread trace, 12 running comets
 *   node scripts/comet-probe.mjs --chrome-flag --disable-gpu   # CPU raster instead of the GPU
 *   node scripts/comet-probe.mjs --json /tmp/comet.json        # every measure, for a script
 *
 * `--src` is a folder holding BorderAnimate.tsx and BorderAnimate.module.css (a candidate copied
 * out of the tree); `--only` takes case labels, comma-separated, `*` standing for any run of
 * characters ('corner-xl-*-xs,reverse-*'); `--out` writes before/after contact sheets, one per
 * group in SHEETS. Run it
 * from the repo root after `yarn` (esbuild and the Mantine packages come from node_modules).
 *
 * It bundles a page with esbuild from the component source (`--src`, default package/src; the
 * base is read with `git show <ref>:package/src/...`), renders each case in headless Google Chrome
 * at device scale 2, screenshots it over CDP (Node's own WebSocket, no dependency) and decodes the
 * PNG. Each case is sampled along the ring's own centre line (getPointAtLength), so straight edges
 * and corners are measured the same way, and the joints are read from each rect's computed
 * stroke-dasharray and stroke-dashoffset, so any construction is measured where it puts them.
 *
 * Levels are 0-255: the mean of R, G and B for white on black (opacity x 255), luma
 * (0.2126 R + 0.7152 G + 0.0722 B) for colours. Per case it prints:
 * - bead / dip: at every joint between two plateaus, how far the joint rises above the brighter
 *   plateau or sinks below the darker one, on the centre line (the issue #66 measure). For
 *   colours it is the worst of R, G and B. "norm" repeats it at blur 0 on the profile divided
 *   by an opaque ring's (the draw variant, full): a 1 px stroke on a curve aliases by +-30
 *   levels on its own, and dividing it out leaves what the comet adds;
 * - rise: the largest increase met walking from the head down the tail on the centre line; a
 *   fade never rises, so this catches a bead or a dip wherever it is, joint or not;
 * - peak |L''| and RMS L'': second difference of the profile, 1 device px apart, from just
 *   behind the head to past the tail end, on the centre line and averaged across the stroke
 *   (band). The 3.0 tail was tuned on peak |L''| (35.2 -> 18.7 at blur 0, centre line, sm),
 *   and this reproduces those numbers on the same layouts;
 * - with a base, the change from the base: plateaus (levels), colour at the plateaus (OKLab
 *   distance x 100), painted tail length (px), the head (pixels around it that moved by more
 *   than 8 levels: one MSAA sample flipping is 4) and the light across the stroke at each
 *   plateau (a stack of coincident edges brightens the fringe on a CPU rasteriser).
 *
 * What the GPU and the CPU raster disagree on (the comet is a stack of strokes):
 * - Chrome's GPU raster antialiases with MSAA: two edges at the same place cover the same
 *   samples, so strokes that abut edge to edge leave no seam.
 * - The CPU raster (`--disable-gpu`; also what software-rendered Chrome does) antialiases each
 *   stroke analytically, so edges that abut leave a seam (both strokes cover the edge pixel
 *   half) and edges that coincide add up (the fringe gets brighter). Butt segments that did
 *   not overlap measured peak 35-38 there (seams 16-21 levels deep), against 21-23.5 for the
 *   3.2 round ones: that, not the GPU, is where "butt is worse" came from. Overlapping butt
 *   segments (the #66 fix) leave seams of 2 levels there on a straight edge, 4.3 at worst on
 *   the xl corner, and the head dot adds its fringe to the head segment's over half a width.
 *
 * Traps:
 * - Google Chrome only (`--chrome` to point elsewhere); `--force-color-profile=srgb` keeps the
 *   levels exact. Headless Chrome rasterises like the desktop one but is not the user's browser.
 * - Cases render one at a time at an integer position: a fractional one smears every edge over
 *   two device pixels and the joints read as bumps that are not there.
 * - `pathLength="100"` normalises dashes, not getPointAtLength, which takes real user units.
 * - The base is read from git, so `--base` must name a ref that has the files (origin/master
 *   needs a fetch first).
 * - A blurred plateau carries light from its joints: at the default blur on a corner a bead
 *   raises the plateaus next to it by up to 6 levels, so removing beads moves "Δplateau" there.
 *   Compare those plateaus with the straight case's, where the steps are longer.
 * - `--perf` is noisy (busy time moved 1100-1755 ms between two runs of the same build): run
 *   before and after interleaved, several rounds, and compare the counts before the times.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import * as esbuild from 'esbuild';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

const flag = (name) => process.argv.includes(`--${name}`);

const options = {
  src: path.resolve(arg('src', path.join(repo, 'package/src'))),
  base: arg('base', 'origin/master'),
  out: arg('out', null),
  only: arg('only', null),
  json: arg('json', null),
  chrome: arg('chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
  perf: flag('perf'),
  // Extra Chrome switches, repeatable: --chrome-flag --disable-gpu rasterises on the CPU
  chromeFlags: process.argv.flatMap((a, i) => (a === '--chrome-flag' ? [process.argv[i + 1]] : [])),
};

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const WIDTHS = ['xs', 'sm', 'md', 'lg', 'xl'];

function buildCases() {
  const cases = [];

  // The issue's reproduction: a 560 x 64 box, the comet lying on the straight top edge
  for (const colors of ['white', 'default']) {
    for (const blur of [0, 'default']) {
      for (const width of WIDTHS) {
        cases.push({
          label: `straight-${colors}-blur${blur}-${width}`,
          w: 560,
          h: 64,
          radius: 'md',
          luma: colors !== 'white',
          props: {
            progress: 30,
            borderWidth: width,
            ...(blur === 0 ? { blur: 0 } : {}),
            ...(colors === 'white' ? { colorFrom: 'white', colorTo: 'white' } : {}),
          },
        });
      }
    }
  }

  // The comet lying across the top-right corner of a rounded box
  for (const radius of ['md', 'xl']) {
    for (const blur of [0, 'default']) {
      for (const width of WIDTHS) {
        cases.push({
          label: `corner-${radius}-blur${blur}-${width}`,
          w: 320,
          h: 120,
          radius,
          luma: false,
          props: {
            progress: 45,
            radius,
            borderWidth: width,
            ...(blur === 0 ? { blur: 0 } : {}),
            colorFrom: 'white',
            colorTo: 'white',
          },
        });
      }
    }
  }

  // colorStops on the tail, and a reversed tail
  for (const blur of [0, 'default']) {
    cases.push({
      label: `stops-blur${blur}-md`,
      w: 560,
      h: 64,
      radius: 'md',
      luma: true,
      props: {
        progress: 30,
        borderWidth: 'md',
        ...(blur === 0 ? { blur: 0 } : {}),
        colorStops: [
          { color: 'cyan.4', position: 0 },
          { color: 'grape.6', position: 50 },
          { color: 'orange.6', position: 100 },
        ],
      },
    });
  }

  // The docs' own comet palette
  for (const blur of [0, 'default']) {
    cases.push({
      label: `docsstops-blur${blur}-md`,
      w: 560,
      h: 64,
      radius: 'md',
      luma: true,
      props: {
        progress: 30,
        borderWidth: 'md',
        ...(blur === 0 ? { blur: 0 } : {}),
        colorStops: [
          { color: 'yellow', position: 0 },
          { color: 'red', position: 35 },
          { color: 'grape', position: 70 },
          { color: 'blue', position: 100 },
        ],
      },
    });
  }

  // A palette that bends hard: the colour a nested stack mixes from further down shows most here
  for (const blur of [0, 'default']) {
    cases.push({
      label: `rgbstops-blur${blur}-md`,
      w: 560,
      h: 64,
      radius: 'md',
      luma: true,
      props: {
        progress: 30,
        borderWidth: 'md',
        ...(blur === 0 ? { blur: 0 } : {}),
        colorStops: [
          { color: '#ff0000', position: 0 },
          { color: '#00ff00', position: 50 },
          { color: '#0000ff', position: 100 },
        ],
      },
    });
  }

  cases.push({
    label: 'reverse-white-blur0-md',
    w: 560,
    h: 64,
    radius: 'md',
    luma: false,
    props: { progress: 70, borderWidth: 'md', blur: 0, reverse: true, colorFrom: 'white', colorTo: 'white' },
  });

  for (const c of cases) {
    Object.assign(c.props, { variant: 'beam', beamMode: 'comet', animate: false });
  }

  return options.only ? cases.filter((c) => matchesOnly(c.label, options.only)) : cases;
}

/** Whether a case label matches `--only`: labels, comma-separated, `*` for any run of characters */
function matchesOnly(label, only) {
  return only.split(',').some((pattern) => {
    const parts = pattern.trim().split('*');
    const last = parts.pop();
    let at = 0;
    for (const [i, part] of parts.entries()) {
      const found = i === 0 ? (label.startsWith(part) ? 0 : -1) : label.indexOf(part, at);
      if (found === -1) return false;
      at = found + part.length;
    }
    return parts.length === 0 ? label === last : label.length - last.length >= at && label.endsWith(last);
  });
}

// ---------------------------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------------------------

const ENTRY = (src) => `
import '@mantine/core/styles.css';
import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Box, MantineProvider } from '@mantine/core';
import { BorderAnimate } from ${JSON.stringify(path.join(src, 'BorderAnimate'))};

const w = window as any;
const root = createRoot(document.getElementById('root')!);

w.__show = (c: any) =>
  new Promise((resolve) => {
    flushSync(() =>
      root.render(
        <MantineProvider forceColorScheme="dark">
          <div style={{ position: 'absolute', left: 40, top: 40, display: 'flex', flexDirection: 'column', gap: 40 }}>
            {(c.many ?? [c]).map((one: any, i: number) => (
              <BorderAnimate key={one.label + i} {...one.props}>
                <Box w={one.w} h={one.h} bg="black" style={{ borderRadius: 'var(--mantine-radius-' + one.radius + ')' }} />
              </BorderAnimate>
            ))}
          </div>
        </MantineProvider>
      )
    );
    requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)));
  });

w.__geom = () => {
  const svg = document.querySelector('svg')!;
  const rects = Array.from(svg.querySelectorAll('rect')) as SVGRectElement[];
  const box = svg.getBoundingClientRect();
  const first = rects[0];
  const total = first.getTotalLength();
  const pts: number[] = [];
  for (let s = 0; s <= total; s += 0.5) {
    const p = first.getPointAtLength(s);
    pts.push(p.x, p.y);
  }
  return {
    box: { x: box.x, y: box.y, w: box.width, h: box.height },
    total,
    width: parseFloat(getComputedStyle(first).strokeWidth),
    segs: rects.map((r) => {
      const cs = getComputedStyle(r);
      return { dash: cs.strokeDasharray, offset: cs.strokeDashoffset, opacity: cs.strokeOpacity, color: cs.stroke, cap: cs.strokeLinecap };
    }),
    pts,
  };
};

w.__ready = true;
`;

// Every temporary folder a run makes, removed when it ends
const scratch = [];
const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  scratch.push(dir);
  return dir;
};

function sourceDir(ref) {
  if (ref === 'worktree') return options.src;
  const dir = tempDir('comet-probe-base-');
  for (const file of ['BorderAnimate.tsx', 'BorderAnimate.module.css']) {
    const text = execFileSync('git', ['-C', repo, 'show', `${ref}:package/src/${file}`], {
      maxBuffer: 1 << 26,
    });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

async function buildPage(src) {
  const dir = tempDir('comet-probe-page-');
  await esbuild.build({
    stdin: { contents: ENTRY(src), loader: 'tsx', resolveDir: repo, sourcefile: 'entry.tsx' },
    bundle: true,
    outdir: dir,
    entryNames: 'entry',
    format: 'iife',
    platform: 'browser',
    jsx: 'transform',
    nodePaths: [path.join(repo, 'node_modules')],
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
  });
  fs.writeFileSync(
    path.join(dir, 'index.html'),
    '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="entry.css">' +
      '<style>html,body{margin:0;background:#000}</style></head><body><div id="root"></div>' +
      '<script src="entry.js"></script></body></html>'
  );
  return path.join(dir, 'index.html');
}

// ---------------------------------------------------------------------------------------------
// Chrome over CDP
// ---------------------------------------------------------------------------------------------

async function launchChrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'comet-probe-chrome-'));
  const chrome = spawn(
    options.chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--allow-file-access-from-files',
      ...options.chromeFlags,
      'about:blank',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );

  const wsUrl = await new Promise((resolve, reject) => {
    let buffer = '';
    chrome.stderr.on('data', (chunk) => {
      buffer += chunk;
      const match = buffer.match(/DevTools listening on (ws:\/\/\S+)/);
      if (match) resolve(match[1]);
    });
    chrome.on('exit', (code) => reject(new Error(`Chrome exited (${code}): ${buffer}`)));
  });

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));

  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.addEventListener('message', (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${msg.error.message} ${msg.error.data ?? ''}`));
      else resolve(msg.result);
    } else {
      listeners.forEach((fn) => fn(msg));
    }
  });

  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  const on = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  const close = async () => {
    ws.close();
    const exited = new Promise((resolve) => chrome.once('exit', resolve));
    chrome.kill();
    await exited;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };

  return { page, on, close };
}

async function evaluate(page, expression) {
  const { result, exceptionDetails } = await page('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  });
  if (exceptionDetails) throw new Error(JSON.stringify(exceptionDetails));
  return result.value;
}

async function openPage(chrome, html, viewport) {
  const { page } = chrome;
  await page('Page.enable');
  await page('Runtime.enable');
  await page('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 2,
    mobile: false,
  });
  await page('Page.navigate', { url: `file://${html}` });
  for (let i = 0; i < 200; i += 1) {
    if (await evaluate(page, 'window.__ready === true').catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error('page never became ready');
}

// ---------------------------------------------------------------------------------------------
// PNG
// ---------------------------------------------------------------------------------------------

function decodePng(buffer) {
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buffer.length) {
    const length = buffer.readUInt32BE(pos);
    const type = buffer.toString('ascii', pos + 4, pos + 8);
    const data = buffer.subarray(pos + 8, pos + 8 + length);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
      if (data[8] !== 8) throw new Error('only 8-bit PNGs');
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    pos += 12 + length;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error(`unsupported PNG colour type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const out = Buffer.alloc(width * height * 4);
  const prev = Buffer.alloc(stride);
  const line = Buffer.alloc(stride);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    raw.copy(line, 0, y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x += 1) {
      const a = x >= bpp ? line[x - bpp] : 0;
      const b = prev[x];
      const c = x >= bpp ? prev[x - bpp] : 0;
      let v = line[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      line[x] = v & 255;
    }
    line.copy(prev);
    for (let x = 0; x < width; x += 1) {
      out[(y * width + x) * 4] = line[x * bpp];
      out[(y * width + x) * 4 + 1] = line[x * bpp + 1];
      out[(y * width + x) * 4 + 2] = line[x * bpp + 2];
      out[(y * width + x) * 4 + 3] = bpp === 4 ? line[x * bpp + 3] : 255;
    }
  }
  return { width, height, data: out };
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function encodePng({ width, height, data }) {
  const chunk = (type, body) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, 'ascii');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), body])), 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y += 1) {
    data.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Images stacked vertically, left-aligned, on black */
function stack(images, gap = 16) {
  const width = Math.max(...images.map((i) => i.width));
  const height = images.reduce((sum, i) => sum + i.height, 0) + gap * (images.length - 1);
  const data = Buffer.alloc(width * height * 4);
  for (let p = 3; p < data.length; p += 4) data[p] = 255;
  let top = 0;
  for (const img of images) {
    for (let y = 0; y < img.height; y += 1) {
      img.data.copy(data, ((top + y) * width) * 4, y * img.width * 4, (y + 1) * img.width * 4);
    }
    top += img.height + gap;
  }
  return { width, height, data };
}

// ---------------------------------------------------------------------------------------------
// Measures
// ---------------------------------------------------------------------------------------------

function pixel(img, u, v) {
  // u, v in device px; pixel centres sit at integer + 0.5
  const x = Math.min(Math.max(u - 0.5, 0), img.width - 1.001);
  const y = Math.min(Math.max(v - 0.5, 0), img.height - 1.001);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const rgb = [0, 0, 0];
  for (const [dx, dy, wgt] of [
    [0, 0, (1 - fx) * (1 - fy)],
    [1, 0, fx * (1 - fy)],
    [0, 1, (1 - fx) * fy],
    [1, 1, fx * fy],
  ]) {
    const i = ((y0 + dy) * img.width + x0 + dx) * 4;
    for (let k = 0; k < 3; k += 1) rgb[k] += img.data[i + k] * wgt;
  }
  return rgb;
}

const level = (rgb, luma) =>
  luma ? 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] : (rgb[0] + rgb[1] + rgb[2]) / 3;

function toOklab([r, g, b]) {
  const lin = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const [R, G, B] = [lin(r), lin(g), lin(b)];
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

const parseList = (text) => text.split(/[ ,]+/).filter(Boolean).map(parseFloat);

/** Dash ends of every rect, the head and the tail end, in perimeter percent */
function readDashes(segs, reverse) {
  const BINS = 20000;
  const covered = new Uint8Array(BINS);
  const bounds = [];
  for (const seg of segs) {
    const [on] = parseList(seg.dash);
    const offset = parseFloat(seg.offset) || 0;
    const start = (((-offset % 100) + 100) % 100);
    bounds.push(start, (start + on) % 100);
    for (let b = Math.round((start / 100) * BINS); b < Math.round(((start + on) / 100) * BINS); b += 1) {
      covered[b % BINS] = 1;
    }
  }
  // The largest uncovered run is the empty part of the ring
  let best = { len: -1, start: 0 };
  for (let b = 0; b < BINS; b += 1) {
    if (covered[b] || covered[(b + BINS - 1) % BINS] === 0) continue;
    let len = 0;
    while (len < BINS && !covered[(b + len) % BINS]) len += 1;
    if (len > best.len) best = { len, start: b };
  }
  const frontEnd = (best.start / BINS) * 100; // coverage ends here going forward
  const backEnd = (((best.start + best.len) % BINS) / BINS) * 100;
  const head = reverse ? backEnd : frontEnd;
  const tailEnd = reverse ? frontEnd : backEnd;
  const near = (a, b) => Math.min(Math.abs(a - b), 100 - Math.abs(a - b)) < 0.02;
  const joints = [];
  for (const b of bounds) {
    if (near(b, head) || near(b, tailEnd) || joints.some((j) => near(j, b))) continue;
    joints.push(b);
  }
  return { head, tailEnd, joints };
}

const median = (values) => {
  if (!values.length) return NaN;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

/**
 * Bead and dip at every joint of a profile, against the plateau on either side: the median of
 * the plateau away from both of its joints, or its middle sample when it is too short.
 */
function jointStats(profile, P, edges, pad, colours, from) {
  const plateaus = [];
  for (let j = 0; j < edges.length - 1; j += 1) {
    const a = edges[j];
    const b = edges[j + 1];
    const win = [];
    for (let d = Math.ceil(a + pad); d <= Math.floor(b - pad); d += 1) win.push(P(profile, d));
    const mid = Math.round((a + b) / 2);
    plateaus.push({ d: mid, level: win.length ? median(win) : P(profile, mid), rgb: colours[mid - from] });
  }
  const beads = [];
  const dips = [];
  for (let j = 1; j < edges.length - 1; j += 1) {
    const d0 = edges[j];
    const brighter = Math.max(plateaus[j - 1].level, plateaus[j].level);
    const darker = Math.min(plateaus[j - 1].level, plateaus[j].level);
    let hiV = -Infinity;
    let loV = Infinity;
    for (let d = Math.floor(d0 - pad); d <= Math.ceil(d0 + pad); d += 1) {
      hiV = Math.max(hiV, P(profile, d));
      loV = Math.min(loV, P(profile, d));
    }
    beads.push(Math.max(0, hiV - brighter));
    dips.push(Math.max(0, darker - loV));
  }
  return { beads, dips, plateaus };
}

/** The worst of several profiles' joint stats (a colour case: luma and each channel) */
function worstJoints(list) {
  const pick = (key) => list.map((x) => x[key]);
  const n = list[0].beads.length;
  const beads = Array.from({ length: n }, (_, j) => Math.max(...pick('beads').map((b) => b[j])));
  const dips = Array.from({ length: n }, (_, j) => Math.max(...pick('dips').map((b) => b[j])));
  return {
    joints: n,
    beadMax: Math.max(0, ...beads),
    beadMean: beads.reduce((a, b) => a + b, 0) / (n || 1),
    beadsOver3: beads.filter((b) => b > 3).length,
    dipMax: Math.max(0, ...dips),
    dipsOver3: dips.filter((b) => b > 3).length,
  };
}

function measure(c, geom, img, margin, refImg) {
  const reverse = !!c.props.reverse;
  const { head, tailEnd, joints } = readDashes(geom.segs, reverse);
  const n = geom.pts.length / 2;
  const total = geom.total;
  const wDev = geom.width * 2;
  // distance behind the head, in device px (one sample = 0.5 CSS px = 1 device px)
  const sHead = (head / 100) * total;
  const behind = (p) => {
    const s = (p / 100) * total;
    const d = reverse ? s - sHead : sHead - s;
    return Math.round((((d % total) + total) % total) * 2);
  };
  const tailLen = behind(tailEnd);
  const jointsD = joints.map(behind).sort((a, b) => a - b);
  const from = -Math.ceil(wDev + 8);
  const to = tailLen + Math.ceil(wDev + 8);

  const centre = [];
  const channels = [[], [], []];
  const band = [];
  const integ = [];
  const colours = [];
  const ref = [];
  for (let d = from; d <= to; d += 1) {
    const s = sHead + (reverse ? d / 2 : -d / 2);
    const k = ((Math.round(s * 2) % n) + n) % n;
    const x = geom.pts[2 * k];
    const y = geom.pts[2 * k + 1];
    const kp = (k + 1) % n;
    const km = (k + n - 1) % n;
    let tx = geom.pts[2 * kp] - geom.pts[2 * km];
    let ty = geom.pts[2 * kp + 1] - geom.pts[2 * km + 1];
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const at = (t, from = img) => pixel(from, (x + margin - ty * t) * 2, (y + margin + tx * t) * 2);
    const mid = at(0);
    centre.push(level(mid, c.luma));
    channels.forEach((ch, i) => ch.push(mid[i]));
    colours.push(mid);
    if (refImg) ref.push(level(at(0, refImg), false));
    let sum = 0;
    let count = 0;
    for (let t = -geom.width / 2 + 0.25; t <= geom.width / 2 - 0.25 + 1e-9; t += 0.5) {
      sum += level(at(t), c.luma);
      count += 1;
    }
    band.push(sum / count);
    // Coverage across the whole stroke, edge fringes included, scaled so that an opaque
    // stroke reads 255
    let area = 0;
    for (let t = -geom.width / 2 - 1.5; t <= geom.width / 2 + 1.5 + 1e-9; t += 0.25) {
      area += level(at(t), c.luma) * 0.25;
    }
    integ.push(area / geom.width);
  }
  const P = (arr, d) => arr[d - from];

  // Divided by an opaque ring of the same geometry, a pixel reads the tail's own opacity,
  // whatever share of it the stroke covers: on a curve the centre line of a thin stroke falls
  // between pixels, and that coverage ripples by tens of levels with the pixel grid (blur 0 only)
  const normalise = (arr) => arr.map((v, i) => (ref[i] > 32 ? (255 * v) / ref[i] : v));
  const norm = refImg ? normalise(centre) : null;

  const edges = [0, ...jointsD, tailLen];
  const pad = wDev / 2 + 2;
  const stats = (list) => worstJoints(list.map((pr) => jointStats(pr, P, edges, pad, colours, from)));
  const raw = stats(c.luma ? [centre, ...channels] : [centre]);
  const normal = refImg ? stats(c.luma ? [norm, ...channels.map(normalise)] : [norm]) : null;
  const { plateaus } = jointStats(norm ?? centre, P, edges, pad, colours, from);

  // Largest rise walking from behind the head's cap down the tail: a fade never rises
  let peakD = 0;
  for (let d = from; d <= Math.min(tailLen, from + 3 * wDev + 20); d += 1) {
    if (P(centre, d) > P(centre, peakD)) peakD = d;
  }
  const startD = Math.max(peakD, Math.ceil(wDev / 2) + 3);
  const R = Math.ceil(wDev + 6);
  const riseOf = (arr) => {
    let rise = 0;
    for (let d = startD + 1; d <= to; d += 1) {
      let lowest = Infinity;
      for (let e = Math.max(startD, d - R); e < d; e += 1) lowest = Math.min(lowest, P(arr, e));
      rise = Math.max(rise, P(arr, d) - lowest);
    }
    return rise;
  };

  // Second difference from just behind the head to past the tail end
  const l2 = (arr) => {
    let peak = 0;
    let sq = 0;
    let count = 0;
    for (let d = 3; d <= Math.min(to - 1, tailLen + Math.ceil(wDev / 2) + 4); d += 1) {
      const v = P(arr, d - 1) - 2 * P(arr, d) + P(arr, d + 1);
      peak = Math.max(peak, Math.abs(v));
      sq += v * v;
      count += 1;
    }
    return { peak, rms: Math.sqrt(sq / count) };
  };

  // Tail length as painted: from the first to the last sample above 1.5 levels
  let first = null;
  let last = null;
  for (let d = from; d <= to; d += 1) {
    if (P(centre, d) > 1.5) {
      if (first === null) first = d;
      last = d;
    }
  }

  const headIndex = ((Math.round(sHead * 2) % n) + n) % n;

  return {
    label: c.label,
    width: geom.width,
    total,
    ...raw,
    norm: normal,
    rise: riseOf(centre),
    riseNorm: norm ? riseOf(norm) : NaN,
    riseInteg: riseOf(integ),
    l2Centre: l2(centre),
    l2Band: l2(band),
    headLevel: Math.max(...centre.slice(0, Math.ceil(wDev * 2 + 8))),
    paintedLength: last - first,
    plateaus,
    // Light across the stroke at each plateau, fringes included: a stack of coincident edges
    // brightens the anti-aliased fringe on a CPU rasteriser and the stroke reads wider
    across: plateaus.map((pl) => ({ d: pl.d, v: P(integ, pl.d) })),
    head: { x: geom.pts[2 * headIndex], y: geom.pts[2 * headIndex + 1] },
  };
}

/** Changes from a base measure of the same case */
function compare(base, cand, baseImg, candImg, margin) {
  const n = Math.min(base.plateaus.length, cand.plateaus.length);
  let plateau = 0;
  let colour = 0;
  // Match plateaus by position along the tail, not by index: two constructions may cut it
  // into a different number of plateaus.
  for (const p of cand.plateaus) {
    const q = base.plateaus.reduce((best, x) => (Math.abs(x.d - p.d) < Math.abs(best.d - p.d) ? x : best));
    if (Math.abs(q.d - p.d) > 6) continue;
    plateau = Math.max(plateau, Math.abs(p.level - q.level));
    if (p.level > 8) {
      const [a, b] = [toOklab(p.rgb), toOklab(q.rgb)];
      colour = Math.max(colour, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) * 100);
    }
  }
  // The head: pixels that differ by more than 8 levels within a stroke width and a half of its
  // front point (a few single pixels are MSAA samples flipping at float-rounded dash ends)
  const r = cand.width * 1.5 + 2;
  let head = 0;
  for (let y = Math.floor((cand.head.y - r + margin) * 2); y <= Math.ceil((cand.head.y + r + margin) * 2); y += 1) {
    for (let x = Math.floor((cand.head.x - r + margin) * 2); x <= Math.ceil((cand.head.x + r + margin) * 2); x += 1) {
      if (x < 0 || y < 0 || x >= candImg.width || y >= candImg.height) continue;
      const i = (y * candImg.width + x) * 4;
      let worst = 0;
      for (let k = 0; k < 3; k += 1) worst = Math.max(worst, Math.abs(candImg.data[i + k] - baseImg.data[i + k]));
      if (worst > 8) head += 1;
    }
  }
  let across = 0;
  for (const a of cand.across) {
    const b = base.across.reduce((best, x) => (Math.abs(x.d - a.d) < Math.abs(best.d - a.d) ? x : best));
    if (Math.abs(b.d - a.d) <= 6) across = Math.max(across, Math.abs(a.v - b.v));
  }
  return { plateaus: n, plateau, colour, length: cand.paintedLength - base.paintedLength, head, across };
}

// ---------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------

const MARGIN = 24;

async function renderAll(chrome, html, cases) {
  await openPage(chrome, html, { width: 720, height: 300 });
  const shoot = async (c) => {
    await evaluate(chrome.page, `window.__show(${JSON.stringify(c)})`);
    const geom = await evaluate(chrome.page, 'window.__geom()');
    if (geom.box.x % 1 || geom.box.y % 1) throw new Error(`${c.label}: fractional position`);
    const shot = await chrome.page('Page.captureScreenshot', {
      format: 'png',
      clip: {
        x: geom.box.x - MARGIN,
        y: geom.box.y - MARGIN,
        width: geom.box.w + 2 * MARGIN,
        height: geom.box.h + 2 * MARGIN,
        scale: 1,
      },
    });
    return { geom, img: decodePng(Buffer.from(shot.data, 'base64')) };
  };
  const results = [];
  for (const c of cases) {
    const { geom, img } = await shoot(c);
    // The whole ring drawn opaque white with the same geometry, to divide by (blur 0 only)
    const reference =
      c.props.blur === 0
        ? await shoot({
            ...c,
            props: {
              variant: 'draw',
              progress: 100,
              animate: false,
              blur: 0,
              borderWidth: c.props.borderWidth,
              radius: c.props.radius,
              colorFrom: 'white',
              colorTo: 'white',
            },
          })
        : null;
    results.push({ c, geom, img, m: measure(c, geom, img, MARGIN, reference?.img) });
  }
  return results;
}

const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '-');

function printTable(rows, base) {
  const head = [
    'case',
    'joints',
    'bead max',
    'bead mean',
    'beads>3',
    'dip max',
    'dips>3',
    'bead/dip norm',
    'rise',
    'rise norm',
    'rise ∫',
    "peak|L''| c",
    "peak|L''| band",
    "rms L'' c",
    'head',
  ];
  if (base) head.push('Δplateau', 'ΔE×100', 'Δlength px', 'Δhead px', 'Δacross');
  console.log(`| ${head.join(' | ')} |`);
  console.log(`|${head.map(() => '---').join('|')}|`);
  for (const r of rows) {
    const m = r.m;
    const cells = [
      m.label,
      m.joints,
      f1(m.beadMax),
      f1(m.beadMean),
      `${m.beadsOver3}/${m.joints}`,
      f1(m.dipMax),
      `${m.dipsOver3}/${m.joints}`,
      m.norm ? `${f1(m.norm.beadMax)}/${f1(m.norm.dipMax)}` : '-',
      f1(m.rise),
      f1(m.riseNorm),
      f1(m.riseInteg),
      f1(m.l2Centre.peak),
      f1(m.l2Band.peak),
      f1(m.l2Centre.rms),
      f1(m.headLevel),
    ];
    if (base && r.diff) {
      cells.push(f1(r.diff.plateau), f1(r.diff.colour), r.diff.length, r.diff.head, f1(r.diff.across));
    }
    console.log(`| ${cells.join(' | ')} |`);
  }
}

const SHEETS = {
  'blur0-widths': /^straight-white-blur0-(sm|md|lg)$/,
  'default-blur': /^straight-white-blurdefault-(lg|xl)$/,
  'default-colours': /^straight-default-blur(0|default)-(md|xl)$/,
  corner: /^corner-(md|xl)-blur0-(md|xl)$/,
  'corner-xs': /^corner-(md|xl)-blur0-xs$/,
  'corner-default-blur': /^corner-xl-blurdefault-(lg|xl)$/,
  stops: /^(stops|docsstops|rgbstops)-blur0-/,
};

function writeSheets(rows, tag) {
  if (!options.out) return;
  fs.mkdirSync(options.out, { recursive: true });
  for (const [name, re] of Object.entries(SHEETS)) {
    const imgs = rows.filter((r) => re.test(r.c.label)).map((r) => r.img);
    if (!imgs.length) continue;
    fs.writeFileSync(
      path.join(options.out, `mantine-border-animate-comet-${name}-${tag}.png`),
      encodePng(stack(imgs))
    );
  }
}

async function perf(chrome, html, tag) {
  await openPage(chrome, html, { width: 720, height: 1200 });
  const many = Array.from({ length: 12 }, (_, i) => ({
    label: `perf-${i}`,
    w: 560,
    h: 48,
    radius: 'md',
    props: { variant: 'beam', beamMode: 'comet', borderWidth: 'md', phase: i * 0.37 },
  }));
  await evaluate(chrome.page, `window.__show(${JSON.stringify({ many })})`);
  await new Promise((r) => setTimeout(r, 1000));

  const events = [];
  const off = chrome.on((msg) => {
    if (msg.method === 'Tracing.dataCollected') events.push(...msg.params.value);
  });
  const done = new Promise((resolve) => {
    const stop = chrome.on((msg) => {
      if (msg.method === 'Tracing.tracingComplete') {
        stop();
        resolve();
      }
    });
  });
  await chrome.page('Tracing.start', {
    transferMode: 'ReportEvents',
    traceConfig: {
      includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'],
    },
  });
  await new Promise((r) => setTimeout(r, 10000));
  await chrome.page('Tracing.end');
  await done;
  off();

  const main = events.find(
    (e) => e.name === 'thread_name' && e.args?.name === 'CrRendererMain'
  );
  const onMain = events.filter((e) => main && e.pid === main.pid && e.tid === main.tid && e.ph === 'X');
  const stat = (name) => {
    const list = onMain.filter((e) => e.name === name);
    return { count: list.length, ms: list.reduce((s, e) => s + (e.dur ?? 0), 0) / 1000 };
  };
  const out = {
    tag,
    recalcStyle: stat('UpdateLayoutTree'),
    layout: stat('Layout'),
    prePaint: stat('PrePaint'),
    paint: stat('Paint'),
    runTask: stat('RunTask'),
  };
  console.log(
    `${tag}: style recalc ${out.recalcStyle.count} (${out.recalcStyle.ms.toFixed(0)} ms), ` +
      `layout ${out.layout.count} (${out.layout.ms.toFixed(0)} ms), ` +
      `pre-paint ${out.prePaint.count} (${out.prePaint.ms.toFixed(0)} ms), ` +
      `paint ${out.paint.count} (${out.paint.ms.toFixed(0)} ms), ` +
      `main thread busy ${out.runTask.ms.toFixed(0)} ms in 10 s`
  );
  return out;
}

async function main() {
  const cases = buildCases();
  const targets = [];
  if (options.base !== 'none') targets.push({ tag: 'before', src: sourceDir(options.base) });
  targets.push({ tag: 'after', src: sourceDir('worktree') });

  const chrome = await launchChrome();
  try {
    const runs = {};
    for (const t of targets) {
      const html = await buildPage(t.src);
      if (options.perf) {
        runs[t.tag] = await perf(chrome, html, t.tag);
        continue;
      }
      runs[t.tag] = await renderAll(chrome, html, cases);
      writeSheets(runs[t.tag], t.tag);
    }
    if (options.perf) return;

    if (runs.before) {
      console.log(`\n### before (${options.base})\n`);
      printTable(runs.before, false);
    }
    const after = runs.after.map((r, i) => {
      const b = runs.before?.[i];
      return b ? { ...r, diff: compare(b.m, r.m, b.img, r.img, MARGIN) } : r;
    });
    console.log(`\n### after (${options.src})\n`);
    printTable(after, !!runs.before);

    if (options.json) {
      const strip = (rows) => rows?.map((r) => ({ ...r.m, diff: r.diff, segs: r.geom.segs }));
      fs.writeFileSync(options.json, JSON.stringify({ before: strip(runs.before), after: strip(after) }, null, 1));
    }
  } finally {
    await chrome.close();
    for (const dir of scratch) fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
