#!/usr/bin/env python3
# Generates the Meet call sounds (our own, synthesized from scratch):
#
#   ring.wav      incoming call: soft rounded "bubble" tones over a quiet
#                 marimba an octave below, a short rising figure, then rest
#   ringback.wav  outgoing call while the other side rings: a warm, quiet
#                 swell of an open fifth
#   join.wav      entering a meeting or a running call: three rising bubbles
#   joined.wav    someone else comes into a meeting or group call
#   left.wav      someone leaves it
#   hangup.wav    the call is over: the join bubbles falling, lower
#   message.wav   a new chat message: two soft rising bubbles, short and quiet
#
#   pip install numpy scipy
#   python3 scripts/meet-sounds.py [more output folders …]
#
# Writes apps/ondura/src/apps/meet/sounds/ (used by the Meet window and by
# the background process through include_bytes!). Ondura Server's web app
# carries the same files (crates/server/src/webmail/sounds/): pass that
# folder as an argument to update both.
#
# The two ringing sounds are exactly one loop each: the reverb tail is folded onto the start so
# it loops without a gap. Everything sits low and warm (little above 2 kHz);
# rendered at 44.1 kHz, stored at 22.05 kHz stereo.
import os, sys, wave
import numpy as np
from scipy.signal import butter, lfilter, resample_poly, sosfilt

SR = 44100
OUT = [os.path.join(os.path.dirname(__file__), "..", "apps", "ondura", "src", "apps", "meet", "sounds")] + sys.argv[1:]
rng = np.random.default_rng(7)

def hz(note):
    names = {"C": -9, "D": -7, "E": -5, "F": -4, "G": -2, "A": 0, "B": 2}
    n = names[note[0]] + (1 if "#" in note else 0) + 12 * (int(note[-1]) - 4)
    return 440 * 2 ** (n / 12)

def attack(n, ms):
    a = np.ones(n); k = min(n, int(ms * SR / 1000))
    a[:k] = 0.5 - 0.5 * np.cos(np.linspace(0, np.pi, k))
    return a

def marimba(note, soft=1.0):
    """Modal mallet: decaying sine modes (ratio, amp, decay) with a soft
    attack, a warm sub-octave and a faint low-passed mallet touch."""
    f = hz(note); T = 0.55 * (523.25 / f) ** 0.35
    n = int(5 * T * SR); t = np.arange(n) / SR
    y = np.zeros(n)
    for ratio, amp, tau in [(1, 1.0, T), (2.0, 0.10, T / 2), (3.93, 0.07 * soft, T / 6), (0.5, 0.18, T * 1.2)]:
        y += amp * np.exp(-t / tau) * np.sin(2 * np.pi * f * ratio * t + rng.uniform(0, 0.3))
    y *= attack(n, 7)
    k = int(0.006 * SR)
    touch = rng.standard_normal(k) * np.exp(-np.arange(k) / (0.0015 * SR))
    y[:k] += 0.012 * soft * sosfilt(butter(2, 900 / (SR / 2), output="sos"), touch)
    return y

def blip(note, tau, glide=0.0):
    """Rounded soft tone: sine with a little second harmonic, short decay and
    an optional slight upward glide at the onset."""
    f = hz(note); n = int(0.6 * SR); t = np.arange(n) / SR
    ph = 2 * np.pi * np.cumsum(f * (1 - glide * np.exp(-t / 0.025))) / SR
    return (np.sin(ph) + 0.18 * np.sin(2 * ph)) * np.exp(-t / tau) * attack(n, 6)

def pad(notes, dur, rise, tau):
    n = int(dur * SR); t = np.arange(n) / SR
    y = sum(np.sin(2 * np.pi * hz(note) * t) + 0.12 * np.sin(4 * np.pi * hz(note) * t) for note in notes)
    return y * np.minimum(1, t / rise) ** 2 * np.exp(-np.maximum(0, t - rise) / tau) / len(notes)

def place(buf, at, sig, vol, pan=0.0):
    sig = sig.copy(); k = min(len(sig), int(0.08 * SR))
    sig[-k:] *= np.linspace(1, 0, k) ** 2
    i = int(at * SR); j = min(len(buf), i + len(sig))
    l, r = np.cos((pan + 1) * np.pi / 4), np.sin((pan + 1) * np.pi / 4)
    buf[i:j, 0] += vol * l * sig[: j - i] * 1.414
    buf[i:j, 1] += vol * r * sig[: j - i] * 1.414

