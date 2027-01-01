#!/usr/bin/env python3
# Per-frame face and head tracking for speaker-sandwich compositing.
#
# Dependencies: mediapipe, opencv-python, numpy (pip install mediapipe opencv-python numpy)
# Optional matte input also needs ffmpeg and ffprobe on PATH.
#
# Usage:
#   python scripts/face_track.py --video clip.mp4 --matte cutout.webm \
#       --model face_landmarker.task --out face-track.json
#
# Output: {fps, width, height, duration, frames: [{t, head, face, eyes, mouth, chin}]}
# Every box is {x, y, w, h} in video pixels. Undetected frames contain null boxes.
# legacy_frames holds the same data in the earlier [x0, y0, x1, y1] format.

import argparse
import json
import math
import shutil
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

MODEL_URL = "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task"
OVAL = [10,338,297,332,284,251,389,356,454,323,361,288,397,365,379,378,400,377,152,148,176,149,150,136,172,58,132,93,234,127,162,21,54,103,67,109]
MOUTH = [61,291,0,17,13,14,78,308]
EYES = [33,133,362,263,159,145,386,374,70,300,105,334]
CHIN = [152,148,176,149,150,136,377,400,378,379,365,17,18,175,199,200]

def parse_args():
    ap = argparse.ArgumentParser(description="Track the head, face, eyes, mouth and chin on every video frame.")
    ap.add_argument("--video", required=True, help="Input video.")
    ap.add_argument("--matte", help="Optional speaker cutout (alpha WebM), aligned with the video. Without it, the head top is estimated from the face.")
    ap.add_argument("--model", default="face_landmarker.task", help="Path to MediaPipe face_landmarker.task (default: ./face_landmarker.task).")
    ap.add_argument("--out", required=True, help="Output JSON path.")
    ap.add_argument("--start", type=float, default=0.0, help="Start time in seconds (default: 0). Output timestamps start at 0.")
    ap.add_argument("--duration", type=float, help="Number of seconds to process (default: until the end).")
    ap.add_argument("--matte-start", type=float, help="Start time in the matte, in seconds. Auto-detected by default (full-length or pre-trimmed matte).")
    args = ap.parse_args()
    if not math.isfinite(args.start) or args.start < 0:
        ap.error("--start must be zero or a positive number of seconds")
    if args.duration is not None and (not math.isfinite(args.duration) or args.duration <= 0):
        ap.error("--duration must be a positive number of seconds")
    if args.matte_start is not None and (not math.isfinite(args.matte_start) or args.matte_start < 0):
        ap.error("--matte-start must be zero or a positive number of seconds")
    for name in ("video", "matte"):
        value = getattr(args, name)
        if value and not Path(value).is_file():
            ap.error(f"--{name} file not found: {value}")
    if not Path(args.model).is_file():
        ap.error(f"model file not found: {args.model}\nDownload it with:\n  curl -L -o face_landmarker.task {MODEL_URL}\nThen pass --model face_landmarker.task.")
    return args

def rate(value):
    try:
        r = float(Fraction(str(value)))
        return r if math.isfinite(r) and r > 0 else 0.0
    except (ValueError, ZeroDivisionError):
        return 0.0

