#!/usr/bin/env node
// Per-frame face-overlap QA for speaker-sandwich compositions.
//
// Install in this skill folder or in your project:
//   npm i puppeteer-core     (uses an installed Chrome/Chromium)
//   npm i puppeteer          (also downloads its own browser)
//
// Usage:
//   node scripts/face_overlap_check.mjs --url http://localhost:8000/index.html \
//       --faces face-track.json --out face-overlap.json [--fps 30] [--duration 8] [--chrome /path/to/chrome]
//
// Input: {fps, width, height, duration, frames:[{t, head, face, eyes, mouth, chin}]}
// Boxes: {x, y, w, h} in source-video pixels.
// Chrome lookup: --chrome, CHROME_PATH, common installation paths, bundled Puppeteer browser.
// Exit codes: 0 = pass, 1 = QA failure, 2 = usage or runtime error.

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const HELP = `Usage: node scripts/face_overlap_check.mjs --url URL --faces JSON --out REPORT [options]

  --url URL          URL of the locally served composition
  --faces JSON       Face-tracking JSON written by face_track.py
  --out REPORT       Output report path (JSON)
  --fps N            Override frames per second
  --duration SEC     Override duration in seconds
  --chrome PATH      Chrome/Chromium executable (or set CHROME_PATH)
  --strict           Also fail on front-vs-front collisions and safe-zone violations
  --help             Show this help

Before use: npm i puppeteer-core   (or npm i puppeteer)
`;

const MARGIN = 12;

function positive(value, name) {
  const n = Number(value);
  if (value === undefined || value === "" || !Number.isFinite(n) || n <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return n;
}

async function loadPuppeteer() {
  // Prefer packages installed beside the skill or in the current project.
  for (const name of ["puppeteer-core", "puppeteer"]) {
    try {
      const m = await import(name);
      return { puppeteer: m.default || m, name };
    } catch (e) {
      if (e.code !== "ERR_MODULE_NOT_FOUND" && e.code !== "MODULE_NOT_FOUND") throw e;
    }
  }
  const bases = [
    process.cwd(),
    path.dirname(fileURLToPath(import.meta.url)),
  ];
  for (const name of ["puppeteer-core", "puppeteer"]) {
    for (const base of bases) {
      let resolved;
      try { resolved = createRequire(path.join(base, "package.json")).resolve(name); } catch { continue; }
      const m = await import(pathToFileURL(resolved).href);
      return { puppeteer: m.default || m, name };
    }
    for (const dir of (process.env.NODE_PATH || "").split(path.delimiter).filter(Boolean)) {
      const pkgDir = path.resolve(dir, name);
      const manifest = path.join(pkgDir, "package.json");
      if (!fs.existsSync(manifest)) continue;
      const pkg = JSON.parse(fs.readFileSync(manifest, "utf8"));
      let entry = pkg.exports?.["."] ?? pkg.exports;
      while (entry && typeof entry === "object") entry = entry.import ?? entry.default ?? entry.require ?? entry.node;
      if (typeof entry !== "string") entry = pkg.module || pkg.main || "index.js";
      const m = await import(pathToFileURL(path.resolve(pkgDir, entry)).href);
      return { puppeteer: m.default || m, name };
    }
  }
  throw new Error("Puppeteer not found. Run: npm i puppeteer-core (or npm i puppeteer) in the skill folder or your project.");
}

function executable(p) {
  try {
    fs.accessSync(p, fs.constants.X_OK);
    return fs.statSync(p).isFile();
  } catch { return false; }
}

function which(cmd) {
  if (path.isAbsolute(cmd) || cmd.includes("/") || cmd.includes("\\")) {
    return executable(path.resolve(cmd)) ? path.resolve(cmd) : null;
  }
  const exts = process.platform === "win32" ? ["", ".exe", ".cmd"] : [""];
  for (const d of (process.env.PATH || "").split(path.delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = path.join(d, cmd + ext);
      if (executable(p)) return p;
    }
  }
  return null;
}

async function findChrome(args, puppeteer) {
  for (const [label, value] of [["--chrome", args.chrome], ["CHROME_PATH", process.env.CHROME_PATH]]) {
    if (value) {
      const found = which(value);
      if (!found) throw new Error(`${label} is not an executable: ${value}`);
      return found;
    }
  }
  for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome", "microsoft-edge"]) {
    const found = which(name);
    if (found) return found;
  }
  const home = os.homedir();
  const common = [
    "/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium",
    "/usr/bin/chromium-browser", "/snap/bin/chromium", "/usr/lib/chromium/chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    path.join(home, "Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
    path.join(home, "Applications/Chromium.app/Contents/MacOS/Chromium"),
  ];
  if (process.platform === "win32") {
    for (const base of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean)) {
      common.push(path.join(base, "Google/Chrome/Application/chrome.exe"), path.join(base, "Microsoft/Edge/Application/msedge.exe"));
    }
  }
  for (const p of common) if (executable(p)) return p;
  try {
    const bundled = await puppeteer.executablePath();
    if (bundled && executable(bundled)) return bundled;
  } catch {}
  throw new Error("Chrome not found. Pass --chrome /path/to/chrome or set CHROME_PATH.");
}

