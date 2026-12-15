"""Makes the mod's sounds, from nothing but maths: python3 tools/make-sounds.py"""
import math, os, random, struct, wave

RATE = 44100
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'sounds')
random.seed(7)
note = lambda n: 440 * 2 ** ((n - 69) / 12)  # MIDI number to Hz


def tone(buf, at, dur, hz, amp, partials=((1, 1),), attack=0.006, decay=4.0, vibrato=0.0):
    """Adds a note; `hz` is a number or a function of time 0..1. It always fades to silence at its end."""
    phase, n = 0.0, int(dur * RATE)
    for i in range(n):
        t = i / RATE
        f = hz(i / n) if callable(hz) else hz
        phase += 2 * math.pi * f * (1 + vibrato * math.sin(2 * math.pi * 6 * t)) / RATE
        env = min(1, t / attack) * math.exp(-decay * t / dur) * min(1, (n - i) / (0.03 * RATE))
        k = int(at * RATE) + i
        if k < len(buf):
            buf[k] += amp * env * sum(a * math.sin(m * phase) for m, a in partials)


def noise(buf, at, dur, amp, smooth):
    """Adds a burst of soft noise."""
    y, n = 0.0, int(dur * RATE)
    for i in range(n):
        y += (random.uniform(-1, 1) - y) * smooth
        k = int(at * RATE) + i
        if k < len(buf):
            buf[k] += amp * y * min(1, i / 200) * math.exp(-5 * i / n)


def save(name, buf, peak):
    top = max(abs(x) for x in buf)
    tail = int(0.02 * RATE)
    for i in range(tail):
        buf[-1 - i] *= i / tail
    with wave.open(os.path.join(OUT, name + '.wav'), 'wb') as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(RATE)
        w.writeframes(b''.join(struct.pack('<h', int(x / top * peak * 32767)) for x in buf))


blank = lambda s: [0.0] * int(s * RATE)
CHIP = ((1, 1), (3, 0.28), (5, 0.1))          # a soft square, like an old game
BELL = ((1, 1), (2, 0.35), (4.02, 0.12))
SOFT = ((1, 1), (2, 0.12))

# a W: a little fanfare climbing to a held chord
b = blank(1.5)
for i, n in enumerate((67, 72, 76)):
    tone(b, i * 0.11, 0.16, note(n), 0.5, CHIP, decay=2)
for n, a in ((79, 0.55), (76, 0.3), (72, 0.3), (60, 0.35)):
    tone(b, 0.36, 1.1, note(n), a, CHIP, decay=3.2)
save('win', b, 0.5)

# a long task is done: two bell notes over a bouncing bass
b = blank(1.4)
for at, n in ((0, 48), (0.17, 55), (0.34, 60)):
    tone(b, at, 0.2, note(n), 0.5, SOFT, decay=3)
tone(b, 0.17, 0.5, note(79), 0.45, BELL, decay=5)
tone(b, 0.34, 1.0, note(84), 0.55, BELL, decay=5)
save('done', b, 0.5)

# something failed: four sighing steps down, the last one sagging
b = blank(1.7)
for i, n in enumerate((62, 61, 60)):
    tone(b, i * 0.24, 0.25, note(n), 0.5, CHIP, attack=0.02, decay=1.2)
tone(b, 0.72, 0.95, lambda t: note(59 - 2.2 * t * t), 0.55, CHIP, attack=0.02, decay=2, vibrato=0.012)
save('sad', b, 0.4)

# a trick: one springy hop
b = blank(0.3)
tone(b, 0, 0.28, lambda t: 330 + 560 * math.sin(math.pi * 0.62 * t), 0.6, SOFT, decay=3.5)
save('trick', b, 0.4)

# a power-up: a charge that climbs for 1.5 s, as the drawing does, then the burst
b = blank(2.6)
for k in range(15):
    tone(b, k * 0.1, 0.11, lambda t, k=k: 150 * 2 ** ((k + t) / 6.5), 0.12 + k * 0.022, CHIP, decay=1.2)
noise(b, 1.5, 0.9, 1.6, 0.08)
tone(b, 1.5, 0.9, lambda t: 130 - 70 * t, 0.7, SOFT, decay=3.5)
for n in (72, 79, 84):
    tone(b, 1.5, 1.05, note(n), 0.2, CHIP, decay=3.5)
save('power', b, 0.5)

# goodnight: three slow music-box notes coming down
b = blank(2.1)
for at, n in ((0, 76), (0.38, 72), (0.76, 67)):
    tone(b, at, 1.3, note(n), 0.5, BELL, attack=0.012, decay=5)
save('sleep', b, 0.3)