class MatteReader:
    """Stream alpha frames through ffmpeg; WebM alpha needs the libvpx decoder."""
    def __init__(self, path, width, height, fps, start, duration, explicit_start, np):
        self.np = np
        self.width, self.height = width, height
        self.proc = None
        if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
            raise RuntimeError("--matte requires ffmpeg and ffprobe on PATH")
        probe = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-show_format", "-of", "json", path],
            capture_output=True, text=True)
        if probe.returncode:
            raise RuntimeError(f"Could not read matte {path}: {probe.stderr.strip()}")
        info = json.loads(probe.stdout)
        if not info.get("streams"):
            raise RuntimeError(f"No video stream in matte: {path}")
        s = info["streams"][0]
        codec = s.get("codec_name", "")
        pix = s.get("pix_fmt", "")
        tags = {k.lower(): str(v) for k, v in s.get("tags", {}).items()}
        has_alpha = tags.get("alpha_mode") == "1" or pix.startswith(("yuva", "rgba", "bgra", "argb", "abgr", "gbrap", "ya"))
        if not has_alpha:
            raise RuntimeError(f"Matte {path} has no alpha channel ({codec}, {pix}). Use an alpha WebM or ProRes 4444 cutout.")
        mw, mh = int(s["width"]), int(s["height"])
        rotation = 0
        for sd in s.get("side_data_list", []):
            if "rotation" in sd:
                rotation = float(sd["rotation"])
        if not rotation and "rotate" in tags:
            rotation = float(tags["rotate"])
        if int(round(rotation)) % 180 == 90:
            mw, mh = mh, mw
        if abs((mw / mh) / (width / height) - 1) > 0.01:
            raise RuntimeError(f"Matte size {mw}x{mh} has a different aspect ratio from video {width}x{height}.")

        matte_duration = 0.0
        for value in (s.get("duration"), info.get("format", {}).get("duration")):
            try:
                matte_duration = float(value)
                if matte_duration > 0:
                    break
            except (TypeError, ValueError):
                pass
        if explicit_start is not None:
            offset = explicit_start
        elif start > 0:
            # A matte that ends near the requested segment length is already trimmed.
            if duration is not None and matte_duration and matte_duration <= duration + 1.5 / fps and start + duration > matte_duration + 1.5 / fps:
                offset = 0.0
            else:
                offset = start
        else:
            offset = 0.0

        cmd = ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin"]
        if codec == "vp9":
            cmd += ["-c:v", "libvpx-vp9"]
        elif codec == "vp8":
            cmd += ["-c:v", "libvpx"]
        if offset > 0:
            cmd += ["-ss", f"{max(0.0, offset - 0.25 / fps):.6f}"]
        cmd += ["-i", path, "-map", "0:v:0", "-an", "-sn"]
        filters = []
        mfps = rate(s.get("avg_frame_rate")) or rate(s.get("r_frame_rate"))
        if mfps and abs(mfps - fps) > 0.01:
            filters.append(f"fps={fps:.8f}:start_time=0:round=near")
        if (mw, mh) != (width, height):
            filters.append(f"scale={width}:{height}")
        filters.append("alphaextract")
        cmd += ["-vf", ",".join(filters), "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"]
        self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE)

    def read(self):
        size = self.width * self.height
        data = self.proc.stdout.read(size)
        if len(data) != size:
            code = self.proc.wait()
            raise RuntimeError(f"The matte ended or failed before the video segment did (ffmpeg exit code {code}). Check that the matte and video are aligned.")
        return self.np.frombuffer(data, dtype=self.np.uint8).reshape(self.height, self.width)

    def close(self):
        if self.proc is not None:
            if self.proc.poll() is None:
                self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
            if self.proc.stdout:
                self.proc.stdout.close()

