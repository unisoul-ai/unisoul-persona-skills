---
name: "speaker-sandwich-compositing"
description: "Use when turning a face-to-camera clip into a short where HyperFrames graphics sit behind, beside and in front of the speaker (text behind the head, cards over the chest), or when briefing someone to record footage for that look."
---
# Speaker-sandwich compositing (HyperFrames)

This turns a talking-head clip into a short where motion graphics wrap around the speaker. Big keywords rise behind their head, while cards, chips and kinetic captions sit in front, never on the face. It needs no green screen: an automatic matte cuts the speaker out, and the layers stack like a sandwich.

Load the `hyperframes`, `hyperframes-cli`, `hyperframes-registry` and `media-use` skills first.

## Layer order (back to front)
1. Base: the original clip, or a background plate plus a new background when the room itself should change.
2. Behind graphics: keyword, burst, shapes, glow.
3. Speaker cutout: alpha VP9 WebM.
4. Front graphics: cards, chips, stickers, UI mock-ups.
5. Captions: kinetic, word-synced.
Wrap layers 1–3 in a **stage** element. Punch-ins and shakes go on the stage so the behind word stays locked to the head. Front graphics and captions stay outside the stage.

## Steps
1. **Probe and prep.** Check fps, rotation and keyframes. Conform to 30 fps constant frame rate with dense keyframes (`ffmpeg ... -r 30 -g 30`).
2. **Pace.** Trim fillers, stumbles and long pauses, keeping audio and video in sync.
3. **Transcribe.** Get word timestamps with faster-whisper (`compute_type="float32"`). They drive every entrance.
4. **Matte.** Run `hyperframes remove-background clip.mp4 -o cutout.webm --background-output plate.webm --quality best` (add `--device cpu` if there's no GPU; CPU runs about 19 s per second of 1080x1920 video). Check the alpha on hair, hands, held objects and flicker. For a failed hero shot, re-matte with Robust Video Matting (GPL-3.0, internal tool only) or fix it by hand in Resolve or After Effects. Don't use MatAnyone or the large Depth Anything V2 models commercially, because their licenses are non-commercial.
5. **Track the face on every frame.** Use `scripts/face_track.py` (MediaPipe Face Landmarker in VIDEO mode, Apache-2.0) for the face oval, eyes, mouth and chin. Take the head top including hair from the matte alpha. The head box is the face oval sides joined with the matte silhouette from the hair top down to the forehead.

   ```bash
   python scripts/face_track.py --video clip.mp4 --matte cutout.webm --model face_landmarker.task --out face-track.json
   ```

   Python dependencies: `pip install mediapipe opencv-python numpy`. Reading a matte also needs ffmpeg and ffprobe. Without `--matte`, the script estimates the head top from the face oval plus a margin. Use optional `--start SEC` and `--duration SEC` to track part of a video; a full-length matte or a pre-trimmed matte is detected automatically, and `--matte-start SEC` overrides that. If the model is missing, the script prints its download command. The JSON contains `{fps, width, height, duration, frames:[{t, head, face, eyes, mouth, chin}]}`, with each box as `{x,y,w,h}` in pixels. `legacy_frames` also provides the earlier corner-array format for older compositions.
6. **Plan beats.** Pick 1–3 behind-the-head keyword moments per short. Use brand or topic words, not sentences, held 1–2 s. Aim for a new visual beat every 0.5–1 s (word pops count), and change layout at sentence boundaries.
7. **Build the sandwich** in HyperFrames. Start all media at `data-start="0"`. Wrap the cutout `<video>` in a plain div and animate the wrapper. Add `data-layout-allow-occlusion` to the cutout. A plate has an un-inpainted hole, so put something opaque under it. Compute placement from timeline time with a deterministic per-frame function (for example `window.__faceLayout(t)`), not from `onUpdate`, so frame-by-frame capture is exact.

## Face-aware layout rules
- Front graphics never touch the head box (plus a 12 px margin). Eyes and mouth are hard keep-outs for everything.
- **Behind keyword:** anchor it to the current head top. Ink bottom = headTop + coverage × ink height, with coverage 0.40–0.50 (allowed band 0.30–0.55; under ~15% it floats, over ~65% it disappears). Measure **ink** bounds (canvas `measureText` actualBoundingBox), not the line box. Follow the head about 60% sideways and 100% vertically, smoothed. Keep the eyebrow label above the ink and at least 36 px from the top edge.
- **Captions and cards go below the chin,** using the chin position *after* any punch-in (chin_screen = chin × scale for a top-origin zoom). The top of every front element should sit at or below max(chin_screen) + 12 px over its visible window.
- **Don't overlap front layers.** While a card is up, move the captions below it. Exit one chip before the next enters.
- Set the stage's transform origin to **top center** when behind text sits near the top, or the zoom pushes it off the top edge.
- **9:16 safe zones:** bottom edge above y 1632, right edge left of x 940 between y 900 and 1650, left edge right of x 40. Elements may cross these only while sliding in or out.
- Frame the speaker with real headroom. The behind word can only be as big as the space above the head allows.

## Motion vocabulary
| Move | Use | Recipe |
|---|---|---|
| Word flutter | every caption word | from y +46, scale 0.6, rotation ±7° alternating, 0.26 s `back.out(2.4)`, starting 0.04 s before the word |
| Keyword styling | 1 per caption group | accent color, or a serif italic at about 1.25×; body words in heavy sans, white with a dark stroke |
| Staggered letters | behind keyword | per character from y +150, rotation −8°, scale 0.7, 0.5 s `back.out(1.8)`, stagger 0.035 s |
| Burst | behind keyword | bold SVG rays in two brand colors, scale 0.3→1 `expo.out` 0.6 s, slow rotation while held |
| Eyebrow label | above behind word | small tracked caps, fade + rise 30 px + scale 1.15→1 (don't tween letter-spacing) |
| Side slide chip | keyword echo by the chest | from x ±260–460, rotation ±6–8°, scale 0.8, 0.42 s `back.out(1.9)`, settling at a −3° tilt |
| Card slide | benefit or product card | from x −680, rotation −4°, 0.5 s `back.out(1.4)`, exiting the same way |
| Punch-in | emphasis word | stage scale 1→1.05–1.07 over 0.3 s `power3.out`, back over 0.5 s |
| Camera shake | strong emphasis | 5 steps over ~0.26 s, ±6–9 px, ±0.25°, stage only |
| Caption exit | group change | fade + y −14 over 0.1 s, or a designed wipe |
Type system: a heavy display sans for captions, chips and card titles, a serif italic accent for keywords and the behind word, and a clean sans for labels and subtitles, all in brand colors.

**Registry blocks** (`hyperframes-registry`, `catalog --query`):
- Kinetic type: `bottom-up-letters`, `text-stagger`, `caption-kinetic-slam`, `kinetic-center-build`, `soft-blur-in`.
- Captions: `caption-editorial-emphasis` (dual-font), `caption-pill-karaoke`, `caption-highlight`, `caption-clip-wipe`, `caption-particle-burst`.
- Chips and callouts: `spring-pop`, `badge-pop`, `marker-highlight`, `hw-underline`, `hw-callout-circle`, `hw-arrow`.
- Cards: `lt-soft-pill`, `lt-clean-bar`, `lt-color-block`.
- Camera: `yt-camera-move`, `camera-shake`.
- Scene transitions: `whip-pan-cut`, `cinematic-zoom`.
- Hits: `beat-accent`.

Adaptable public packs:
- heygen-com/hyperframes-community-skills `camera-3d-captions` (Apache-2.0): 3D captions with keywords behind the speaker, the closest to the slickest examples.
- artemnovitckii/claude-editing-skills `behind-the-person` (MIT): swap its RVM matte for HyperFrames background removal.
- vargHQ/skills `caption-styles` (MIT): a caption style guide.

## Sound
Use only bundled HyperFrames sounds (Pixabay license) or other clearly licensed free sounds. Add one soft sound per graphic entrance, not per word: a pop for chips and keywords, a short whoosh for bursts and card slides, a click for a final punch-in. Place each sound on the entrance frame. Keep SFX at about 0.35–0.45 volume under the voice. Normalize the delivered mix to −14 LUFS (`loudnorm=I=-14:TP=-1.5`).

## QA (every render)
1. Serve the composition locally and run the overlap checker. Install Puppeteer once in the skill folder or your project with `npm i puppeteer-core` (or `npm i puppeteer`).

   ```bash
   node scripts/face_overlap_check.mjs --url http://localhost:<port>/index.html --faces face-track.json --out face-overlap.json
   ```

   Optional overrides: `--fps N`, `--duration SEC` and `--chrome /path/to/chrome`. Otherwise fps and duration come from the faces JSON, falling back to the composition and its timeline. Chrome is found through `--chrome`, `CHROME_PATH`, or common installation paths. The checker seeks frame by frame, reads every `[data-face-check]` element's box (caption groups `.cap`, or `[data-caption]`, use the union of visible words), maps the face boxes through `#stage`'s transform, and counts intersections. Mark behind keywords with `id="hero"` or `data-behind-keyword`; optionally set `data-hold-start` and `data-hold-end` in seconds on them to define the held interval. The checker supplies the tracking data to the page as `window.__FACE_TRACK__` before the page scripts run; compositions can use it to position their graphics.
2. Pass criteria: head-box overlap 0 (including the 12 px margin), face, eye and mouth overlap 0, no front element above the chin, face data on every checked frame, and behind-keyword coverage 30–55% on every held frame. Also check front-on-front collisions and safe zones. The report lists all of these and warns about collisions and safe-zone violations outside entrance/exit transitions; add `--strict` to make those warnings fail. The checker exits 0 on pass, 1 on QA failure and 2 on a usage or runtime error.
3. Run `hyperframes check`. Contrast errors on behind-word letters hidden by hair can be judged by eye.
4. Review a 3 fps contact sheet, inspect the hair edges for halos, and confirm loudness.
5. Deliver the MP4 with the contact sheet and notes. Never publish without the owner's approval.

## Going further (closer to the slickest examples)
- Use bigger behind type, which needs headroom at recording.
- Use several behind-head moments and background swaps via the plate (for example a screen recording replacing the room).
- Add 3D depth moves, motion blur and stepped timing (see `camera-3d-captions`).
- Use designed caption transitions and bold bursts.

## Recording checklist (for the speaker)
- Plain, uncluttered background that contrasts with hair and clothing, sitting 1–1.5 m in front of it, with a soft rim or back light on hair and shoulders.
- Soft, even key light, with no colored spill or flicker.
- Vertical 9:16 centered, about 15–20% headroom above the head, chest visible.
- Locked-off tripod, auto-reframing off, 4K if possible, 30 fps constant.
- Lapel mic preferred. Avoid thin objects crossing the face or head.
- Quiet room, with no music or captions baked in. Pause, re-say and keep rolling.
- No green screen needed; keep one as a fallback for a failed hero matte.
- Record a 10-second test clip and check the matte before a batch.

## Fallback
If the matte fails, use a split screen: the speaker in the bottom half, graphics on top, captions at the seam.
