#!/usr/bin/env python3
# Generates the Meet call sounds (our own, synthesized from scratch):
#
#   ring.wav      incoming call: a soft mallet arpeggio over a major-seventh
#                 chord with a short answer phrase, played in a loop
#   ringback.wav  outgoing call while the other side rings: a warm, quiet
#                 double pulse, played in a loop
#
#   python3 scripts/meet-sounds.py [more output folders …]
#
# Writes apps/ondura/src/apps/meet/sounds/ (used by the Meet window and by
# the background process through include_bytes!). Ondura Server's web app
# carries the same files (crates/server/src/webmail/sounds/): pass that
# folder as an argument to update both. Only the standard library is used.
import math, os, struct, sys, wave

RATE = 24000
OUT = [os.path.join(os.path.dirname(__file__), "..", "apps", "ondura", "src", "apps", "meet", "sounds")] + sys.argv[1:]

def hz(note):
    """Frequency of a note like 'D5' or 'F#4'."""
    names = {"C": -9, "D": -7, "E": -5, "F": -4, "G": -2, "A": 0, "B": 2}
    n = names[note[0]] + (1 if "#" in note else 0) + 12 * (int(note[-1]) - 4)
    return 440 * 2 ** (n / 12)

def mallet(buf, at, note, vol):
    """A soft mallet: a sine with a quickly fading bright partial, a gentle
    attack and a long, smooth decay."""
    f = hz(note)
    start, n = int(at * RATE), int(1.6 * RATE)
    for i in range(n):
        if start + i >= len(buf):
            break
        t = i / RATE
        env = min(1, t / 0.006) * math.exp(-t * 3.2)
        bright = math.exp(-t * 18)
        s = math.sin(2 * math.pi * f * t + 0.8 * bright * math.sin(2 * math.pi * f * 2 * t))
        s += 0.18 * bright * math.sin(2 * math.pi * f * 4.01 * t)
        s += 0.10 * math.exp(-t * 6) * math.sin(2 * math.pi * f * 2 * t)
        buf[start + i] += vol * env * s

def pad(buf, at, notes, length, vol):
    """A warm, rounded pulse: sines with a touch of second harmonic that swell
    in and fade out again."""
    start, n = int(at * RATE), int(length * RATE)
    for i in range(n):
        if start + i >= len(buf):
            break
        t = i / RATE
        env = math.sin(math.pi * min(1, t / 0.09) / 2) ** 2 * math.exp(-max(0, t - 0.09) * 4.5)
        s = 0
        for note in notes:
            f = hz(note)
            s += math.sin(2 * math.pi * f * t) + 0.22 * math.sin(2 * math.pi * f * 2 * t)
        buf[start + i] += vol * env * s / len(notes)

def space(buf, delay, feedback, mix):
    """A soft echo (low-passed feedback delay) for a bit of room."""
    d, lp, out = int(delay * RATE), 0.0, list(buf)
    line = [0.0] * len(buf)
    for i in range(len(buf)):
        back = line[i - d] if i >= d else 0.0
        lp += 0.35 * (back - lp)
        line[i] = buf[i] + feedback * lp
        out[i] = buf[i] + mix * lp
    return out

def seamless(buf, tail):
    """Lets the end fold over the start so the loop has no click or gap."""
    n = int(tail * RATE)
    body, rest = buf[:-n], buf[-n:]
    for i, v in enumerate(rest):
        body[i] += v
    return body

def write(name, buf, peak):
    top = max(abs(v) for v in buf) or 1
    data = b"".join(struct.pack("<h", int(max(-1, min(1, v / top * peak)) * 32767)) for v in buf)
    for folder in OUT:
        os.makedirs(folder, exist_ok=True)
        with wave.open(os.path.join(folder, name), "wb") as w:
            w.setnchannels(1)
            w.setsampwidth(2)
            w.setframerate(RATE)
            w.writeframes(data)

# Incoming: rising Dmaj7 arpeggio, a short answer a moment later, then rest.
# One loop is 3.6 s (+1 s of tail folded onto the start).
ring = [0.0] * int(4.6 * RATE)
for i, note in enumerate(["D5", "F#5", "A5", "C#6"]):
    mallet(ring, 0.00 + i * 0.105, note, 0.55 - i * 0.04)
for i, note in enumerate(["E5", "A5", "F#5"]):
    mallet(ring, 0.78 + i * 0.13, note, 0.38)
write("ring.wav", seamless(space(ring, 0.27, 0.32, 0.35), 1.0), 0.80)

# Outgoing: two quiet pulses of an open fifth, then rest. 3.0 s per loop.
back = [0.0] * int(3.8 * RATE)
pad(back, 0.00, ["A4", "E5"], 1.2, 0.5)
pad(back, 0.42, ["B4", "F#5"], 1.2, 0.42)
write("ringback.wav", seamless(space(back, 0.22, 0.2, 0.25), 0.8), 0.45)