def main():
    args = parse_args()
    try:
        import numpy as np
        import cv2
        import mediapipe as mp
        from mediapipe.tasks import python as mpp
        from mediapipe.tasks.python import vision
    except ImportError as e:
        sys.exit(f"Missing dependency: {e}. Install with: pip install mediapipe opencv-python numpy")

    cap = cv2.VideoCapture(args.video)
    matte = None
    lm = None
    try:
        if not cap.isOpened():
            raise RuntimeError(f"Could not open video: {args.video}")
        fps = float(cap.get(cv2.CAP_PROP_FPS))
        W = int(cap.get(cv2.CAP_PROP_FRAME_WIDTH))
        H = int(cap.get(cv2.CAP_PROP_FRAME_HEIGHT))
        if not math.isfinite(fps) or fps <= 0 or W <= 0 or H <= 0:
            raise RuntimeError("Could not read the video's frame rate or dimensions.")

        start_frame = int(round(args.start * fps))
        start = start_frame / fps
        limit = int(round(args.duration * fps)) if args.duration is not None else None
        if limit is not None and limit < 1:
            raise RuntimeError("--duration is shorter than one frame.")
        if start_frame:
            cap.set(cv2.CAP_PROP_POS_FRAMES, start_frame)
            # Verify the seek and recover sequentially if the decoder did not land correctly.
            actual = int(round(cap.get(cv2.CAP_PROP_POS_FRAMES)))
            if actual != start_frame:
                cap.set(cv2.CAP_PROP_POS_FRAMES, 0)
                for _ in range(start_frame):
                    if not cap.grab():
                        raise RuntimeError("--start is beyond the end of the video.")

        opts = vision.FaceLandmarkerOptions(
            base_options=mpp.BaseOptions(model_asset_path=args.model), num_faces=1,
            running_mode=vision.RunningMode.VIDEO, output_facial_transformation_matrixes=False)
        lm = vision.FaceLandmarker.create_from_options(opts)
        if args.matte:
            matte = MatteReader(args.matte, W, H, fps, start, args.duration, args.matte_start, np)

        def box(x0, y0, x1, y1):
            x0 = max(0.0, min(float(W), float(x0)))
            x1 = max(0.0, min(float(W), float(x1)))
            y0 = max(0.0, min(float(H), float(y0)))
            y1 = max(0.0, min(float(H), float(y1)))
            x, y = round(x0, 1), round(y0, 1)
            return {"x": x, "y": y, "w": round(max(0.0, x1 - x), 1), "h": round(max(0.0, y1 - y), 1)}

        frames, legacy = [], []
        matte_fallbacks = 0
        last_ms = -1
        i = 0
        while limit is None or i < limit:
            ok, bgr = cap.read()
            if not ok:
                break
            if bgr.shape[1] != W or bgr.shape[0] != H:
                raise RuntimeError("Video dimensions changed during decoding.")
            alpha = matte.read() if matte else None
            ms = max(last_ms + 1, int(round(i * 1000 / fps)))
            last_ms = ms
            rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
            res = lm.detect_for_video(mp.Image(image_format=mp.ImageFormat.SRGB, data=rgb), ms)
            rec = {"t": round(i / fps, 6), "head": None, "face": None, "eyes": None, "mouth": None, "chin": None}
            if res.face_landmarks:
                p = np.array([[q.x * W, q.y * H] for q in res.face_landmarks[0]])

                def bounds(indices):
                    pts = p[indices]
                    return [float(pts[:, 0].min()), float(pts[:, 1].min()), float(pts[:, 0].max()), float(pts[:, 1].max())]

                x0, y0, x1, y1 = bounds(OVAL)
                fw, fh = max(1.0, x1 - x0), max(1.0, y1 - y0)
                chin_y = float(p[152][1])
                face = box(x0, y0, x1, y1)
                eyes = box(*bounds(EYES))
                mouth = box(*bounds(MOUTH))
                chin = box(*bounds(CHIN))

                head_top = y0 - 0.40 * fh
                left, right = x0 - 0.05 * fw, x1 + 0.05 * fw
                found = False
                if alpha is not None:
                    forehead = int(np.clip(math.ceil(max(y0, float(p[10][1]))), 0, H - 1))
                    lo = int(np.clip(math.floor(x0 - 0.20 * fw), 0, W - 1))
                    hi = int(np.clip(math.ceil(x1 + 0.20 * fw), lo + 1, W))
                    min_pixels = max(1, int(round(9 * W / 1080)))
                    # Walk upward from the forehead so a separate raised hand above the head is ignored.
                    counts = (alpha[:forehead + 1, lo:hi] > 128).sum(axis=1)
                    rows = np.flatnonzero(counts >= max(min_pixels, int(round(0.05 * fw))))
                    if rows.size:
                        row = int(rows[-1])
                        top = row
                        gap = 0
                        allowed_gap = max(2, int(round(fh * 0.01)))
                        for row in range(top - 1, -1, -1):
                            if counts[row] >= min_pixels:
                                top = row
                                gap = 0
                            else:
                                gap += 1
                                if gap > allowed_gap:
                                    break
                        cols = np.flatnonzero((alpha[top:forehead + 1, lo:hi] > 32).any(axis=0))
                        head_top = min(float(top), y0)
                        left, right = x0, x1
                        if cols.size:
                            left = min(left, float(lo + cols[0]))
                            right = max(right, float(lo + cols[-1] + 1))
                        found = True
                    if not found:
                        matte_fallbacks += 1

                rec.update({
                    "head": box(left, head_top, right, max(chin_y, y1)),
                    "face": face, "eyes": eyes, "mouth": mouth, "chin": chin,
                })
            frames.append(rec)
            old = {"f": i, "t": rec["t"]}
            for key in ("head", "face", "eyes", "mouth"):
                b = rec[key]
                if b is not None:
                    old[key] = [b["x"], b["y"], round(b["x"] + b["w"], 1), round(b["y"] + b["h"], 1)]
            if rec["chin"] is not None:
                old["chin"] = round(rec["chin"]["y"] + rec["chin"]["h"], 1)
                old["chin_y"] = old["chin"]
            legacy.append(old)
            i += 1

        if not frames:
            raise RuntimeError("No video frames were read. Check the video and the requested time range.")
        detected = sum(f["face"] is not None for f in frames)
        if not detected:
            raise RuntimeError("No face was detected in the video.")
        if limit is not None and len(frames) < limit:
            raise RuntimeError(f"Video ended after {len(frames)} frames; requested duration needs {limit}.")

        out = {"fps": fps, "width": W, "height": H, "duration": round(len(frames) / fps, 6),
               "frames": frames, "legacy_frames": legacy}
        if start_frame:
            out["source_start"] = round(start, 6)
        dest = Path(args.out)
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("w", encoding="utf-8") as fh:
            json.dump(out, fh)
        print(f"Wrote {dest}: {len(frames)} frames, {detected} detected, {W}x{H} at {fps:g} fps.")
        if detected < len(frames):
            print(f"Warning: no face detected in {len(frames) - detected} frames.", file=sys.stderr)
        if matte_fallbacks:
            print(f"Warning: empty matte around the head in {matte_fallbacks} frames; used estimated head bounds.", file=sys.stderr)
        elif not args.matte:
            print("Note: no matte supplied; head bounds were estimated from the face oval.", file=sys.stderr)
    finally:
        cap.release()
        if matte:
            matte.close()
        if lm:
            lm.close()

if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, OSError, ValueError) as e:
        sys.exit(f"Error: {e}")