def reverb(x, room=0.84, damp=0.6, wet=0.28, pre=0.02):
    """Freeverb-style hall: damped combs and allpasses per side."""
    mono = np.concatenate([np.zeros(int(pre * SR)), x.mean(axis=1) * 0.25])[: len(x)]
    sides = []
    for spread in (0, 23):
        y = 0
        for c in (1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617):
            d = c + spread; a = np.zeros(d + 1); a[0] = 1; a[1] = -damp; a[d] -= room * (1 - damp)
            y = y + lfilter([1, -damp], a, mono)
        for d in (556, 441, 341, 225):
            d += spread; b = np.zeros(d + 1); b[0] = -0.5; b[d] = 1; a = np.zeros(d + 1); a[0] = 1; a[d] = -0.5
            y = lfilter(b, a, y)
        sides.append(y)
    w = sosfilt(butter(2, 3200 / (SR / 2), output="sos"), np.stack(sides, axis=1), axis=0)
    return x + wet * w

def master(x, loop, peak_db):
    x = sosfilt(butter(2, 60 / (SR / 2), btype="high", output="sos"), x, axis=0)
    x = sosfilt(butter(2, 4200 / (SR / 2), output="sos"), x, axis=0)
    n = int(loop * SR); body = x[:n].copy()
    for k in range(n, len(x), n):
        seg = x[k:k + n]; body[: len(seg)] += seg
    body = np.tanh(body * 1.1) / np.tanh(1.1)
    return body / np.abs(body).max() * 10 ** (peak_db / 20)

def write(name, x):
    x = resample_poly(x, 1, 2, axis=0)
    data = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
    for folder in OUT:
        os.makedirs(folder, exist_ok=True)
        with wave.open(os.path.join(folder, name), "wb") as w:
            w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR // 2); w.writeframes(data)

# Incoming: A major figure up and an answer in E, 4 s per loop.
L = 4.0; b = np.zeros((int((L + 6) * SR), 2)); s = 0.1
for i, (k, note) in enumerate([(0, "A4"), (1, "C#5"), (2, "E5"), (4, "A5"), (6, "F#5"), (7, "E5"),
                               (10, "B4"), (11, "E5"), (12, "G#5"), (14, "E5")]):
    place(b, k * s, blip(note, tau=0.12, glide=0.03), 0.45, pan=(0.3 if i % 2 else -0.3))
    place(b, k * s, marimba(note[:-1] + str(int(note[-1]) - 1), soft=0.4), 0.18)
write("ring.wav", master(reverb(b, wet=0.33), L, -3))

# Outgoing: one quiet swell of an open fifth, 3.2 s per loop.
L = 3.2; b = np.zeros((int((L + 6) * SR), 2))
place(b, 0.0, pad(["A3", "E4"], 1.6, rise=0.18, tau=0.4), 0.9)
place(b, 0.05, blip("E4", tau=0.25), 0.15)
write("ringback.wav", master(reverb(b, wet=0.3), L, -11))

def once(name, build, length, peak):
    """A sound played once: hall, filters, a faded end."""
    b = np.zeros((int((length + 3) * SR), 2)); build(b)
    x = reverb(b, wet=0.3)
    x = sosfilt(butter(2, 60 / (SR / 2), btype="high", output="sos"), x, axis=0)
    x = sosfilt(butter(2, 4200 / (SR / 2), output="sos"), x, axis=0)[: int((length + 1.5) * SR)]
    k = int(0.4 * SR); x[-k:] *= np.linspace(1, 0, k)[:, None] ** 2
    write(name, x / np.abs(x).max() * 10 ** (peak / 20))

def join(b):
    for i, note in enumerate(["A4", "C#5", "E5"]):
        place(b, i * 0.1, blip(note, tau=0.14, glide=0.03), 0.45, pan=-0.3 + 0.3 * i)
        place(b, i * 0.1, marimba(note[:-1] + str(int(note[-1]) - 1), soft=0.4), 0.18)
once("join.wav", join, 1.0, -4)
once("joined.wav", lambda b: (place(b, 0, blip("E4", tau=0.1, glide=0.03), 0.5), place(b, 0.11, blip("A4", tau=0.16, glide=0.03), 0.5)), 0.6, -9)
once("left.wav", lambda b: (place(b, 0, blip("A4", tau=0.1), 0.5), place(b, 0.11, blip("E4", tau=0.16), 0.5)), 0.6, -9)

def hangup(b):
    for i, note in enumerate(["E4", "C#4", "A3"]):
        place(b, i * 0.12, blip(note, tau=0.13 + 0.05 * i), 0.45, pan=0.3 - 0.3 * i)
        place(b, i * 0.12, marimba(note[:-1] + str(int(note[-1]) - 1), soft=0.3), 0.15)
once("hangup.wav", hangup, 1.0, -6)

def message(b):
    place(b, 0, blip("E5", tau=0.10, glide=0.04), 0.40, pan=-0.15)
    place(b, 0, marimba("E4", soft=0.4), 0.20)
    place(b, 0.13, blip("A5", tau=0.16, glide=0.04), 0.34, pan=0.15)
    place(b, 0.13, marimba("A4", soft=0.4), 0.16)
once("message.wav", message, 0.8, -8)