function num(...values) {
  for (const v of values) {
    if (v !== undefined && v !== null && v !== "") {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  return null;
}

function normalize(data) {
  const legacy = Array.isArray(data);
  const obj = legacy ? { frames: data } : data;
  if (!obj || !Array.isArray(obj.frames) || !obj.frames.length) {
    throw new Error("Faces JSON must contain a non-empty frames array.");
  }
  let fps = num(obj.fps);
  if (!fps && obj.frames.length > 1) {
    fps = num(1 / (obj.frames[1].t - obj.frames[0].t));
  }
  const keys = ["head", "face", "eyes", "mouth", "chin"];
  const frames = obj.frames.map((f, i) => {
    const out = { t: Number.isFinite(f.t) ? f.t : (fps ? i / fps : i) };
    for (const k of keys) {
      const b = f[k];
      if (b == null && k === "chin" && Number.isFinite(f.chin_y)) {
        out[k] = [0, f.chin_y, 0, f.chin_y];
      } else if (b == null) {
        out[k] = null;
      } else if (k === "chin" && typeof b === "number" && Number.isFinite(b)) {
        out[k] = [0, b, 0, b];
      } else if (Array.isArray(b) && b.length === 4 && b.every(Number.isFinite)) {
        out[k] = b;
      } else if (!Array.isArray(b) && [b.x, b.y, b.w, b.h].every(Number.isFinite) && b.w >= 0 && b.h >= 0) {
        out[k] = [b.x, b.y, b.x + b.w, b.y + b.h];
      } else {
        throw new Error(`Invalid ${k} box in frame ${i}; expected {x, y, w, h}.`);
      }
    }
    return out;
  });
  for (let i = 1; i < frames.length; i++) {
    if (frames[i].t < frames[i - 1].t) throw new Error("Face-tracking timestamps must be in ascending order.");
  }
  return { frames, fps, width: num(obj.width, obj.w), height: num(obj.height, obj.h), duration: num(obj.duration) };
}

const inter = (a, c) =>
  Math.max(0, Math.min(a[2], c[2]) - Math.max(a[0], c[0])) *
  Math.max(0, Math.min(a[3], c[3]) - Math.max(a[1], c[1]));

async function main() {
  const { values: args } = parseArgs({
    options: {
      url: { type: "string" }, faces: { type: "string" }, out: { type: "string" },
      fps: { type: "string" }, duration: { type: "string" }, chrome: { type: "string" },
      strict: { type: "boolean" }, help: { type: "boolean", short: "h" },
    },
    strict: true, allowPositionals: false,
  });
  if (args.help) { console.log(HELP); return; }
  for (const k of ["url", "faces", "out"]) {
    if (!args[k]) throw new Error(`Missing --${k}. Use --help for usage.`);
  }
  if (args.fps !== undefined) positive(args.fps, "--fps");
  if (args.duration !== undefined) positive(args.duration, "--duration");
  if (path.resolve(args.faces) === path.resolve(args.out)) throw new Error("--out must differ from --faces.");
  const rawFaces = JSON.parse(fs.readFileSync(args.faces, "utf8"));
  const F = normalize(rawFaces);
  const { puppeteer } = await loadPuppeteer();
  const executablePath = await findChrome(args, puppeteer);
  const launchArgs = process.platform === "linux" && typeof process.getuid === "function" && process.getuid() === 0 ? ["--no-sandbox"] : [];
  const b = await puppeteer.launch({ executablePath, headless: true, args: launchArgs });

  let captured, meta;
  try {
    const p = await b.newPage();
    await p.setViewport({ width: Math.round(F.width || 1080), height: Math.round(F.height || 1920) });
    // Compositions may opt in to receiving the tracking data before their scripts run.
    await p.evaluateOnNewDocument((data) => { window.__FACE_TRACK__ = data; }, rawFaces);
    const response = await p.goto(args.url, { waitUntil: "load" });
    if (response && response.status() >= 400) throw new Error(`Could not load ${args.url}: HTTP ${response.status()}`);
    const ready = async () => {
      await p.waitForFunction(() => window.__timelines && Object.keys(window.__timelines).length > 0, { timeout: 15000 })
        .catch(() => { throw new Error("No timeline found. The composition must register a GSAP timeline in window.__timelines."); });
      return await p.evaluate(async () => {
        const fonts = [...document.fonts];
        await Promise.all(fonts.map(f => f.load().catch(() => null)));
        await document.fonts.ready;
        return fonts.length;
      });
    };
    // Reload once with cached fonts so compositions that measure text during startup
    // do not use fallback-font metrics.
    if (await ready()) {
      await p.reload({ waitUntil: "load" });
      await ready();
    }

    const page = await p.evaluate(() => {
      const root = document.querySelector("[data-composition-id]:not([data-composition-id] [data-composition-id])") ||
                   document.querySelector("[data-composition-id]") || document.getElementById("root");
      const id = root?.getAttribute("data-composition-id");
      const tls = window.__timelines;
      const keys = Object.keys(tls);
      const key = id && tls[id] ? id : tls.main ? "main" : keys.length === 1 ? keys[0] : null;
      if (!key) throw new Error("Multiple timelines found and none matches the composition: " + keys.join(", "));
      const stage = document.getElementById("stage");
      const r = root?.getBoundingClientRect();
      return {
        key,
        fps: root?.getAttribute("data-fps") || null,
        duration: root?.getAttribute("data-duration") || null,
        timelineDuration: tls[key].duration(),
        width: root?.getAttribute("data-width") || stage?.offsetWidth || r?.width || null,
        height: root?.getAttribute("data-height") || stage?.offsetHeight || r?.height || null,
        stage: !!stage,
        checked: document.querySelectorAll("[data-face-check]").length,
        heroes: document.querySelectorAll("#hero, [data-behind-keyword]").length,
      };
    });
    if (!page.stage) throw new Error('Composition needs an element with id="stage".');
    if (!page.checked) throw new Error("Composition has no [data-face-check] elements.");

    const FPS = Array.isArray(rawFaces) ? num(args.fps, page.fps, F.fps) : num(args.fps, F.fps, page.fps);
    if (!FPS) throw new Error("Could not determine fps. Pass --fps.");
    const trackedDuration = F.duration || (F.fps ? F.frames.length / FPS : null);
    const duration = Array.isArray(rawFaces)
      ? num(args.duration, page.duration, page.timelineDuration, F.frames.length / FPS)
      : num(args.duration, trackedDuration, page.duration, page.timelineDuration);
    if (!duration) throw new Error("Could not determine duration. Pass --duration.");
    const W = Math.round(num(page.width, F.width) || 0);
    const H = Math.round(num(page.height, F.height) || 0);
    if (!W || !H) throw new Error("Could not determine composition dimensions.");
    const product = duration * FPS;
    const N = Math.abs(product - Math.round(product)) < 1e-4 ? Math.round(product) : Math.ceil(product);
    if (N < 1) throw new Error("Duration is shorter than one frame.");
    await p.setViewport({ width: W, height: H });
    meta = { FPS, duration, N, W, H, page };

    captured = await p.evaluate(async ({ N, FPS, key, W, srcW, srcH }) => {
      const tl = window.__timelines[key];
      tl.seek(0, false);
      if (window.__faceLayout) window.__faceLayout(0);
      await document.fonts.ready;

      const vis = (e) => {
        let o = 1, n = e;
        while (n && n !== document.body) {
          const cs = getComputedStyle(n);
          if (cs.visibility === "hidden" || cs.display === "none") return 0;
          o *= parseFloat(cs.opacity);
          n = n.parentElement;
        }
        return o;
      };
      const stage = document.getElementById("stage");
      const sw = stage.offsetWidth, sh = stage.offsetHeight;
      const probes = [[0, 0], [sw, 0], [0, sh]].map(([x, y]) => {
        const e = document.createElement("div");
        e.style.cssText = `all:initial;position:absolute;left:${x}px;top:${y}px;width:0;height:0;visibility:hidden;pointer-events:none;`;
        stage.appendChild(e);
        return e;
      });

      // Map source-video pixels into the stage, matching object-fit: cover.
      const sourceW = srcW || sw, sourceH = srcH || sh;
      const scale = Math.max(sw / sourceW, sh / sourceH);
      const offX = (sw - sourceW * scale) / 2, offY = (sh - sourceH * scale) / 2;

      const checked = [...document.querySelectorAll("[data-face-check]")];
      const heroes = [...document.querySelectorAll("#hero, [data-behind-keyword]")];

      const absolute = (anim, local) => {
        let cur = anim, time = local;
        while (cur && cur !== tl) {
          const parent = cur.parent;
          if (!parent) return null;
          const ts = typeof cur.timeScale === "function" ? cur.timeScale() : 1;
          time = cur.startTime() + time / (ts || 1);
          cur = parent;
        }
        return cur === tl ? time : null;
      };
      const tweens = [];
      if (typeof tl.getChildren === "function") {
        for (const tw of tl.getChildren(true, true, false)) {
          if (typeof tw.targets !== "function") continue;
          const targets = tw.targets().filter(e => e && e.nodeType === 1);
          if (!targets.length) continue;
          const start = absolute(tw, 0), end = absolute(tw, tw.totalDuration());
          if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
          const v = tw.vars || {};
          const opacity = v.opacity ?? v.autoAlpha;
          tweens.push({ targets, start, end, opacity, v });
        }
      }
      const related = (tw, e) => tw.targets.some(t => t === e || e.contains(t));
      const frontTweens = checked.map(e => tweens.filter(tw =>
        related(tw, e) && ["opacity", "autoAlpha", "x", "y", "xPercent", "yPercent", "scale", "rotation", "left", "top", "transform"]
          .some(k => k in tw.v)));

      const heroData = heroes.map((hero, idx) => {
        const cs = getComputedStyle(hero);
        let ink = null;
        if (hero.id === "hero" && window.__heroInk) {
          ink = window.__heroInk;
        } else {
          const text = hero.textContent.trim();
          if (text) {
            // Measure the ink against a baseline probe.
            const c = document.createElement("canvas").getContext("2d");
            c.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
            const m = c.measureText(text);
            const probe = document.createElement("span");
            probe.style.cssText = "display:inline-block;width:0;height:0;";
            hero.appendChild(probe);
            const hr = hero.getBoundingClientRect();
            const sy = hero.offsetHeight ? hr.height / hero.offsetHeight : 1;
            const base = (probe.getBoundingClientRect().top - hr.top) / (sy || 1);
            probe.remove();
            ink = { top: base - m.actualBoundingBoxAscent, bottom: base + m.actualBoundingBoxDescent };
          }
        }
        const entrances = tweens.filter(tw => related(tw, hero) &&
          (Number(tw.opacity ?? 1) > 0 || tw.opacity === undefined) &&
          ["opacity", "autoAlpha", "x", "y", "scale"].some(k => k in tw.v));
        const exits = tweens.filter(tw => related(tw, hero) && tw.opacity !== undefined && Number(tw.opacity) === 0);
        return {
          hero, id: hero.id || `behind-${idx}`, ink, entrances, exits,
          holdStart: hero.hasAttribute("data-hold-start") ? Number(hero.getAttribute("data-hold-start")) : null,
          holdEnd: hero.hasAttribute("data-hold-end") ? Number(hero.getAttribute("data-hold-end")) : null,
        };
      });

      const out = [];
      try {
        for (let f = 0; f < N; f++) {
          const t = f / FPS;
          tl.seek(t, false);
          if (window.__faceLayout) window.__faceLayout(t);
          const pts = probes.map(e => { const r = e.getBoundingClientRect(); return [r.left, r.top]; });
          const a = (pts[1][0] - pts[0][0]) / sw, bb = (pts[1][1] - pts[0][1]) / sw;
          const c = (pts[2][0] - pts[0][0]) / sh, d = (pts[2][1] - pts[0][1]) / sh;
          const map = {
            a: a * scale, b: bb * scale, c: c * scale, d: d * scale,
            e: pts[0][0] + a * offX + c * offY,
            f: pts[0][1] + bb * offX + d * offY,
          };
          const els = checked.map((e, idx) => {
            const r = e.getBoundingClientRect();
            let box = [r.left, r.top, r.right, r.bottom];
            if (e.classList.contains("cap") || e.hasAttribute("data-caption")) {
              const ws = [...e.querySelectorAll(".w, [data-word]")].filter(w => vis(w) > 0.05).map(w => w.getBoundingClientRect());
              if (!ws.length) return null;
              box = [Math.min(...ws.map(w => w.left)), Math.min(...ws.map(w => w.top)), Math.max(...ws.map(w => w.right)), Math.max(...ws.map(w => w.bottom))];
            }
            const op = vis(e);
            const transition = frontTweens[idx].some(tw => t >= tw.start - 1e-7 && t < tw.end - 1e-7);
            return { id: e.id || `element-${idx}`, op, box, transition };
          }).filter(x => x && x.op > 0.05 && x.box[2] > 0 && x.box[0] < W);

          const hs = heroData.map(h => {
            const hero = h.hero, hr = hero.getBoundingClientRect();
            let op = vis(hero);
            const children = [...hero.children].filter(ch => ch.textContent.trim());
            const letters = [...hero.querySelectorAll(".ch")];
            let childOp = 1;
            if (letters.length) {
              childOp = Math.min(...letters.map(l => vis(l)));
            } else if (children.length && ![...hero.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) {
              childOp = Math.min(...children.map(l => vis(l)));
            }
            let held = op >= 0.9 && childOp >= 0.9;
            if (h.holdStart !== null || h.holdEnd !== null) {
              if (h.holdStart !== null && t < h.holdStart - 1e-7) held = false;
              if (h.holdEnd !== null && t >= h.holdEnd - 1e-7) held = false;
            } else {
              if (h.entrances.some(tw => t >= tw.start - 1e-7 && t < tw.end - 1e-7)) held = false;
              if (h.exits.some(tw => t >= tw.start - 1e-7 && t < tw.end - 1e-7)) held = false;
            }
            const sy = hero.offsetHeight ? hr.height / hero.offsetHeight : 1;
            const ink = h.ink || { top: 0, bottom: hero.offsetHeight || hr.height };
            // window.__heroInk is the original composition contract; retain its measurement.
            const legacyInk = h.id === "hero" && !!window.__heroInk;
            const inkScale = legacyInk ? 1 : sy;
            return {
              id: h.id, op: letters.length || children.length ? Math.min(op, Math.max(0, ...[...letters, ...children].map(vis))) : op,
              held, top: hr.top + ink.top * inkScale, bottom: hr.top + ink.bottom * inkScale,
              left: hr.left, right: hr.right, inside: stage.contains(hero),
            };
          });
          out.push({ f, t, map, els, heroes: hs });
        }
      } finally {
        for (const e of probes) e.remove();
      }
      return out;
    }, { N, FPS, key: page.key, W, srcW: F.width, srcH: F.height });
  } finally {
    await b.close();
  }
  const { FPS, duration, N, W, H, page } = meta;

  let pointer = 0;
  const trackedDuration = F.duration || (Array.isArray(rawFaces)
    ? F.frames.length / FPS
    : F.fps ? F.frames.length / F.fps : F.frames[F.frames.length - 1].t);
  function faceAt(t) {
    if (t >= trackedDuration - 1e-7 && trackedDuration > 0) return null;
    const fs_ = F.frames;
    while (pointer + 1 < fs_.length && fs_[pointer + 1].t <= t + 1e-7) pointer++;
    let i = pointer;
    if (i + 1 < fs_.length && Math.abs(fs_[i + 1].t - t) < Math.abs(fs_[i].t - t)) i++;
    return fs_[i];
  }

  const headHits = [], faceHits = [], eyeHits = [], mouthHits = [], zoneHits = [], chinViol = [];
  const collisions = [], safe = [], missing = [];
  const perEl = {}, rows = [], cov = [];
  const vertical = Math.abs((W / H) / (9 / 16) - 1) < 0.02;
  const sx = W / 1080, sy = H / 1920;

  for (const fr of captured) {
    // Front-vs-front collisions and safe zones do not depend on face detection.
    for (let i = 0; i < fr.els.length; i++) {
      const el = fr.els[i];
      for (let j = i + 1; j < fr.els.length; j++) {
        const other = fr.els[j];
        const area = inter(el.box, other.box);
        if (area > 0) collisions.push({ f: fr.f, t: +fr.t.toFixed(3), ids: [el.id, other.id], area: Math.round(area), transition: el.transition || other.transition });
      }
      if (vertical) {
        const [x0, y0, x1, y1] = el.box;
        const zones = [];
        if (x0 < 40 * sx) zones.push("left");
        if (y1 > 1632 * sy) zones.push("bottom");
        if (x1 > 940 * sx && y1 > 900 * sy && y0 < 1650 * sy) zones.push("right");
        for (const zone of zones) safe.push({ f: fr.f, t: +fr.t.toFixed(3), id: el.id, zone, box: el.box.map(Math.round), transition: el.transition });
      }
    }

    const src = faceAt(fr.t);
    if (!src || ["head", "face", "eyes", "mouth", "chin"].some(k => !src[k])) {
      missing.push(fr.f);
      continue;
    }
    const m = fr.map;
    const point = (x, y) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f];
    const T = (bx) => {
      const ps = [point(bx[0], bx[1]), point(bx[2], bx[1]), point(bx[0], bx[3]), point(bx[2], bx[3])];
      return [Math.min(...ps.map(p => p[0])), Math.min(...ps.map(p => p[1])), Math.max(...ps.map(p => p[0])), Math.max(...ps.map(p => p[1]))];
    };
    const head = T(src.head), face = T(src.face), eyes = T(src.eyes), mouth = T(src.mouth);
    const headM = [head[0] - MARGIN, head[1] - MARGIN, head[2] + MARGIN, head[3] + MARGIN];
    const chinBox = T(src.chin);
    const chin = chinBox[3];

    for (const el of fr.els) {
      perEl[el.id] ??= { frames: 0, head: 0, face: 0 };
      perEl[el.id].frames++;
      const ih = inter(el.box, head), ifa = inter(el.box, face), im = inter(el.box, headM);
      if (ih > 0) { headHits.push({ f: fr.f, id: el.id, area: Math.round(ih) }); perEl[el.id].head++; }
      else if (im > 0) { headHits.push({ f: fr.f, id: el.id, area: 0, marginOnly: true }); }
      if (ifa > 0) { faceHits.push({ f: fr.f, id: el.id }); perEl[el.id].face++; }
      const ie = inter(el.box, eyes), imo = inter(el.box, mouth);
      if (ie > 0) eyeHits.push({ f: fr.f, id: el.id });
      if (imo > 0) mouthHits.push({ f: fr.f, id: el.id });
      if (ie > 0 || imo > 0) zoneHits.push({ f: fr.f, id: el.id });
      if (el.box[1] < chin) chinViol.push({ f: fr.f, id: el.id, top: Math.round(el.box[1]), chin: Math.round(chin) });
      rows.push({ f: fr.f, id: el.id, box: el.box.map(Math.round), head: head.map(Math.round) });
    }

    // Behind-hero coverage: share of hero ink height below the head top, in source space.
    for (const hero of fr.heroes) {
      if (!hero.held) continue;
      const x = (hero.left + hero.right) / 2;
      const det = m.a * m.d - m.b * m.c;
      const inv = (screenY) => {
        const dx = x - m.e, dy = screenY - m.f;
        return (-m.b * dx + m.a * dy) / det;
      };
      const topY = hero.top, bottomY = hero.bottom;
      const top = hero.inside ? inv(topY) : topY;
      const bot = hero.inside ? inv(bottomY) : bottomY;
      if (!(bot > top)) throw new Error(`Behind keyword ${hero.id} has invalid ink bounds.`);
      const headTop = src.head[1];
      cov.push({ f: fr.f, t: +fr.t.toFixed(2), id: hero.id, coverage: +(((bot - headTop) / (bot - top))).toFixed(3), heroTop: Math.round(top), heroBottom: Math.round(bot), headTop });
    }
  }

  const covVals = cov.map(c => c.coverage);
  const badCov = cov.filter(c => c.coverage < 0.30 || c.coverage > 0.55);
  const failures = [], warnings = [];
  const fail = (condition, message) => { if (condition) failures.push(message); };
  fail(missing.length, `${missing.length} frames have no face-tracking data`);
  fail(headHits.some(h => !h.marginOnly), "Front elements overlap the head");
  fail(headHits.some(h => h.marginOnly), `Front elements enter the ${MARGIN}px margin around the head`);
  fail(faceHits.length, "Front elements overlap the face");
  fail(eyeHits.length, "Front elements overlap the eyes");
  fail(mouthHits.length, "Front elements overlap the mouth");
  fail(chinViol.length, "Front elements are above the chin");
  fail(badCov.length, `${badCov.length} held behind-keyword frames are outside 30–55% coverage`);
  fail(page.heroes > 0 && cov.length === 0, "Behind keyword has no held frames to check");

  const secondary = [
    [collisions.filter(c => !c.transition).length, "front-vs-front collisions outside transitions"],
    [safe.filter(c => !c.transition).length, "safe-zone violations outside entrance/exit transitions"],
  ];
  for (const [count, message] of secondary) {
    if (count) (args.strict ? failures : warnings).push(`${count} ${message}`);
  }
  if (!vertical) warnings.push("9:16 safe-zone checks skipped because the composition is not 9:16.");
  if (page.duration && Math.abs(Number(page.duration) - duration) > 1.5 / FPS) {
    warnings.push(`Checked duration ${duration}s differs from composition duration ${page.duration}s.`);
  }

  const summary = {
    pass: failures.length === 0,
    fps: FPS, duration, width: W, height: H, frames: N,
    missing_face_frames: missing.length,
    front_graphic_frames_checked: rows.length,
    head_overlap_frames: new Set(headHits.filter(h => !h.marginOnly).map(h => h.f)).size,
    head_overlap_events: headHits.filter(h => !h.marginOnly).length,
    head_margin_only_events: headHits.filter(h => h.marginOnly).length,
    face_overlap_events: faceHits.length,
    eye_overlap_events: eyeHits.length,
    mouth_overlap_events: mouthHits.length,
    eye_or_mouth_overlap_events: zoneHits.length,
    top_above_chin_events: chinViol.length,
    front_collision_events: collisions.length,
    front_collision_outside_transition_events: collisions.filter(c => !c.transition).length,
    safe_zone_events: safe.length,
    safe_zone_outside_transition_events: safe.filter(c => !c.transition).length,
    per_element: perEl,
    behind_hero_coverage: cov.length ? {
      samples: cov.length, min: Math.min(...covVals), max: Math.max(...covVals),
      mean: +(covVals.reduce((a, b) => a + b, 0) / covVals.length).toFixed(3),
      in_30_55: covVals.length - badCov.length,
    } : { samples: 0, min: null, max: null, mean: null, in_30_55: 0 },
    head_hits: headHits.slice(0, 20), chin_violations: chinViol.slice(0, 20),
    failures, warnings,
  };
  fs.mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  fs.writeFileSync(args.out, JSON.stringify({
    summary, coverage: cov, front_collisions: collisions, safe_zones: safe, missing_face_frames: missing, rows,
  }, null, 1));
  console.log(JSON.stringify(summary, null, 1));
  if (failures.length) process.exitCode = 1;
}

main().catch(e => {
  console.error(`Error: ${e.message || e}`);
  process.exitCode = 2;
});
