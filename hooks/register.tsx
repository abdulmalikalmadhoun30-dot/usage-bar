import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMeasureInput, SessionUsage } from 'claude-code'

import type { GuideTab, Mood, Outfit, Snapshot } from '../types'

const snapshot = atom({ plugin: 'usage-bar', key: 'snapshot' } as const, null)
const now = atom({ plugin: 'usage-bar', key: 'now' } as const, 0)
const isRewriting = atom({ plugin: 'usage-bar', key: 'isRewriting' } as const, false)
const clawdPress = atom({ plugin: 'usage-bar', key: 'clawdPress' } as const, { count: 0, isActive: false })

/** Whether the list of Clawd's reactions is open over the bar. */
const guideOpen = atom({ plugin: 'usage-bar', key: 'guideOpen' } as const, false)
/** Which part of it shows. The parts are short enough to fit without scrolling, which the band does badly. */
const guideTab = atom({ plugin: 'usage-bar', key: 'guideTab' } as const, 'you')

/** What Clawd wears, and whether his sounds play: your choices, kept across chats in the store. */
const outfit = atom({ plugin: 'usage-bar', key: 'outfit' } as const, 'none')
const ownOutfit = atom({ plugin: 'usage-bar', key: 'ownOutfit' } as const, null)
const isSoundOn = atom({ plugin: 'usage-bar', key: 'isSoundOn' } as const, true)

const clawdWaiting = atom({ plugin: 'usage-bar', key: 'clawdWaiting' } as const, false)

/** A tool running longer than this (a render, a build, a long command) has Clawd sit back and wait. */
const WAIT_AFTER_MS = 2_000
/** The tool calls running now, by id. */
const runningTools = new Set<number>()
let nextToolId = 0

/** A short reaction to how the work went: sad when something fails, a dance when a long task is done. */
const clawdMoment = atom({ plugin: 'usage-bar', key: 'clawdMoment' } as const, { count: 0, kind: null })
const MOMENT_MS = { sad: 20_000, dancing: 20_000 } as const
/** A turn that ran at least this long is worth a dance when it is answered. */
const LONG_TURN_MS = 60_000
/** The main turn running now, and when it began. */
let runningTurn: { id: string; since: number } | undefined
/** Any ring this full has Clawd sweating while he would otherwise be happy. */
const NEARLY_FULL = 90

const lastActive = atom({ plugin: 'usage-bar', key: 'lastActive' } as const, 0)

/** With nothing from you for this long, and Claude not working, Clawd falls asleep. */
const SLEEP_AFTER_MS = 3 * 60_000
/** When activity was last written down; writes closer together than this are skipped, so typing stays cheap. */
let lastStamp = 0
const STAMP_EVERY_MS = 10_000

const clawdW = atom({ plugin: 'usage-bar', key: 'clawdW' } as const, { count: 0, isActive: false })
const clawdWriting = atom({ plugin: 'usage-bar', key: 'clawdWriting' } as const, false)
/** You count as writing until this long after your last keystroke. */
const WRITING_FOR_MS = 1_500
/** When you last typed, in $.clock.now() ms. */
let lastEditAt = 0

/** The reaction you picked from the list, playing now whatever else goes on. */
const clawdShow = atom({ plugin: 'usage-bar', key: 'clawdShow' } as const, { count: 0, mood: null })
const SHOW_MS = 20_000

const clawdNap = atom({ plugin: 'usage-bar', key: 'clawdNap' } as const, false)

/** Whether a message tells Clawd to sleep: "sleep", "go to sleep", "nap", "goodnight", "gn clawd". */
function isSleepWord(text: string): boolean {
  const t = text.toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim()
  return /^((go to )?(sleep|bed)|nap|take a nap|good ?night|gn)( clawd| claude| buddy)?$/.test(t)
}

/** Counts the times a fade ended with another mood waiting, so the backdrop draws again. */
const fadeEnds = atom({ plugin: 'usage-bar', key: 'fadeEnds' } as const, 0)
/** What the window shows: the layer, when it came in, when its fade is over, and the picture it is drawn as. */
let shown: { layer: string; alt: string; since: number; fadedAt: number; picture: string } | undefined
let isRedrawDue = false
const turnRunning = atom({ plugin: 'usage-bar', key: 'turnRunning' } as const, false)

/** How long the W celebration plays. */
const W_MS = 15_000

/** Whether a message is a W ("w", "W!!", "big w", "that's a w", "w claude"), and not "w/" for "with". */
function isW(text: string): boolean {
  const t = text.toLowerCase().replace(/w\//g, ' with ').replace(/[^a-z' ]/g, ' ').replace(/\s+/g, ' ').trim()
  return /^(w+|(big|huge|massive|giant|absolute|another|easy|ez) w+|(that'?s|thats|what|such) an? w+|w+ (claude|clawd|bro|man|dude|fr|lol))$/.test(t)
}

/** How long a trick plays after Clawd is pressed. */
const CLAWD_TRICK_MS = 2_000

const TICK_MS = 30_000
const MASTER_MODEL = 'opus'

const MASTER_SYSTEM = `You rewrite a draft prompt that a person is about to send to Claude Code, an AI coding agent working in their project.

Turn the draft into a stronger, more ambitious prompt that will get a markedly better result:
- Keep the person's intent, facts, names, paths and constraints exactly; never invent requirements that contradict them.
- State the goal and what "done" looks like, concretely and checkably.
- Raise the ambition: ask for the complete, polished version rather than the minimum, including edge cases, tests or verification, and the follow-through a senior engineer would do.
- Add useful structure (context, requirements, constraints, deliverables) only where it helps; stay readable.
- Write in the person's voice, as instructions to the agent, in the draft's language.

Reply with the rewritten prompt only: no preamble, no quotes, no commentary.`

function toSnapshot(u: SessionUsage | SessionMeasureInput): Snapshot {
  const limit = (kind: string) =>
    u.rateLimits.find(r => r.kind === kind)?.percentUsed ?? null

  return {
    context: u.context.percent ?? null,
    fiveHour: limit('five_hour'),
    sevenDay: limit('seven_day'),
    cacheExpiresAt: u.promptCache?.isWarm ? (u.promptCache.expiresAt ?? null) : null,
  }
}

function tone(percent: number): string {
  if (percent >= 80) return '#e5484d'
  if (percent >= 50) return '#f5a524'
  return '#30a46c'
}

function ringSvg(percent: number | null): string {
  const r = 7
  const c = 2 * Math.PI * r
  const p = Math.max(0, Math.min(100, percent ?? 0))
  const arc = (p / 100) * c
  const color = percent === null ? '#8888' : tone(p)

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 18 18">` +
    `<circle cx="9" cy="9" r="${r}" fill="none" stroke="#8884" stroke-width="2.5"/>` +
    `<circle cx="9" cy="9" r="${r}" fill="none" stroke="${color}" stroke-width="2.5" ` +
    `stroke-linecap="round" stroke-dasharray="${arc.toFixed(2)} ${c.toFixed(2)}" ` +
    `transform="rotate(-90 9 9)"/></svg>`
  )
}

/** A key of the bar: every button is drawn on one, so they match. */
const keySvg = (width: number, isLit: boolean, inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="28" viewBox="0 0 ${width} 28" fill="none" stroke-linecap="round" stroke-linejoin="round">` +
  `<rect x="1" y="1" width="${width - 2}" height="26" rx="7" fill="#ffffff" fill-opacity="${isLit ? 0.14 : 0.06}" stroke="#ffffff" stroke-opacity="${isLit ? 0.28 : 0.16}"/>` +
  `${inner}</svg>`
const KEY_INK = '#f4f1ec'
const KEY_DIM = '#a5a0a8'

/** The list's tabs and its Close. */
const wordSvg = (word: string, width: number, isLit: boolean) =>
  keySvg(width, isLit,
    `<text x="${width / 2}" y="18.500" text-anchor="middle" font-family="-apple-system, system-ui, sans-serif" font-size="13" font-weight="500" fill="${isLit ? KEY_INK : KEY_DIM}">${word}</text>`)
const GUIDE_TABS: readonly { id: GuideTab; name: string; width: number }[] = [
  { id: 'outfits', name: 'Outfits', width: 70 },
  { id: 'you', name: 'Reactions to you', width: 126 },
  { id: 'claude', name: 'Reactions to Claude', width: 146 },
]

/** The mute button: a speaker with sound waves, or dimmed and crossed out in red. */
const speakerSvg = (isOn: boolean) => {
  const ink = isOn ? KEY_INK : KEY_DIM
  return keySvg(28, isOn,
    `<path d="M7 11.500H9.800L13.800 8V20L9.800 16.500H7Z" fill="${ink}" stroke="${ink}" stroke-width="1.400"/>` +
      (isOn
        ? `<path d="M17 11.300Q18.900 14 17 16.700M19.600 9Q23 14 19.600 19" stroke="${ink}" stroke-width="1.700"/>`
        : `<path d="M17.300 11.500L22.300 16.500M22.300 11.500L17.300 16.500" stroke="#ff6b6b" stroke-width="2"/>`))
}

/** The Master prompt button: a spark that turns while the draft is being rewritten. */
const MASTER_WIDTH = 126
const masterSvg = (isBusy: boolean) =>
  keySvg(MASTER_WIDTH, !isBusy,
    `<g transform="translate(16 14)"><path d="M0 -6Q0.900 -0.900 6 0Q0.900 0.900 0 6Q-0.900 0.900 -6 0Q-0.900 -0.900 0 -6Z" fill="#e88a68">` +
      (isBusy ? `<animateTransform attributeName="transform" type="rotate" values="0;360" dur="1.2s" repeatCount="indefinite"/>` : '') +
      `</path></g>` +
      `<text x="28" y="18.500" font-family="-apple-system, system-ui, sans-serif" font-size="13" font-weight="500" fill="${isBusy ? KEY_DIM : KEY_INK}">${isBusy ? 'Rewriting…' : 'Master prompt'}</text>`)

const CLAWD = '#d97757'
const CLAWD_EYE = '#1f1e1d'
const LOOP = 'repeatCount="indefinite"'
const ONCE = 'fill="freeze"'

const rect = (x: number, y: number, w: number, h: number, fill: string, inner = '') =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}">${inner}</rect>`
const anim = (attr: string, values: string, dur: string, extra = LOOP) =>
  `<animate attributeName="${attr}" values="${values}" dur="${dur}" ${extra}/>`
const move = (type: string, values: string, dur: string, extra = LOOP) =>
  `<animateTransform attributeName="transform" type="${type}" values="${values}" dur="${dur}" ${extra}/>`
/** A group that runs one transform animation over what it holds. */
const g = (animation: string, inner: string) => `<g>${animation}${inner}</g>`
/** The size of his drawings in the bar: 2.4 px a step, with headroom for a hat. */
const ART = { width: 72, height: 32 }
const svg = (inner: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${ART.width}" height="${ART.height}" viewBox="0 -1.350 30 13.350" shape-rendering="crispEdges">${inner}</svg>`

/** Shown from `from` to `to` of a loop or one-shot `dur` (fractions), hidden otherwise. */
const between = (from: number, to: number, dur: string, extra = LOOP) =>
  `<animate attributeName="opacity" values="0;1;0" keyTimes="0;${from};${to}" calcMode="discrete" dur="${dur}" ${extra}/>`

const blink = anim('height', '2;2;0.3;2', '3.5s', `keyTimes="0;0.92;0.96;1" ${LOOP}`) +
  anim('y', '1;1;1.85;1', '3.5s', `keyTimes="0;0.92;0.96;1" ${LOOP}`)
const blinkDown = anim('height', '1.5;1.5;0.3;1.5', '2.8s', `keyTimes="0;0.9;0.95;1" ${LOOP}`) +
  anim('y', '2;2;2.6;2', '2.8s', `keyTimes="0;0.9;0.95;1" ${LOOP}`)

const roundEyes = (inner = blink) => rect(3, 1, 1, 2, CLAWD_EYE, inner) + rect(7, 1, 1, 2, CLAWD_EYE, inner)
/** ^ ^ : Clawd smiling with his eyes. */
const happyEye = (x: number) =>
  rect(x - 0.5, 1.6, 0.6, 0.6, CLAWD_EYE) + rect(x, 1, 1, 0.6, CLAWD_EYE) + rect(x + 0.9, 1.6, 0.6, 0.6, CLAWD_EYE)
const happyEyes = happyEye(3) + happyEye(7)

const walkingLegs =
  rect(2, 5, 1, 2, CLAWD, anim('height', '2;1;2', '0.45s')) +
  rect(4, 5, 1, 2, CLAWD, anim('height', '1;2;1', '0.45s')) +
  rect(6, 5, 1, 2, CLAWD, anim('height', '2;1;2', '0.45s')) +
  rect(8, 5, 1, 2, CLAWD, anim('height', '1;2;1', '0.45s'))
const standingLegs = [2, 4, 6, 8].map(x => rect(x, 5, 1, 2, CLAWD)).join('')

/** Where a drawing takes Clawd's outfit: `dress` puts it here, on his 11 x 7 grid or on the backdrops' small one. */
const WORN = '<!--worn-->'
const WORN_TINY = '<!--worn-tiny-->'

/** What he can wear, drawn on his 11 x 7 grid, where his head spans 1 to 10 and its top is 0. */
const OUTFITS: Record<Exclude<Outfit, 'own'>, { name: string; art: string }> = {
  none: { name: 'Nothing', art: '' },
  crown: {
    name: 'Crown',
    art:
      `<path d="M2 0.3 L1.6 -2.4 L3.6 -1.1 L5.5 -3 L7.4 -1.1 L9.4 -2.4 L9 0.3 Z" fill="#f5c542"/><rect x="2" y="-0.4" width="7" height="0.7" fill="#d99a1c"/>` +
      `<circle cx="1.6" cy="-2.4" r="0.4" fill="#ffe58a"/><circle cx="5.5" cy="-3" r="0.45" fill="#ffe58a"/><circle cx="9.4" cy="-2.4" r="0.4" fill="#ffe58a"/>` +
      `<circle cx="5.5" cy="-0.9" r="0.5" fill="#e5484d"/><circle cx="3.4" cy="-0.5" r="0.35" fill="#4a9eff"/><circle cx="7.6" cy="-0.5" r="0.35" fill="#4a9eff"/>`,
  },
  shades: {
    name: 'Sunglasses',
    art:
      `<path d="M1 1 H10 V1.6 H9.2 V2.6 Q9.200 3.300 8.500 3.300 H6.700 Q6 3.300 6 2.600 V1.700 H5 V2.600 Q5 3.300 4.300 3.300 H2.500 Q1.800 3.300 1.800 2.600 V1.600 H1 Z" fill="#15141a"/>` +
      `<path d="M2.400 2.700 L3.400 1.500 H4 L3 2.700 Z M6.600 2.700 L7.600 1.500 H8.200 L7.200 2.700 Z" fill="#8fc2ff" opacity="0.8"/>`,
  },
  wizard: {
    name: 'Wizard hat',
    art:
      `<path d="M2.400 -0.200 L4.600 -3 Q5.600 -4 7.800 -3.300 Q6.900 -3 7.100 -2.400 L8.600 -0.200 Z" fill="#5b3fb5"/><ellipse cx="5.500" cy="0" rx="5.400" ry="0.650" fill="#472f94"/>` +
      `<path d="M2.700 -0.600 H8.300 L8 -1.100 H3.100 Z" fill="#f5c542"/>` +
      `<g fill="#ffe58a"><circle cx="5.200" cy="-2.300" r="0.350">${anim('opacity', '1;0.2;1', '1.4s')}</circle><circle cx="6.700" cy="-1.600" r="0.300">${anim('opacity', '0.2;1;0.2', '1.4s')}</circle></g>`,
  },
  santa: {
    name: 'Santa hat',
    art:
      `<path d="M1.800 0 Q3 -3.400 6.400 -3 Q9.800 -2.600 10.700 0.500 L9.700 0.800 Q9 -0.800 8.600 -0.300 L8.800 0 Z" fill="#d6333a"/>` +
      `<rect x="1.200" y="-0.500" width="8" height="1" rx="0.500" fill="#f6f4ee"/><circle cx="10.400" cy="1" r="0.750" fill="#f6f4ee"/>`,
  },
  cowboy: {
    name: 'Cowboy hat',
    art:
      `<path d="M2.900 -0.300 Q2.900 -3 4.200 -2.900 Q5.500 -2.200 6.800 -2.900 Q8.100 -3 8.100 -0.300 Z" fill="#8a5a2f"/><rect x="2.850" y="-0.950" width="5.300" height="0.600" fill="#3d2412"/>` +
      `<path d="M-0.600 -1.300 Q0.800 -0.100 5.500 -0.400 Q10.200 -0.100 11.600 -1.300 Q10.800 0.700 5.500 0.600 Q0.200 0.700 -0.600 -1.300 Z" fill="#a06c3b"/>`,
  },
  pirate: {
    name: 'Pirate hat',
    art:
      `<path d="M0.200 0.300 Q0.400 -1.600 2.200 -1.700 Q3.400 -3.400 5.500 -3.400 Q7.600 -3.400 8.800 -1.700 Q10.600 -1.600 10.800 0.300 Q5.500 -0.900 0.200 0.300 Z" fill="#1d1b24" stroke="#f5c542" stroke-width="0.250"/>` +
      `<g fill="#f6f4ee"><circle cx="5.500" cy="-2" r="0.750"/><rect x="5.050" y="-1.600" width="0.900" height="0.600"/></g><circle cx="5.200" cy="-2" r="0.200" fill="#1d1b24"/><circle cx="5.800" cy="-2" r="0.200" fill="#1d1b24"/>`,
  },
  headphones: {
    name: 'Headphones',
    art:
      `<path d="M0.900 1.800 V0.600 Q0.900 -1.300 5.500 -1.300 Q10.100 -1.300 10.100 0.600 V1.800" fill="none" stroke="#d9dce6" stroke-width="0.800"/>` +
      `<rect x="-0.100" y="0.900" width="1.800" height="2.600" rx="0.600" fill="#4a9eff"/><rect x="9.300" y="0.900" width="1.800" height="2.600" rx="0.600" fill="#4a9eff"/>` +
      `<rect x="1.200" y="1.200" width="0.500" height="2" fill="#2b2a33"/><rect x="9.300" y="1.200" width="0.500" height="2" fill="#2b2a33"/>`,
  },
}
const OUTFIT_IDS = Object.keys(OUTFITS) as (keyof typeof OUTFITS)[]

/** A drawing or a scene with Clawd wearing `art` wherever he is in it. */
const dress = (picture: string, art: string) =>
  picture
    .replaceAll(WORN, art && `<g shape-rendering="geometricPrecision">${art}</g>`)
    .replaceAll(WORN_TINY, art && `<g transform="translate(0 -7) scale(0.890) translate(-5.500 0)">${art}</g>`)

/** Clawd on his 11 x 7 grid: body, arms, eyes, legs and what he wears. */
const clawd = (o: { eyes: string; armL?: string; armR?: string; armY?: number; legs?: string; isBare?: boolean }) =>
  rect(1, 0, 9, 5, CLAWD) +
  rect(0, o.armY ?? 2, 1, 2, CLAWD, o.armL ?? '') +
  rect(10, o.armY ?? 2, 1, 2, CLAWD, o.armR ?? '') +
  o.eyes +
  (o.legs ?? standingLegs) +
  (o.isBare ? '' : WORN)

const heart = (x: number, y: number, fill = '#e5484d') =>
  `<g transform="translate(${x} ${y}) scale(0.6)">` +
  rect(0, 0, 1, 1, fill) + rect(2, 0, 1, 1, fill) + rect(0, 1, 3, 1, fill) + rect(1, 2, 1, 1, fill) + `</g>`
const sparkle = (x: number, y: number, fill = '#f5d76e') =>
  `<g transform="translate(${x} ${y}) scale(0.5)">` +
  rect(1, 0, 1, 3, fill) + rect(0, 1, 3, 1, fill) + `</g>`

/** Idle: he strolls back and forth, hops for joy with a heart, and wiggles. */
const CLAWD_IDLE = svg(
  g(
    move('translate', '2 4;9 4;9 4;17 4;17 4;9 4;9 4;2 4;2 4', '9s', `keyTimes="0;0.15;0.27;0.42;0.55;0.7;0.8;0.95;1" ${LOOP}`),
    // a heart while he hops
    `<g opacity="0">${between(0.17, 0.27, '9s')}` +
      g(move('translate', '0 0;0 0;0 -2.5;0 -2.5', '9s', `keyTimes="0;0.17;0.27;1" ${LOOP}`), heart(4.6, -1.5)) +
      `</g>` +
      g(
        move('translate', '0 0;0 0;0 -2.2;0 0;0 -1.5;0 0;0 0', '9s', `keyTimes="0;0.17;0.19;0.21;0.23;0.25;1" ${LOOP}`),
        g(
          move('rotate', '0 5.5 7;0 5.5 7;-12 5.5 7;12 5.5 7;-12 5.5 7;12 5.5 7;0 5.5 7;0 5.5 7', '9s', `keyTimes="0;0.44;0.46;0.48;0.5;0.52;0.54;1" ${LOOP}`),
          g(
            move('translate', '0 0;0 -0.5;0 0', '0.45s'),
            clawd({
              eyes:
                `<g>${anim('opacity', '1;0;1;0;1', '9s', `keyTimes="0;0.15;0.27;0.42;0.55" calcMode="discrete" ${LOOP}`)}${roundEyes()}</g>` +
                `<g opacity="0">${anim('opacity', '0;1;0;1;0', '9s', `keyTimes="0;0.15;0.27;0.42;0.55" calcMode="discrete" ${LOOP}`)}${happyEyes}</g>`,
              armL: anim('y', '2;1;2', '0.9s'),
              armR: anim('y', '2;1;2', '0.9s', `begin="0.45s" ${LOOP}`),
              legs: walkingLegs,
            }),
          ),
        ),
      ),
  ),
)

/** Pressed: three tricks in turn, each played once. */
const CLAWD_TRICKS = [
  // a jump for joy, arms up, then hearts
  svg(
    g(
      move('translate', '9.5 4;9.5 4.8;9.5 2;9.5 4;9.5 4.5;9.5 4;9.5 4', '1.8s', `keyTimes="0;0.12;0.38;0.6;0.68;0.76;1" ${ONCE}`),
      clawd({
        eyes: happyEyes,
        armL: anim('y', '2;2;0;0', '1.8s', `keyTimes="0;0.12;0.3;1" ${ONCE}`),
        armR: anim('y', '2;2;0;0', '1.8s', `keyTimes="0;0.12;0.3;1" ${ONCE}`),
      }),
    ) +
      `<g opacity="0">${between(0.6, 1, '1.8s', ONCE)}` +
      g(move('translate', '0 0;0 -3', '1.8s', `keyTimes="0;1" ${ONCE}`), heart(7, 3) + heart(15, 1.5) + heart(22, 3)) +
      `</g>`,
  ),
  // a dance, swaying side to side, with sparkles
  svg(
    g(
      move('translate', '9.5 4;8.3 3.6;9.5 4;10.7 3.6;9.5 4', '0.6s', LOOP),
      g(
        move('rotate', '0 5.5 7;-12 5.5 7;0 5.5 7;12 5.5 7;0 5.5 7', '0.6s', LOOP),
        clawd({ eyes: happyEyes, armL: anim('y', '0;1;0', '0.3s'), armR: anim('y', '1;0;1', '0.3s'), legs: walkingLegs }),
      ),
    ) +
      [sparkle(6, 2), sparkle(23, 3), sparkle(8, 8), sparkle(21, 8)]
        .map((s, i) => `<g opacity="0">${anim('opacity', '0;1;0', '0.6s', `begin="${(i * 0.15).toFixed(2)}s" ${LOOP}`)}${s}</g>`)
        .join(''),
  ),
  // a big wave hello
  svg(
    g(
      move('translate', '9.5 4;9.5 3.6;9.5 4', '0.5s'),
      clawd({ eyes: happyEyes, armR: '<set attributeName="opacity" to="0"/>' }) +
        g(move('rotate', '-30 10.5 3;20 10.5 3;-30 10.5 3', '0.4s'), rect(10, -1, 1, 3, CLAWD)),
    ) +
      `<text x="24" y="5" font-family="Menlo, monospace" font-size="4" font-weight="bold" fill="${CLAWD}">hi!</text>`,
  ),
]

/** The spinner Claude Code shows while it works. */
const SPINNER = ['·', '✢', '✳', '✶', '✻', '✽', '✻', '✶', '✳', '✢']

/** Every few seconds he stops typing to sip his coffee: the loop's length and the sip's share of it. */
const SIP_LOOP = '7s'
const SIP_KEYS = `keyTimes="0;0.72;0.9" calcMode="discrete" dur="${SIP_LOOP}" ${LOOP}`
const duringSip = `<animate attributeName="opacity" values="0;1;0" ${SIP_KEYS}/>`
const outsideSip = `<animate attributeName="opacity" values="1;0;1" ${SIP_KEYS}/>`
/** The mug's path up to his face and back, and its tilt as he drinks. */
const MUG_KEYS = `keyTimes="0;0.7;0.74;0.86;0.9;1" ${LOOP}`

/** Working: he types at a laptop, sips his coffee now and then, with Claude's spinner turning beside him. */
const CLAWD_WORKING = svg(
  `<g transform="translate(8 3)">` +
    g(
      move('translate', '0 0;0 0.3;0 0', '0.3s'),
      clawd({
        eyes:
          `<g>${outsideSip}${rect(3, 2, 1, 1.5, CLAWD_EYE, blinkDown) + rect(7, 2, 1, 1.5, CLAWD_EYE, blinkDown)}</g>` +
          // eyes closed in bliss while he sips
          `<g opacity="0">${duringSip}${happyEyes}</g>`,
        armY: 3,
        armL: anim('y', '3;4;3', '0.3s'),
        armR: anim('y', '4;3;4', '0.3s') + outsideSip,
      }) +
        // his right arm, raised to hold the mug
        `<g opacity="0">${duringSip}${rect(10, 1.2, 1, 2.2, CLAWD)}</g>`,
    ) +
    `</g>` +
    // keystrokes flying up from the keyboard
    [10.5, 13, 15.5]
      .map((x, i) =>
        rect(x, 6, 0.6, 0.6, i === 1 ? '#ffffff' : CLAWD,
          anim('y', '6;2.5', '0.9s', `begin="${(i * 0.3).toFixed(1)}s" ${LOOP}`) +
          anim('opacity', '1;0', '0.9s', `begin="${(i * 0.3).toFixed(1)}s" ${LOOP}`)),
      )
      .join('') +
    `<g shape-rendering="geometricPrecision">` +
    // the screen's light flickering on his face
    rect(9, 3.4, 9, 3, '#ffffff', anim('opacity', '0.05;0.16;0.08;0.18;0.05', '1.6s')) +
    // the lid: a dark rim, a silver back, a sheen along the top
    `<rect x="9" y="6" width="9.4" height="5.2" rx="0.6" fill="#8e8c86"/>` +
    `<rect x="9.3" y="6.3" width="8.8" height="4.6" rx="0.4" fill="#cfcdc6"/>` +
    `<rect x="9.3" y="6.3" width="8.8" height="1.1" rx="0.4" fill="#e6e4de"/>` +
    // Claude's mark on the lid, glowing
    `<g transform="translate(13.7 8.8)" fill="${CLAWD}">${anim('opacity', '1;0.45;1', '1.6s')}` +
    [0, 45, 90, 135].map(a => `<rect x="-0.22" y="-1" width="0.44" height="2" rx="0.2" transform="rotate(${a})"/>`).join('') +
    `</g>` +
    // the hinge and the keyboard base in front
    `<rect x="9.2" y="11" width="9" height="0.35" fill="#5f5e5a"/>` +
    `<path d="M7 11.3 H20.4 L21.4 12 H6 Z" fill="#a9a7a0"/>` +
    `<rect x="7" y="11.3" width="13.4" height="0.2" fill="#e6e4de"/>` +
    // his coffee mug, lifted to his face for a sip, steaming while it rests
    g(
      move('translate', '0 0;0 0;-2.3 -4.2;-2.3 -4.2;0 0;0 0', SIP_LOOP, MUG_KEYS),
      g(
        move('rotate', '0 21.3 10.3;0 21.3 10.3;-30 21.3 10.3;-30 21.3 10.3;0 21.3 10.3;0 21.3 10.3', SIP_LOOP, MUG_KEYS),
        `<rect x="20.5" y="9.4" width="1.6" height="1.9" rx="0.25" fill="#f0eee8"/>` +
          `<rect x="21.8" y="9.8" width="0.7" height="1" rx="0.35" fill="none" stroke="#f0eee8" stroke-width="0.3"/>` +
          `<rect x="20.5" y="10.1" width="1.6" height="0.35" fill="${CLAWD}"/>`,
      ),
    ) +
    `<g>${outsideSip}` +
    [20.9, 21.6]
      .map((x, i) =>
        `<rect x="${x}" y="8.6" width="0.25" height="0.8" rx="0.12" fill="#ffffff" opacity="0">` +
        anim('y', '8.6;6.6', '1.6s', `begin="${i * 0.8}s" ${LOOP}`) +
        anim('opacity', '0;0.7;0', '1.6s', `begin="${i * 0.8}s" ${LOOP}`) +
        `</rect>`,
      )
      .join('') +
    `</g>` +
    `</g>` +
    SPINNER.map((glyph, i) =>
      `<text x="25" y="8" font-size="7" text-anchor="middle" fill="${CLAWD}" opacity="0">` +
      `<animate attributeName="opacity" values="${SPINNER.map((_, j) => (j === i ? 1 : 0)).join(';')}" calcMode="discrete" dur="1.2s" ${LOOP}/>` +
      `${glyph}</text>`,
    ).join(''),
)

/** Waiting: a long task is running, so he leans back from the laptop, glances around, drums his
 * fingers and thinks "..." while an hourglass drains and flips beside him. */
const CLAWD_WAITING = svg(
  `<g transform="translate(8 3)">` +
    g(
      move('translate', '0 0;0 -0.25;0 0', '1.8s'),
      clawd({
        eyes:
          rect(3, 1.5, 1, 1.5, CLAWD_EYE, anim('x', '3;2.5;2.5;3.5;3.5;3', '4s', `keyTimes="0;0.15;0.4;0.55;0.85;1" calcMode="discrete" ${LOOP}`) + blinkDown) +
          rect(7, 1.5, 1, 1.5, CLAWD_EYE, anim('x', '7;6.5;6.5;7.5;7.5;7', '4s', `keyTimes="0;0.15;0.4;0.55;0.85;1" calcMode="discrete" ${LOOP}`) + blinkDown),
        armY: 3,
        // drumming his fingers
        armR: anim('y', '3;3.5;3;3.5;3;3', '1.2s', `keyTimes="0;0.1;0.2;0.3;0.4;1" ${LOOP}`),
      }),
    ) +
    `</g>` +
    // thinking dots, one after another
    [0, 1, 2]
      .map(i => rect(19 + i * 0.9, 2, 0.6, 0.6, '#cfcdc6',
        `<animate attributeName="opacity" values="0;1;1;0" keyTimes="0;${(0.2 + i * 0.2).toFixed(1)};0.85;1" calcMode="discrete" dur="2s" ${LOOP}/>`))
      .join('') +
    `<g shape-rendering="geometricPrecision">` +
    `<rect x="9" y="6" width="9.4" height="5.2" rx="0.6" fill="#8e8c86"/>` +
    `<rect x="9.3" y="6.3" width="8.8" height="4.6" rx="0.4" fill="#cfcdc6"/>` +
    `<rect x="9.3" y="6.3" width="8.8" height="1.1" rx="0.4" fill="#e6e4de"/>` +
    `<g transform="translate(13.7 8.8)" fill="${CLAWD}" opacity="0.6">` +
    [0, 45, 90, 135].map(a => `<rect x="-0.22" y="-1" width="0.44" height="2" rx="0.2" transform="rotate(${a})"/>`).join('') +
    `</g>` +
    `<rect x="9.2" y="11" width="9" height="0.35" fill="#5f5e5a"/>` +
    `<path d="M7 11.3 H20.4 L21.4 12 H6 Z" fill="#a9a7a0"/>` +
    `<rect x="7" y="11.3" width="13.4" height="0.2" fill="#e6e4de"/>` +
    // the mug, resting
    `<rect x="20.5" y="9.4" width="1.6" height="1.9" rx="0.25" fill="#f0eee8"/>` +
    `<rect x="21.8" y="9.8" width="0.7" height="1" rx="0.35" fill="none" stroke="#f0eee8" stroke-width="0.3"/>` +
    `<rect x="20.5" y="10.1" width="1.6" height="0.35" fill="${CLAWD}"/>` +
    // the hourglass: sand drains from the top bulb to the bottom, then it flips
    g(
      move('rotate', '0 25 7.55;0 25 7.55;180 25 7.55', '3s', `keyTimes="0;0.85;1" ${LOOP}`),
      `<path d="M23.8 5.1 H26.2 L25.15 7.55 L26.2 10 H23.8 L24.85 7.55 Z" fill="#ffffff22" stroke="#cfcdc6" stroke-width="0.2"/>` +
        `<g transform="translate(25 7.35)"><g>${move('scale', '1;0;0', '3s', `keyTimes="0;0.8;1" ${LOOP}`)}` +
        `<path d="M-0.85 -2 H0.85 L0 0 Z" fill="${CLAWD}"/></g></g>` +
        `<g transform="translate(25 9.85)"><g>${move('scale', '0;1;1', '3s', `keyTimes="0;0.8;1" ${LOOP}`)}` +
        `<path d="M-0.95 0 H0.95 L0 -1.7 Z" fill="${CLAWD}"/></g></g>` +
        `<rect x="24.92" y="7.45" width="0.16" height="2.3" fill="${CLAWD}">` +
        `<animate attributeName="opacity" values="1;0;0" keyTimes="0;0.8;1" calcMode="discrete" dur="3s" ${LOOP}/></rect>` +
        `<rect x="23.4" y="4.6" width="3.2" height="0.5" rx="0.2" fill="#a9a7a0"/>` +
        `<rect x="23.4" y="10" width="3.2" height="0.5" rx="0.2" fill="#a9a7a0"/>`,
    ) +
    `</g>`,
)

/** Asleep: you've been away, so he dozes in a nightcap, breathing slowly, a bubble swelling and Zzz drifting up. */
const CLAWD_ASLEEP = svg(
  `<g transform="translate(9.5 4)">` +
    g(
      move('translate', '0 0;0 0.35;0 0', '3s'),
      `<g transform="rotate(6 5.5 7)">` +
        clawd({
          eyes: rect(2.6, 2.3, 1.7, 0.35, CLAWD_EYE) + rect(6.6, 2.3, 1.7, 0.35, CLAWD_EYE),
          armY: 3,
          // in bed he wears his nightcap
          isBare: true,
        }) +
        `<g shape-rendering="geometricPrecision">` +
        // the nightcap, drooping over to one side, with a pompom
        `<path d="M1.6 0.2 Q4.6 -3.4 8.8 -1.8 Q11.4 -0.8 12 1.3 L10.7 1.4 Q10 -0.1 8.6 0.2 Z" fill="#4a6fd8"/>` +
        `<rect x="1.4" y="-0.25" width="7.6" height="0.7" rx="0.3" fill="#f0eee8"/>` +
        `<circle cx="11.6" cy="1.7" r="0.65" fill="#f0eee8"/>` +
        // a sleep bubble, swelling and shrinking with each breath
        `<circle cx="5.5" cy="4.1" r="0.3" fill="#bfe9ff" fill-opacity="0.55" stroke="#ffffff" stroke-width="0.1">` +
        anim('r', '0.25;0.95;0.25', '3s') +
        `</circle>` +
        `</g>` +
        `</g>`,
    ) +
    `</g>` +
    ['z', 'z', 'Z']
      .map((z, i) =>
        `<text x="21" y="4" font-family="Menlo, monospace" font-weight="bold" font-size="${2 + i * 0.6}" fill="#cfcdc6" opacity="0">` +
        anim('x', '21;24.5', '3s', `begin="${i}s" ${LOOP}`) +
        anim('y', '4;0.8', '3s', `begin="${i}s" ${LOOP}`) +
        anim('opacity', '0;1;0', '3s', `begin="${i}s" ${LOOP}`) +
        `${z}</text>`,
      )
      .join(''),
)

const POWER_BLUE = '#2f8fff'
const POWER_LIGHT = '#bfe9ff'
/** Starts `s` seconds in and keeps going: the powered-up loops, after the charge. */
const from = (s: number) => `begin="${s}s" ${LOOP}`
const at = (s: number) => `begin="${s}s" ${ONCE}`
/** Shown from `s` seconds in, for good. */
const appearAt = (s: number) => `<set attributeName="opacity" to="1" begin="${s}s" fill="freeze"/>`
const vanishAt = (s: number) => `<set attributeName="opacity" to="0" begin="${s}s" fill="freeze"/>`

/** A flame of the aura rising from his feet, flickering. */
const flame = (x: number, h: number, fill: string, delay: number) =>
  `<g transform="translate(${x} 11.6) scale(1 ${h})">` +
  `<g>${move('scale', '1 1;1.1 1.25;0.9 0.9;1 1', '0.3s', `begin="${delay}s" ${LOOP}`)}` +
  `<path d="M-1.2 0 Q-1.5 -2.6 0 -5.5 Q1.5 -2.6 1.2 0 Z" fill="${fill}"/></g></g>`

/** A crackle of lightning that flashes on and off. */
const bolt = (points: string, dur: number, delay: number) =>
  `<polyline points="${points}" fill="none" stroke="#e8fbff" stroke-width="0.25" stroke-linejoin="bevel" opacity="0">` +
  `<animate attributeName="opacity" values="0;1;0;0;1;0;0" calcMode="discrete" dur="${dur}s" begin="${delay}s" ${LOOP}/></polyline>`

/** Powered up: he crouches and shakes as energy rushes in, a flash and a shockwave burst out, a beam
 * of blue light shoots up, and he rises glowing blue, bigger, with fierce eyes, a roaring aura and
 * lightning crackling around him. The charge plays once; the powered-up state then loops. */
const CLAWD_POWER = svg(
  `<defs><filter id="glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.6"/></filter></defs>` +
    `<g shape-rendering="geometricPrecision">` +
    // the world darkens as he charges
    `<rect x="0" y="-2" width="30" height="14" fill="#06122b" opacity="0">${anim('opacity', '0;0.55;0.4', '1.6s', `keyTimes="0;0.85;1" ${ONCE}`)}</rect>` +
    // the beam of light, bursting up, then shimmering
    `<g opacity="0">${anim('opacity', '0;1;0.6', '0.8s', `keyTimes="0;0.15;1" ${at(1.4)}`)}${anim('opacity', '0.6;0.85;0.6', '0.3s', from(2.2))}` +
    `<rect x="10.5" y="-2" width="9" height="15" fill="${POWER_BLUE}" filter="url(#glow)" opacity="0.7"/>` +
    `<rect x="13.5" y="-2" width="3" height="15" fill="#e8f8ff">${anim('x', '13.5;13.9;13.5', '0.2s', from(2.2))}${anim('width', '3;2.2;3', '0.2s', from(2.2))}</rect>` +
    `</g>` +
    // the aura's flames, roaring up around him
    `<g opacity="0" filter="url(#glow)">${appearAt(1.5)}` +
    [[10, 1.1], [12, 1.5], [15, 1.8], [18, 1.5], [20, 1.1]].map(([x, h], i) => flame(x!, h!, POWER_BLUE, i * 0.07)).join('') +
    `</g>` +
    `<g opacity="0">${appearAt(1.5)}` +
    [[11.5, 0.9], [15, 1.3], [18.5, 0.9]].map(([x, h], i) => flame(x!, h!, POWER_LIGHT, 0.1 + i * 0.09)).join('') +
    `</g>` +
    // energy rushing in from all around while he charges
    `<g>${vanishAt(1.4)}` +
    [[1, 1], [29, 2], [2, 11], [28, 10], [15, -1], [6, 6], [24, 6]]
      .map(([x, y], i) =>
        `<rect width="0.5" height="0.5" fill="${POWER_LIGHT}">` +
        anim('x', `${x};15`, '0.45s', `begin="${(i * 0.06).toFixed(2)}s" repeatCount="3"`) +
        anim('y', `${y};6.5`, '0.45s', `begin="${(i * 0.06).toFixed(2)}s" repeatCount="3"`) +
        `</rect>`,
      )
      .join('') +
    `</g>` +
    `</g>` +
    // Clawd: crouch and shake, then rise and hover
    `<g>${move('translate', '9.5 4;9.5 4.6;9.5 4.6;9.5 3.3;9.5 3.6', '2.4s', `keyTimes="0;0.1;0.55;0.65;1" ${ONCE}`)}` +
    move('translate', '9.5 3.6;9.5 3.1;9.5 3.6', '1s', from(2.4)) +
    g(
      move('translate', '0 0;-0.25 0;0.25 0;0 0', '0.08s', 'repeatCount="17"') +
        move('translate', '0 0;-0.08 0;0.08 0;0 0', '0.07s', from(1.5)),
      // as he is: straining, eyes squeezed shut
      `<g>${vanishAt(1.5)}` +
        clawd({
          eyes: rect(2.4, 1.8, 2, 0.45, CLAWD_EYE) + rect(6.6, 1.8, 2, 0.45, CLAWD_EYE),
          armY: 3,
        }) +
        `</g>` +
        // powered up: bigger, glowing blue, fierce
        `<g opacity="0">${appearAt(1.5)}` +
        `<g transform="translate(5.5 3.5) scale(1.12) translate(-5.5 -3.5)" shape-rendering="geometricPrecision">` +
        `<rect x="0.4" y="-0.6" width="10.2" height="6.2" rx="0.8" fill="${POWER_LIGHT}" filter="url(#glow)"/>` +
        rect(1, 0, 9, 5, '#6cc0ff', anim('fill', '#6cc0ff;#a9e0ff;#6cc0ff', '0.5s', from(1.5))) +
        rect(1, 0, 9, 0.6, '#e8f8ff') +
        // arms flexed up
        rect(0, 0.6, 1, 2.4, '#6cc0ff') + rect(10, 0.6, 1, 2.4, '#6cc0ff') +
        // fierce eyes under angled brows, glowing
        rect(3, 1.5, 1, 1.4, '#0b1b3a') + rect(7, 1.5, 1, 1.4, '#0b1b3a') +
        rect(3.3, 1.8, 0.4, 0.4, '#e8fbff') + rect(7.3, 1.8, 0.4, 0.4, '#e8fbff') +
        `<path d="M2.3 0.55 L4.5 1.1 L4.5 1.55 L2.3 1.0 Z" fill="#0b1b3a"/>` +
        `<path d="M8.7 0.55 L6.5 1.1 L6.5 1.55 L8.7 1.0 Z" fill="#0b1b3a"/>` +
        // energy veins
        `<polyline points="1.6,4.4 2.4,3.6 2.0,3.0 2.9,2.4" fill="none" stroke="#e8fbff" stroke-width="0.18">` +
        `<animate attributeName="opacity" values="1;0.2;1" dur="0.35s" ${LOOP}/></polyline>` +
        `<polyline points="9.4,4.4 8.6,3.6 9.0,3.0 8.1,2.4" fill="none" stroke="#e8fbff" stroke-width="0.18">` +
        `<animate attributeName="opacity" values="0.2;1;0.2" dur="0.35s" ${LOOP}/></polyline>` +
        [2, 4, 6, 8].map(x => rect(x, 5, 1, 2, '#6cc0ff')).join('') +
        WORN +
        `</g>` +
        `</g>`,
    ) +
    `</g>` +
    `<g shape-rendering="geometricPrecision">` +
    // lightning crackling around him
    bolt('8,3 9,4.2 8.3,5 9.4,6.4', 0.7, 1.6) +
    bolt('22,2.5 21,3.8 21.8,4.6 20.6,6', 0.9, 1.75) +
    bolt('7.5,8 8.8,8.6 8.1,9.6 9.3,10.4', 1.1, 1.9) +
    bolt('22.5,8.2 21.2,8.8 22,9.8 20.8,10.6', 0.8, 2.05) +
    // sparks of light rising
    [8, 11, 14, 17, 20, 23]
      .map((x, i) =>
        `<rect x="${x}" y="11" width="0.4" height="0.9" fill="${POWER_LIGHT}" opacity="0">` +
        anim('y', '11;0', '0.9s', from(1.6 + i * 0.13)) +
        anim('opacity', '1;0', '0.9s', from(1.6 + i * 0.13)) +
        `</rect>`,
      )
      .join('') +
    // the shockwave and the flash as he transforms
    `<ellipse cx="15" cy="11" rx="0" ry="0" fill="none" stroke="${POWER_LIGHT}" stroke-width="0.4" opacity="0">` +
    anim('rx', '0;15', '0.6s', at(1.45)) + anim('ry', '0;2.2', '0.6s', at(1.45)) + anim('opacity', '1;0', '0.6s', at(1.45)) +
    `</ellipse>` +
    `<rect x="0" y="0" width="30" height="12" fill="#ffffff" opacity="0">${anim('opacity', '0;1;0', '0.5s', `keyTimes="0;0.25;1" ${at(1.35)}`)}</rect>` +
    `</g>`,
)

const CONFETTI = ['#f5c542', '#e5484d', '#30a46c', '#3e9bff', '#d97757', '#b07cff']

/** You sent a W: a big gold W pops up, he leans in to read it ("?" then "!"), then he celebrates,
 * hopping with his arms up under falling confetti while the W glows. Plays once. */
const CLAWD_W = svg(
  `<defs><filter id="wglow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="0.7"/></filter></defs>` +
    `<g shape-rendering="geometricPrecision">` +
    // the W: pops in, then pulses and glows once he gets it
    `<g transform="translate(22 6.8)"><g>` +
    move('scale', '0;1.35;0.9;1.05;1', '0.6s', `keyTimes="0;0.5;0.7;0.85;1" ${ONCE}`) +
    move('scale', '1;1.12;1', '0.4s', from(1.9)) +
    `<text x="0" y="3.2" text-anchor="middle" font-family="Arial Black, Helvetica, sans-serif" font-weight="900" font-size="9" fill="#ffe58a" filter="url(#wglow)" opacity="0">${appearAt(1.8)}W</text>` +
    `<text x="0" y="3.2" text-anchor="middle" font-family="Arial Black, Helvetica, sans-serif" font-weight="900" font-size="9" fill="#f5c542" stroke="#8a5a00" stroke-width="0.35" paint-order="stroke">W</text>` +
    `</g></g>` +
    [sparkle(16.5, 1.5), sparkle(27, 2.5), sparkle(26.5, 9.5)]
      .map((s, i) => `<g opacity="0">${anim('opacity', '0;1;0', '0.5s', from(1.9 + i * 0.17))}${s}</g>`)
      .join('') +
    `</g>` +
    // Clawd: leans in to read it, then hops for joy
    `<g transform="translate(4 4)">` +
    g(
      move('translate', '0 0;0 -2.2;0 0', '0.45s', from(1.8)),
      g(
        move('rotate', '0 5.5 7;0 5.5 7;10 5.5 7;10 5.5 7;0 5.5 7;0 5.5 7', '4s', `keyTimes="0;0.15;0.25;0.4;0.45;1" ${ONCE}`),
        clawd({
          eyes:
            // reading the W, eyes moving along it
            `<g>${vanishAt(1.8)}` +
            rect(3, 1, 1, 2, CLAWD_EYE, anim('x', '3;3;3.7;3.3;3.7;3.7', '4s', `keyTimes="0;0.15;0.25;0.32;0.38;1" ${ONCE}`)) +
            rect(7, 1, 1, 2, CLAWD_EYE, anim('x', '7;7;7.7;7.3;7.7;7.7', '4s', `keyTimes="0;0.15;0.25;0.32;0.38;1" ${ONCE}`)) +
            `</g>` +
            `<g opacity="0">${appearAt(1.8)}${happyEyes}</g>`,
          armL: anim('y', '2;0;1;0', '0.3s', from(1.8)),
          armR: anim('y', '0;1;0;0', '0.3s', from(1.8)),
        }) +
          // "?" while he reads, "!" when he gets it
          `<text x="5.5" y="-0.6" text-anchor="middle" font-family="Menlo, monospace" font-weight="bold" font-size="3.2" fill="#cfcdc6" opacity="0">` +
          `${appearAt(0.65)}${vanishAt(1.3)}?</text>` +
          `<text x="5.5" y="-0.6" text-anchor="middle" font-family="Menlo, monospace" font-weight="bold" font-size="3.6" fill="#f5c542" opacity="0">` +
          `${appearAt(1.3)}${vanishAt(1.9)}!</text>`,
      ),
    ) +
    `</g>` +
    // confetti
    `<g opacity="0">${appearAt(1.8)}` +
    Array.from({ length: 14 }, (_, i) =>
      `<rect x="${(1 + i * 2.1).toFixed(1)}" y="-2" width="0.6" height="0.35" fill="${CONFETTI[i % CONFETTI.length]}">` +
      anim('y', '-2;12.5', `${(1.1 + (i % 3) * 0.2).toFixed(1)}s`, from(1.8 + (i % 5) * 0.12)) +
      anim('x', `${(1 + i * 2.1).toFixed(1)};${(1.6 + i * 2.1).toFixed(1)};${(1 + i * 2.1).toFixed(1)}`, '0.5s', from(1.8)) +
      `</rect>`,
    ).join('') +
    `</g>`,
)

/** Writing: you're typing, so he takes notes on a notepad, pencil scribbling line by line while
 * he glances down at what you write. */
const NOTE_LINES = [3.6, 4.4, 3, 4]
const CLAWD_WRITING = svg(
  `<g transform="translate(5 4)">` +
    g(
      move('translate', '0 0;0 0.25;0 0', '1.6s'),
      clawd({
        eyes:
          rect(3, 1.4, 1, 1.6, CLAWD_EYE,
            anim('x', '3.5;3.5;3.2;3.5', '3.2s', `keyTimes="0;0.6;0.7;1" calcMode="discrete" ${LOOP}`) +
            anim('y', '1.6;1.6;2.2;1.6', '3.2s', `keyTimes="0;0.6;0.7;1" calcMode="discrete" ${LOOP}`)) +
          rect(7, 1.4, 1, 1.6, CLAWD_EYE,
            anim('x', '7.5;7.5;7.2;7.5', '3.2s', `keyTimes="0;0.6;0.7;1" calcMode="discrete" ${LOOP}`) +
            anim('y', '1.6;1.6;2.2;1.6', '3.2s', `keyTimes="0;0.6;0.7;1" calcMode="discrete" ${LOOP}`)),
        armR: anim('y', '2;2.4;2', '0.25s'),
      }),
    ) +
    `</g>` +
    `<g shape-rendering="geometricPrecision">` +
    // the notepad, its lines written one after another
    `<rect x="16.6" y="3.6" width="7" height="8" rx="0.3" fill="#f6f4ee"/>` +
    `<rect x="16.6" y="3.6" width="7" height="1" rx="0.3" fill="${CLAWD}"/>` +
    NOTE_LINES.map((w, i) =>
      `<rect x="17.4" y="${(5.6 + i * 1.4).toFixed(1)}" width="0" height="0.3" fill="#6b6964">` +
      anim('width', `0;0;${w};${w};0`, '3.2s', `keyTimes="0;${(i * 0.25).toFixed(2)};${(i * 0.25 + 0.2).toFixed(2)};0.97;1" ${LOOP}`) +
      `</rect>`,
    ).join('') +
    // the pencil, its tip running along each line, scribbling
    `<g transform="translate(17.4 5.75)">` +
    g(
      move('translate', '0 0;3.6 0;0 1.4;4.4 1.4;0 2.8;3 2.8;0 4.2;4 4.2;0 0', '3.2s',
        `keyTimes="0;0.2;0.25;0.45;0.5;0.7;0.75;0.95;1" ${LOOP}`),
      g(
        move('translate', '0 0;0.1 -0.25;0 0', '0.12s'),
        `<g transform="rotate(30)">` +
          `<rect x="-0.35" y="-4.2" width="0.7" height="3.4" fill="#f5c542"/>` +
          `<rect x="-0.35" y="-4.7" width="0.7" height="0.6" fill="#f09595"/>` +
          `<path d="M-0.35 -0.8 H0.35 L0 0 Z" fill="#e8d3b0"/>` +
          `<path d="M-0.12 -0.28 H0.12 L0 0 Z" fill="#2c2c2a"/>` +
          `</g>`,
      ),
    ) +
    `</g>` +
    `</g>`,
)

/** Sad: something failed, so he droops under his own little raincloud, a tear running down. */
const CLAWD_SAD = svg(
  `<g shape-rendering="geometricPrecision">` +
    // rain from the cloud, falling past him
    [9.5, 11.3, 13.4, 15.5, 17.6, 19.6]
      .map((x, i) =>
        `<rect x="${x}" y="2.6" width="0.3" height="1.1" rx="0.15" fill="#7fb4e8" opacity="0">` +
        anim('y', '2.6;10.8', '0.9s', `begin="${((i * 0.37) % 0.9).toFixed(2)}s" ${LOOP}`) +
        anim('opacity', '0;0.9;0.9;0', '0.9s', `begin="${((i * 0.37) % 0.9).toFixed(2)}s" ${LOOP}`) +
        `</rect>`,
      )
      .join('') +
    // a puddle growing at his feet
    `<ellipse cx="15" cy="11.75" rx="7" ry="0.3" fill="#7fb4e8" opacity="0.5">${anim('rx', '6.4;7.4;6.4', '1.8s')}</ellipse>` +
    `</g>` +
    `<g transform="translate(9.5 5)">` +
    g(
      move('translate', '0 0;0 0.3;0 0', '2.4s'),
      clawd({
        eyes:
          rect(3, 2, 1, 1.4, CLAWD_EYE) + rect(7, 2, 1, 1.4, CLAWD_EYE) +
          // brows tilted up in the middle
          `<path d="M2.4 1.7 L4.2 0.8 L4.2 1.2 L2.4 2.1 Z M8.6 1.7 L6.8 0.8 L6.8 1.2 L8.6 2.1 Z" fill="${CLAWD_EYE}" shape-rendering="geometricPrecision"/>` +
          `<rect x="3.2" y="3.3" width="0.6" height="0.8" rx="0.3" fill="#9fd0ff" shape-rendering="geometricPrecision">` +
          anim('y', '3.2;6.2', '1.6s') + anim('opacity', '1;1;0', '1.6s') + `</rect>`,
        // arms hanging
        armY: 3,
      }),
    ) +
    `</g>` +
    `<g shape-rendering="geometricPrecision" fill="#8b93a3">` +
    g(
      move('translate', '-0.4 0;0.4 0;-0.4 0', '4s'),
      `<circle cx="11.6" cy="1.7" r="1.2"/><circle cx="14" cy="1.4" r="1.4"/><circle cx="16.8" cy="1.3" r="1.3"/><circle cx="18.8" cy="1.8" r="1.1"/><rect x="10.6" y="1.6" width="9.2" height="1.3" rx="0.65"/>`,
    ) +
    `</g>`,
)

/** Dancing: a long task is done, so it is disco time: sunglasses, a mirror ball and a lit floor. */
const DISCO = ['#ff5fa2', '#ffd24a', '#4cd6a0', '#5aa9ff', '#b07cff']
const CLAWD_DANCING = svg(
  `<g shape-rendering="geometricPrecision">` +
    // coloured light sweeping from the ball
    DISCO.slice(0, 3)
      .map((c, i) =>
        `<g transform="translate(25 2.4)"><path d="M0 0 L-24 ${6 + i * 3} L-21 ${9 + i * 3} Z" fill="${c}" opacity="0.22">` +
        move('rotate', `${-8 + i * 4};${10 + i * 4};${-8 + i * 4}`, `${(1.6 + i * 0.5).toFixed(1)}s`) + `</path></g>`,
      )
      .join('') +
    `</g>` +
    // the floor, its tiles taking turns to light up
    Array.from({ length: 10 }, (_, i) =>
      rect(i * 3, 11, 3, 1, DISCO[i % DISCO.length]!, anim('opacity', i % 2 ? '0.9;0.3;0.9' : '0.3;0.9;0.3', '0.6s', `calcMode="discrete" ${LOOP}`)),
    ).join('') +
    `<g transform="translate(0 -1)">` +
    g(
      move('translate', '5 4;7 4;9 4;11 4;9 4;7 4;5 4', '2.4s'),
      g(
        move('translate', '0 0;0 -0.9;0 0', '0.3s'),
        g(
          move('rotate', '-7 5.5 7;7 5.5 7;-7 5.5 7', '0.6s'),
          clawd({
            eyes:
              rect(2.2, 1, 2.8, 1.6, CLAWD_EYE) + rect(6, 1, 2.8, 1.6, CLAWD_EYE) + rect(5, 1.2, 1, 0.5, CLAWD_EYE) +
              rect(2.6, 1.3, 0.8, 0.4, '#8fc2ff') + rect(6.4, 1.3, 0.8, 0.4, '#8fc2ff'),
            // one arm up, then the other
            armL: anim('y', '-1;3', '0.6s', `calcMode="discrete" ${LOOP}`),
            armR: anim('y', '3;-1', '0.6s', `calcMode="discrete" ${LOOP}`),
            legs: walkingLegs,
          }),
        ),
      ),
    ) +
    `</g>` +
    `<g shape-rendering="geometricPrecision">` +
    // the mirror ball
    `<rect x="24.9" y="-2" width="0.2" height="3" fill="#cfcdc6"/><circle cx="25" cy="2.6" r="1.8" fill="#aeb6c6"/>` +
    [[24, 1.8], [25.2, 1.4], [24.6, 2.8], [25.8, 2.4], [25.2, 3.6]]
      .map(([x, y], i) => `<rect x="${x}" y="${y}" width="0.6" height="0.6" fill="#ffffff">${anim('opacity', '0.2;1;0.2', '0.7s', `begin="${(i * 0.14).toFixed(2)}s" ${LOOP}`)}</rect>`)
      .join('') +
    // notes floating up
    ['♪', '♫']
      .map((n, i) =>
        `<text x="${1.5 + i * 19.5}" y="9" font-size="3.4" fill="${DISCO[i * 3]}" opacity="0">${n}` +
        anim('y', '9;2.5', '1.5s', `begin="${i * 0.7}s" ${LOOP}`) + anim('opacity', '0;1;0', '1.5s', `begin="${i * 0.7}s" ${LOOP}`) + `</text>`,
      )
      .join('') +
    `</g>`,
)

/** Sweating: a limit is nearly full, so he heats up, fanning himself while the thermometer nears the top. */
const CLAWD_SWEATING = svg(
  `<g transform="translate(6 4)">` +
    g(
      move('translate', '0 0;0.15 0;-0.15 0;0 0', '0.25s'),
      clawd({
        eyes:
          // wide eyes darting to the thermometer and back
          rect(2.6, 1, 1.6, 2, '#ffffff') + rect(6.6, 1, 1.6, 2, '#ffffff') +
          rect(3, 1.5, 0.8, 1, CLAWD_EYE, anim('x', '3;3.4;3.4;2.6;3', '2s', `calcMode="discrete" ${LOOP}`)) +
          rect(7, 1.5, 0.8, 1, CLAWD_EYE, anim('x', '7;7.4;7.4;6.6;7', '2s', `calcMode="discrete" ${LOOP}`)) +
          // flushed
          rect(1, 3, 9, 2, '#e5484d', anim('opacity', '0.15;0.6;0.15', '1.4s')),
        armR: anim('y', '1;2;1', '0.2s'),
      }) +
        // a paper fan, flapping
        `<g transform="translate(11.2 2)" shape-rendering="geometricPrecision"><g>${move('rotate', '-28;18;-28', '0.2s')}` +
        `<path d="M0 0 L-1.5 -3.2 Q0.6 -4.4 2.6 -2.9 Z" fill="#f6f4ee"/><path d="M0 0 L-0.5 -3.5 M0 0 L0.7 -3.7 M0 0 L1.8 -3.3" stroke="#e5484d" stroke-width="0.22"/></g></g>`,
    ) +
    `</g>` +
    `<g shape-rendering="geometricPrecision">` +
    // sweat flying off him
    [[8, 4, 4.5, 2], [10, 3.4, 8, 0.6], [14, 3.4, 15, 0.4], [7, 6, 3, 6.5]]
      .map(([x, y, x2, y2], i) =>
        `<circle cx="${x}" cy="${y}" r="0.45" fill="#7fc4ff" opacity="0">` +
        anim('cx', `${x};${x2}`, '0.8s', `begin="${(i * 0.2).toFixed(1)}s" ${LOOP}`) + anim('cy', `${y};${y2}`, '0.8s', `begin="${(i * 0.2).toFixed(1)}s" ${LOOP}`) +
        anim('opacity', '0;1;0', '0.8s', `begin="${(i * 0.2).toFixed(1)}s" ${LOOP}`) + `</circle>`,
      )
      .join('') +
    // the thermometer, nearly at the top
    `<rect x="24.6" y="0.6" width="2" height="9" rx="1" fill="#f6f4ee"/><circle cx="25.6" cy="10" r="1.8" fill="#f6f4ee"/><circle cx="25.6" cy="10" r="1.25" fill="#e5484d"/>` +
    `<rect x="25.1" y="2" width="1" height="8" rx="0.4" fill="#e5484d">${anim('y', '2.4;1.5;2.4', '1.4s')}${anim('height', '7.6;8.5;7.6', '1.4s')}</rect>` +
    [2, 3.6, 5.2, 6.8].map(y => `<rect x="26.9" y="${y}" width="0.9" height="0.25" fill="#cfcdc6"/>`).join('') +
    `</g>`,
)

/** Pressing Clawd plays these in turn; the power-up runs longer than the rest. */
const ALL_TRICKS = [...CLAWD_TRICKS, CLAWD_POWER]
const POWER_MS = 12_000
const trickMs = (count: number) =>
  (count - 1) % ALL_TRICKS.length === ALL_TRICKS.length - 1 ? POWER_MS : CLAWD_TRICK_MS

/** Every reaction, and how to get it: what a right-click on the bar lists. */
const REACTIONS = [
  { to: 'you', mood: 'happy', name: 'Happy', how: 'Just leave him be', art: CLAWD_IDLE },
  { to: 'you', mood: 'trick', name: 'Trick', how: 'Click him (he knows 3)', art: CLAWD_TRICKS[1]! },
  { to: 'you', mood: 'power', name: 'Power-up', how: 'Every 4th click, or Master prompt', art: CLAWD_POWER },
  { to: 'claude', mood: 'working', name: 'Working', how: 'Send Claude a task', art: CLAWD_WORKING },
  { to: 'claude', mood: 'waiting', name: 'Waiting', how: 'A step takes over 2 seconds', art: CLAWD_WAITING },
  { to: 'you', mood: 'writing', name: 'Taking notes', how: 'Type in the prompt box', art: CLAWD_WRITING },
  { to: 'you', mood: 'asleep', name: 'Asleep', how: 'Send "gn", or be away 3 min', art: CLAWD_ASLEEP },
  { to: 'you', mood: 'celebrate', name: 'Celebrating', how: 'Send "w"', art: CLAWD_W },
  { to: 'claude', mood: 'dancing', name: 'Dancing', how: 'A task over 1 min finishes', art: CLAWD_DANCING },
  { to: 'claude', mood: 'sad', name: 'Sad', how: 'A step fails', art: CLAWD_SAD },
  { to: 'claude', mood: 'sweating', name: 'Sweating', how: 'Any ring reaches 90%', art: CLAWD_SWEATING },
] as const

/** Backdrops: a full-window place behind the app for each of Clawd's moods, with a tiny Clawd in it. Built once, here. */
let seed = 7
const rnd = () => ((seed = (seed * 16807) % 2147483647), seed / 2147483647)
const n1 = (v: number) => String(Math.round(v * 10) / 10)
const span = (min: number, max: number) => min + rnd() * (max - min)
const many = (count: number, make: (i: number) => string) => Array.from({ length: count }, (_, i) => make(i)).join('')
const stops = (colors: readonly (readonly [number, string, number?])[]) =>
  colors.map(([at, color, op = 1]) => `<stop offset="${at}" stop-color="${color}" stop-opacity="${op}"/>`).join('')
const down = (id: string, colors: readonly (readonly [number, string, number?])[]) =>
  `<linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">${stops(colors)}</linearGradient>`
const round = (id: string, colors: readonly (readonly [number, string, number?])[]) => `<radialGradient id="${id}">${stops(colors)}</radialGradient>`

let layers = 0
/**
 * One place, as a layer two of which fit in one picture: its ids, classes and keyframes carry its own prefix, and every
 * animation's delay is written `~seconds~`, so `playedFor` can open it any way into its loops.
 */
const scene = (sky: readonly (readonly [number, string])[], css: string, defs: string, body: string) => {
  const own = `s${++layers}-`
  const style = `.a{transform-box:fill-box;transform-origin:center;animation-iteration-count:infinite}${css}`
    .replace(/\.([a-zA-Z]\w*)\{/g, `.${own}$1{`)
    .replace(/@keyframes (\w+)/g, `@keyframes ${own}$1`)
    .replace(/animation-name:(\w+)/g, `animation-name:${own}$1`)
    .replace(/animation:(\w+)([^;}]*)/g, `animation:${own}$1$2;animation-delay:~0~`)
  const drawn = (`<defs>${down('sky', sky)}${defs}</defs><rect width="1600" height="1000" fill="url(#sky)"/>` + body)
    .replace(/ id="/g, ` id="${own}`)
    .replace(/url\(#/g, `url(#${own}`)
    .replace(/class="([^"]*)"/g, (_, names: string) => `class="${names.trim().split(/\s+/).map(name => own + name).join(' ')}"`)
    .replace(/animation-delay:-([\d.]+)s/g, 'animation-delay:~$1~')
  return `<style>${style}</style>${drawn}`
}
/** A layer as it looks once it has played for this many seconds. */
const playedFor = (layer: string, seconds: number) => layer.replace(/~([\d.]+)~/g, (_, s: string) => `-${(Number(s) + seconds).toFixed(2)}s`)
const FADE_MS = 1400
/** The picture for the window: a place, fading in over the one before it, which plays on from where it was. */
const backdropPicture = (layer: string, before?: { layer: string; seconds: number }) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1000" preserveAspectRatio="xMidYMid slice">` +
  (before === undefined
    ? playedFor(layer, 0)
    : `<style>.fade-in{animation:fade-in ${FADE_MS}ms ease-in-out both}@keyframes fade-in{from{opacity:0}to{opacity:1}}` +
      `.gone{animation:gone ${FADE_MS + 200}ms linear both}@keyframes gone{0%,99%{visibility:visible}100%{visibility:hidden}}</style>` +
      `<g class="gone">${playedFor(before.layer, before.seconds)}</g><g class="fade-in">${playedFor(layer, 0)}</g>`) +
  `</svg>`
/** One thing's own pace: how long its loop is, and how far into it the scene opens. */
const pace = (dur: number) => `style="animation-duration:${n1(dur)}s;animation-delay:-${n1(rnd() * dur)}s"`
const disc = (id: string, x: number, y: number, r: number, cls = '') => `<circle class="a ${cls}" cx="${x}" cy="${y}" r="${r}" fill="url(#${id})"/>`

/** A line of hills. It repeats every 1600, so a strip two windows wide can slide forever. */
const ridge = (y: number, height: number, waves: readonly number[], fill: string, width = 1600) => {
  const shift = waves.map(() => rnd() * 6.283)
  let d = `M0 1000`
  for (let x = 0; x <= width; x += 20) {
    const h = waves.reduce((sum, w, i) => sum + Math.sin((x / 1600) * 6.28319 * w + (shift[i] ?? 0)) / (i + 1), 0)
    d += `L${x} ${n1(y - h * height)}`
  }
  return `<path d="${d}L${width} 1000Z" fill="${fill}"/>`
}
/** Sharp mountains, from peak to valley and back. */
const peaks = (y: number, height: number, step: number, fill: string, inkDelay = -1) => {
  let d = `M-40 1000L-40 ${y}`
  for (let x = 0; x <= 1700; x += step) d += `L${n1(x + span(-0.2, 0.2) * step)} ${n1(y - height * span(0.55, 1))}L${n1(x + step / 2)} ${n1(y - height * span(0, 0.3))}`
  const ink = inkDelay < 0 ? '' : `<path class="ink" pathLength="100" d="${d.replace('M-40 1000L', 'M')}" fill="none" stroke="#f0a381" stroke-width="3.500" stroke-linejoin="round" stroke-linecap="round" style="animation-delay:-${inkDelay}s"/>`
  return `<path d="${d}L1740 1000Z" fill="${fill}"/>${ink}`
}
const pine = (x: number, y: number, h: number, fill: string) =>
  `<path d="M${n1(x)} ${n1(y - h)}l${n1(h * 0.16)} ${n1(h * 0.36)}h${n1(-h * 0.06)}l${n1(h * 0.14)} ${n1(h * 0.32)}h${n1(-h * 0.06)}l${n1(h * 0.14)} ${n1(h * 0.34)}h${n1(-h * 0.64)}l${n1(h * 0.14)} ${n1(-h * 0.34)}h${n1(-h * 0.06)}l${n1(h * 0.14)} ${n1(-h * 0.32)}h${n1(-h * 0.06)}z" fill="${fill}"/>`
const starfield = (count: number, depth: number) => {
  const still = ['', '', '', '']
  const twinkling = many(count, i => {
    const x = n1(rnd() * 1600), y = n1(rnd() * depth), r = span(0.7, 2.1)
    if (i % 3 === 0) return `<circle class="a tw" cx="${x}" cy="${y}" r="${n1(r)}" fill="#fff" opacity="0.7" ${pace(span(5, 10))}/>`
    still[i % 4] += `M${x} ${y}h0`
    return ''
  })
  return still.map((d, i) => `<path d="${d}" stroke="#fff" stroke-width="${n1(1.6 + i * 0.8)}" stroke-linecap="round" opacity="${n1(0.7 - i * 0.1)}"/>`).join('') + twinkling
}
const TWINKLE = '.tw{animation-name:tw;animation-timing-function:ease-in-out}@keyframes tw{0%,100%{opacity:0.15}50%{opacity:0.95}}'
const risers = (count: number, make: () => string, minS: number, maxS: number) =>
  many(count, () => `<g class="a rise" ${pace(span(minS, maxS))}>${make()}</g>`)
const RISE = '.rise{animation-name:rise;animation-timing-function:linear}@keyframes rise{from{transform:translateY(0)}to{transform:translateY(-1150px)}}'
const SWAY = (name: string, dx: number, dy: number, s: number) =>
  `.${name}{animation:${name} ${s}s ease-in-out infinite alternate}@keyframes ${name}{from{transform:translate(0,0)}to{transform:translate(${dx}px,${dy}px)}}`
const PULSE = (name: string, from: number, to: number, s: number) =>
  `.${name}{animation:${name} ${s}s ease-in-out infinite alternate}@keyframes ${name}{from{opacity:${from}}to{opacity:${to}}}`
/** The spinner's star, Claude's mark, as rounded bars. */
const star = (x: number, y: number, size: number, fill: string, cls: string) =>
  `<g transform="translate(${x} ${y})"><g class="a ${cls}" fill="${fill}">` +
  [0, 30, 60, 90, 120, 150].map(a => `<rect x="${n1(-size * 0.055)}" y="${-size / 2}" width="${n1(size * 0.11)}" height="${size}" rx="${n1(size * 0.055)}" transform="rotate(${a})"/>`).join('') +
  `</g></g>`
/** Clawd, small and far away, standing with his feet at x, y. */
const tiny = (x: number, y: number, s: number, fill: string, eyes: string, cls = '') =>
  `<g transform="translate(${x} ${y}) scale(${s})"><g class="a ${cls}"><path d="M-4 -7H4V-5H5.500V-3.500H4V-2H3V0H2V-2H1V0H0.300V-2H-0.300V0H-1V-2H-2V0H-3V-2H-4V-3.500H-5.500V-5H-4Z" fill="${fill}"/>${eyes}${WORN_TINY}</g></g>`
const eyesOpen = '<path d="M-2.500 -5.500h1v1.500h-1zM1.500 -5.500h1v1.500h-1z" fill="#1f1e1d"/>'
const eyesShut = '<path d="M-2.800 -4.600h1.600v.5h-1.600zM1.200 -4.600h1.600v.5h-1.600z" fill="#1f1e1d"/>'
const BOB = '.bob{animation:bob 2.4s ease-in-out infinite alternate}@keyframes bob{from{transform:translateY(0)}to{transform:translateY(-0.800px)}}'

/** A long warm sunset, the hills sliding by as if he were out for a walk. */
const SCENE_HAPPY = scene(
  [[0, '#1b1230'], [0.35, '#4a1f3d'], [0.6, '#93402f'], [0.78, '#d97757']],
  RISE + BOB + PULSE('sun', 0.75, 1, 7) + SWAY('c1', 130, 0, 60) + SWAY('c2', -170, 0, 75) + TWINKLE +
    '.slide{animation:slide linear infinite}@keyframes slide{from{transform:translateX(0)}to{transform:translateX(-1600px)}}' +
    '.birds{animation:birds 48s linear infinite}@keyframes birds{from{transform:translate(1750px,60px)}to{transform:translate(-300px,-40px)}}',
  round('halo', [[0, '#ffc98a', 0.75], [0.35, '#f08a5a', 0.35], [1, '#d97757', 0]]) +
    down('disc', [[0, '#ffe3b0'], [1, '#f2935c']]) + down('near', [[0, '#1d0f1c'], [1, '#0d080e']]) +
    down('mid', [[0, '#4d2130'], [1, '#1f0f1b']]) + down('far', [[0, '#7c3530'], [1, '#3a1a28']]),
  starfield(45, 300) + disc('halo', 1240, 520, 520, 'sun') + '<circle cx="1240" cy="520" r="112" fill="url(#disc)"/>' +
    ['c1', 'c2'].map((c, i) => `<g class="a ${c}" fill="#ffb08a" opacity="${i ? 0.16 : 0.24}">` +
      many(5, () => { const x = span(60, 1400), y = span(210, 500), w = span(160, 340); return `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="11" rx="5.500"/><rect x="${n1(x + w * 0.2)}" y="${n1(y - 13)}" width="${n1(w * 0.5)}" height="11" rx="5.500"/>` }) + '</g>').join('') +
    `<g class="birds" fill="none" stroke="#2a1220" stroke-width="4" stroke-linecap="round">${[[0, 260], [46, 284], [98, 270], [70, 316]].map(([x, y]) => `<path d="M${x} ${y}q9 -11 18 0q9 -11 18 0"/>`).join('')}</g>` +
    ridge(650, 46, [1, 3, 5], 'url(#far)') +
    `<g class="slide" style="animation-duration:150s">${ridge(740, 42, [2, 3, 7], 'url(#mid)', 3200)}</g>` +
    tiny(1330, 848, 9, '#d97757', eyesOpen, 'bob') + ridge(850, 22, [1, 2], 'url(#near)') +
    risers(20, () => `<circle cx="${n1(rnd() * 1600)}" cy="1060" r="${n1(span(1.5, 4))}" fill="#ffcf9e" opacity="${n1(span(0.3, 0.8))}"/>`, 18, 34),
)

/** A city working late: windows going on and off, code rising between the towers, Claude's star for a moon. */
const towers = (base: number, minH: number, maxH: number, fill: string, lit: number) => {
  const panes = new Map<string, string>()
  let out = ''
  for (let x = -10; x < 1600; ) {
    const w = span(62, 125), h = span(minH, maxH), top = base - h
    out += `<rect x="${n1(x)}" y="${n1(top)}" width="${n1(w)}" height="${n1(1000 - top)}" fill="${fill}"/>`
    if (rnd() > 0.6) out += `<rect x="${n1(x + w / 2)}" y="${n1(top - 44)}" width="3" height="46" fill="${fill}"/>`
    for (let wy = top + 18; lit > 0 && wy < base + 60; wy += 26) for (let wx = x + 12; wx < x + w - 16; wx += 21)
      if (rnd() < lit) {
        const moves = rnd() < 0.09
        const own = moves ? pace(span(9, 20)) : ''
        const look = `fill="${rnd() < 0.72 ? '#ffb27d' : '#8fc2ff'}" opacity="${n1(span(0.3, 0.8))}"`
        if (moves) out += `<rect class="a win" ${own} x="${n1(wx)}" y="${n1(wy)}" width="9" height="13" ${look}/>`
        else panes.set(look, `${panes.get(look) ?? ''}M${Math.round(wx)} ${Math.round(wy)}h9v13h-9z`)
      }
    x += w + span(-4, 16)
  }
  // the still windows go over every tower: each tower's own stay on its own front
  return out + [...panes].map(([look, d]) => `<path d="${d}" ${look}/>`).join('')
}
const SCENE_WORKING = scene(
  [[0, '#070b18'], [0.55, '#14203c'], [0.85, '#33304f']],
  RISE + TWINKLE + BOB + PULSE('halo', 0.6, 1, 6) + '.spin{animation:spin 40s linear infinite}@keyframes spin{to{transform:rotate(360deg)}}' +
    '.win{animation-name:win}@keyframes win{0%,45%{opacity:0.75}52%,94%{opacity:0.08}100%{opacity:0.75}}',
  round('g1', [[0, '#f09a76', 0.55], [0.3, '#d97757', 0.25], [1, '#d97757', 0]]) + round('g2', [[0, '#e0805f', 0.4], [1, '#e0805f', 0]]),
  starfield(70, 480) + disc('g1', 1320, 210, 380, 'halo') + star(1320, 210, 190, '#ec9472', 'spin') +
    `<ellipse cx="800" cy="900" rx="1100" ry="330" fill="url(#g2)"/>` + towers(760, 130, 330, '#1a2544', 0) +
    risers(20, () => {
      const x = span(30, 1480), w = span(30, 90)
      return `<g opacity="${n1(span(0.3, 0.6))}"><rect x="${n1(x)}" y="1060" width="${n1(w)}" height="5" rx="2.500" fill="#ec9472"/><rect x="${n1(x + w + 8)}" y="1060" width="${n1(w * 0.6)}" height="5" rx="2.500" fill="#8fc2ff"/><rect x="${n1(x + 16)}" y="1074" width="${n1(w * 0.9)}" height="5" rx="2.500" fill="#b9c3dd"/></g>`
    }, 22, 38) + towers(830, 90, 270, '#0b1124', 0.45) +
    disc('g2', 1318, 560, 110, 'halo') + tiny(1312, 580, 8, '#d97757', eyesOpen, 'bob') + '<path d="M1336 580l7 -30h34l-7 30z" fill="#c9d2e3"/><path d="M1322 576h50v6h-50z" fill="#8b97b3"/>',
)

/** A desert at dusk, and one big hourglass standing in it. */
const SCENE_WAITING = scene(
  [[0, '#0d1226'], [0.45, '#33254a'], [0.72, '#8a4a4a'], [0.86, '#d18a55']],
  TWINKLE + BOB + PULSE('breathe', 0.45, 0.9, 8) +
    '.drain{animation:drain 24s linear infinite;transform-origin:50% 100%}@keyframes drain{0%{transform:scaleY(1);opacity:1}92%{transform:scaleY(0.05);opacity:1}96%{transform:scaleY(0.05);opacity:0}97%{transform:scaleY(1);opacity:0}100%{transform:scaleY(1);opacity:1}}' +
    '.fill{animation:fill 24s linear infinite;transform-origin:50% 100%}@keyframes fill{0%{transform:scaleY(0.05);opacity:1}92%{transform:scaleY(1);opacity:1}96%{transform:scaleY(1);opacity:0}97%{transform:scaleY(0.05);opacity:0}100%{transform:scaleY(0.05);opacity:1}}' +
    '.grain{animation:grain 1.6s linear infinite}@keyframes grain{from{transform:translateY(0)}to{transform:translateY(120px)}}' +
    '.dust{animation:dust linear infinite}@keyframes dust{from{transform:translateX(-200px)}to{transform:translateX(1900px)}}',
  round('g1', [[0, '#ffc98a', 0.6], [0.4, '#f5a05a', 0.22], [1, '#f5a05a', 0]]) + down('sand', [[0, '#ffd08c'], [1, '#e08b4e']]) +
    down('wood', [[0, '#8a4d33'], [1, '#4c2620']]) + down('d1', [[0, '#8f4a42'], [1, '#4a2533']]) + down('d2', [[0, '#5b2c36'], [1, '#2a1524']]) + down('d3', [[0, '#2f1826'], [1, '#150c16']]) +
    '<clipPath id="up"><path d="M-104 -196C-104 -84 -10 -50 -7 0H7C10 -50 104 -84 104 -196Z"/></clipPath><clipPath id="low"><path d="M-104 196C-104 84 -10 50 -7 0H7C10 50 104 84 104 196Z"/></clipPath><clipPath id="neck"><rect x="-4" y="-2" width="8" height="150"/></clipPath>',
  starfield(60, 420) + disc('g1', 1290, 540, 480, 'breathe') + ridge(720, 34, [1, 2, 3], 'url(#d1)') + ridge(790, 30, [1, 3], 'url(#d2)') +
    '<g transform="translate(1290 560) rotate(5)">' +
    '<path d="M-104 -196C-104 -84 -10 -50 -7 0C-10 50 -104 84 -104 196H104C104 84 10 50 7 0C10 -50 104 -84 104 -196Z" fill="#fff" fill-opacity="0.1" stroke="#ffe9d0" stroke-opacity="0.65" stroke-width="4"/>' +
    '<g clip-path="url(#up)"><rect class="a drain" x="-110" y="-150" width="220" height="150" fill="url(#sand)"/></g>' +
    '<g clip-path="url(#low)"><path class="a fill" d="M-110 196V150Q0 60 110 150V196Z" fill="url(#sand)"/></g>' +
    `<g clip-path="url(#neck)"><g class="a grain">${many(18, i => `<circle cx="${n1(span(-2.5, 2.5))}" cy="${-124 + i * 15}" r="2.600" fill="#ffd79c"/>`)}</g></g>` +
    '<path d="M-80 -176C-78 -110 -44 -84 -30 -62M-80 176C-78 122 -50 96 -36 74" fill="none" stroke="#fff" stroke-opacity="0.45" stroke-width="7" stroke-linecap="round"/>' +
    '<g fill="url(#wood)"><rect x="-136" y="-222" width="272" height="28" rx="9"/><rect x="-136" y="194" width="272" height="28" rx="9"/><rect x="-126" y="-200" width="13" height="400"/><rect x="113" y="-200" width="13" height="400"/></g></g>' +
    tiny(1095, 838, 8, '#d97757', eyesOpen, 'bob') + ridge(850, 24, [1, 2], 'url(#d3)') +
    many(12, () => `<rect class="dust" x="0" y="${n1(span(640, 900))}" width="${n1(span(30, 90))}" height="2.500" rx="1" fill="#ffd9ac" opacity="${n1(span(0.2, 0.5))}" ${pace(span(16, 30))}/>`),
)

/** Blue ink mountains on night paper, a line drawing them, and paper planes going over. */
const plane = (cls: string, s: number, delay: number) =>
  `<g class="${cls}" style="animation-delay:-${delay}s"><g transform="scale(${s})"><path d="M-30 14C-110 46 -190 -10 -290 26" fill="none" stroke="#dbe6ff" stroke-opacity="0.45" stroke-width="3" stroke-dasharray="3 14" stroke-linecap="round"/><path d="M60 0L-30 -26L-12 4Z" fill="#f4f1ea"/><path d="M60 0L-12 4L-18 30Z" fill="#b9c4dc"/><path d="M60 0L-12 4L-30 14Z" fill="#8493b5"/></g></g>`
const SCENE_WRITING = scene(
  [[0, '#101a33'], [0.6, '#22375c'], [1, '#3b5478']],
  BOB + '.ink{stroke-dasharray:100;animation:ink 22s ease-in-out infinite}@keyframes ink{0%{stroke-dashoffset:100;opacity:0.9}55%,85%{stroke-dashoffset:0;opacity:0.9}97%{stroke-dashoffset:0;opacity:0}100%{stroke-dashoffset:100;opacity:0}}' +
    '.p1{animation:p1 26s linear infinite}@keyframes p1{0%{transform:translate(-200px,420px) rotate(-12deg)}30%{transform:translate(480px,230px) rotate(-4deg)}60%{transform:translate(1080px,260px) rotate(8deg)}100%{transform:translate(2000px,130px) rotate(-14deg)}}' +
    '.p2{animation:p2 38s linear infinite}@keyframes p2{0%{transform:translate(-200px,160px) rotate(6deg)}50%{transform:translate(800px,130px) rotate(-6deg)}100%{transform:translate(2000px,330px) rotate(8deg)}}' +
    '.mist{animation:mist 30s ease-in-out infinite alternate}@keyframes mist{from{transform:translateX(-120px)}to{transform:translateX(120px)}}',
  round('moon', [[0, '#fdf3dc', 0.5], [0.3, '#bcd0f5', 0.2], [1, '#bcd0f5', 0]]) + round('fog', [[0, '#cfe0ff', 0.3], [1, '#cfe0ff', 0]]) +
    ['#3a5580', '#2a4168', '#1b2d4d', '#101c33'].map((c, i) => down(`m${i}`, [[0, c], [0.5, c, 0.85], [1, c, 0.6]])).join(''),
  many(24, i => `<path d="M0 ${30 + i * 42}H1600" stroke="#bcd0f5" stroke-opacity="0.07" stroke-width="2"/>`) + '<path d="M120 0V1000" stroke="#f08a7a" stroke-opacity="0.25" stroke-width="3"/>' +
    disc('moon', 1270, 250, 360) + '<circle cx="1270" cy="250" r="66" fill="#fbf1da"/>' +
    peaks(610, 230, 260, 'url(#m0)', 9) + '<ellipse class="a mist" cx="700" cy="640" rx="900" ry="70" fill="url(#fog)"/>' +
    peaks(720, 200, 210, 'url(#m1)', 16) + '<ellipse class="a mist" cx="1000" cy="760" rx="900" ry="60" fill="url(#fog)" style="animation-delay:-18s"/>' +
    ridge(800, 34, [2, 3, 5], 'url(#m2)') + plane('p2', 0.6, 22) + plane('p1', 1, 12) +
    tiny(1350, 868, 9, '#d97757', eyesOpen, 'bob') + '<path d="M1290 872h26l-4 -30h-26z" fill="#f4f1ea"/><path d="M1293 850h14M1294 857h14M1295 864h10" stroke="#8493b5" stroke-width="2"/>' +
    ridge(885, 18, [1, 2], '#0c1628'),
)

/** A still lake under the moon, a lit tent on the shore, and Clawd asleep beside it. */
const SCENE_ASLEEP = scene(
  [[0, '#050818'], [0.45, '#101a42'], [0.72, '#2b3470']],
  TWINKLE + PULSE('halo', 0.6, 1, 9) + PULSE('tent', 0.65, 1, 5) + SWAY('mist', 160, 0, 40) +
    '.breathe{animation:breathe 3.4s ease-in-out infinite alternate;transform-origin:50% 100%}@keyframes breathe{from{transform:scaleY(1)}to{transform:scaleY(0.9)}}' +
    '.shoot{opacity:0;animation:shoot 17s linear infinite}@keyframes shoot{0%,90%{transform:translate(0,0);opacity:0}92%{opacity:0.9}97%,100%{transform:translate(-520px,230px);opacity:0}}' +
    '.zz{opacity:0.5;animation:zz 12s linear infinite}@keyframes zz{0%{transform:translate(0,0) scale(0.5);opacity:0}15%{opacity:0.8}100%{transform:translate(90px,-300px) scale(1.5);opacity:0}}' +
    '.glint{animation-name:glint;animation-timing-function:ease-in-out}@keyframes glint{0%,100%{transform:scaleX(0.6);opacity:0.15}50%{transform:scaleX(1.1);opacity:0.6}}' +
    '.fly{animation-name:fly;animation-timing-function:ease-in-out}@keyframes fly{0%,100%{transform:translate(0,0);opacity:0}30%{opacity:0.9}50%{transform:translate(40px,-34px);opacity:0.3}75%{opacity:0.9}}',
  round('g1', [[0, '#f7edcb', 0.6], [0.3, '#b9c2ff', 0.2], [1, '#b9c2ff', 0]]) + round('milky', [[0, '#9aa4ff', 0.3], [1, '#9aa4ff', 0]]) + round('warm', [[0, '#ffb46b', 0.65], [1, '#ffb46b', 0]]) +
    down('lake', [[0, '#37428a'], [1, '#0a1030']]) + '<linearGradient id="tail"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>',
  '<ellipse cx="620" cy="270" rx="900" ry="150" fill="url(#milky)" transform="rotate(-24 620 270)"/>' + starfield(170, 620) +
    '<g transform="translate(1120 90)"><path class="a shoot" d="M0 0L170 -75" stroke="url(#tail)" stroke-width="3.500" stroke-linecap="round"/></g>' +
    disc('g1', 1290, 210, 360, 'halo') + '<circle cx="1290" cy="210" r="72" fill="#f7edcb"/><g fill="#d9cda6" opacity="0.6"><circle cx="1268" cy="192" r="14"/><circle cx="1312" cy="226" r="19"/><circle cx="1300" cy="176" r="8"/></g>' +
    peaks(640, 190, 230, '#1f2860') + peaks(665, 100, 150, '#161d4a') + '<rect y="660" width="1600" height="340" fill="url(#lake)"/>' +
    many(15, i => `<rect class="a glint" x="${n1(1290 - 60 + span(-22, 22) - i * 2)}" y="${672 + i * 11}" width="${n1(90 + i * 5)}" height="3.500" rx="1.700" fill="#f7edcb" opacity="0.4" ${pace(span(5, 9))}/>`) +
    '<ellipse class="a mist" cx="620" cy="664" rx="800" ry="34" fill="url(#milky)"/>' + ridge(885, 16, [1, 2, 3], '#080c22') +
    many(13, () => pine(span(-10, 330), span(890, 925), span(130, 290), '#080c22')) + many(5, () => pine(span(1480, 1620), span(890, 920), span(140, 260), '#080c22')) +
    '<circle class="a tent" cx="1290" cy="850" r="190" fill="url(#warm)"/><path d="M1200 888L1285 766L1370 888Z" fill="#e39355"/><path d="M1285 766L1370 888H1400L1300 772Z" fill="#9c5638"/><path d="M1285 800L1258 888H1312Z" fill="#ffe0a3"/>' +
    tiny(1140, 890, 8, '#c96c4e', eyesShut, 'breathe') +
    [0, 4, 8].map(d => `<g transform="translate(1160 806)"><path class="a zz" d="M0 0h26l-26 28h26" fill="none" stroke="#dfe4ff" stroke-width="5" stroke-linejoin="round" stroke-linecap="round" style="animation-delay:-${d}s"/></g>`).join('') +
    many(12, () => `<circle class="a fly" cx="${n1(span(40, 1560))}" cy="${n1(span(740, 900))}" r="2.800" fill="#ffe59a" ${pace(span(7, 13))}/>`),
)

/** The ground breaking up around a column of blue light, with Clawd floating in it. */
const rock = (x: number, y: number, s: number) =>
  `<g transform="translate(${n1(x)} ${n1(y)}) scale(${n1(s)})"><g class="a float" ${pace(span(6, 11))}><path d="M-40 -12L-14 -26L26 -20L44 -4L20 30L-8 46L-30 18Z" fill="#12244f"/><path d="M-40 -12L-14 -26L26 -20L44 -4L6 2Z" fill="#4d8fe0"/><path d="M6 2L44 -4L20 30L-8 46Z" fill="#0a1636"/></g></g>`
const skyBolt = (x: number, y: number, size: number) => {
  let d = `M${x} ${y}`, branch = '', px = x, py = y
  for (let i = 0; i < 8; i++) {
    px += span(-0.5, 0.5) * size; py += size * span(0.4, 0.7); d += `L${n1(px)} ${n1(py)}`
    if (i === 3 || i === 5) branch += `M${n1(px)} ${n1(py)}l${n1(span(-0.8, 0.8) * size)} ${n1(size * 0.5)}l${n1(span(-0.4, 0.4) * size)} ${n1(size * 0.5)}`
  }
  return `<g class="a bolt" fill="none" stroke-linejoin="bevel" ${pace(span(7, 11))}><path d="${d}" stroke="#4da3ff" stroke-opacity="0.35" stroke-width="16"/><path d="${d}" stroke="#eafaff" stroke-width="4"/><path d="${branch}" stroke="#bfe9ff" stroke-width="2"/></g>`
}
const SCENE_POWER = scene(
  [[0, '#020617'], [0.5, '#07184a'], [0.85, '#1150a8']],
  RISE + PULSE('beam', 0.7, 1, 1.8) +
    '.float{animation-name:float;animation-timing-function:ease-in-out}@keyframes float{0%,100%{transform:translateY(0) rotate(0)}50%{transform:translateY(-34px) rotate(9deg)}}' +
    '.hover{animation:hover 2.2s ease-in-out infinite alternate}@keyframes hover{from{transform:translateY(0)}to{transform:translateY(-2px)}}' +
    '.ring{opacity:0.3;animation:ring 4.8s ease-out infinite}@keyframes ring{0%{transform:scale(0.12);opacity:0}12%{opacity:0.85}100%{transform:scale(1);opacity:0}}' +
    '.bolt{opacity:0;animation-name:bolt}@keyframes bolt{0%,70%{opacity:0}76%{opacity:0.95}92%,100%{opacity:0}}' +
    '.cloud{animation:cloud 34s ease-in-out infinite alternate}@keyframes cloud{from{transform:translateX(-90px)}to{transform:translateX(90px)}}',
  round('g1', [[0, '#c9f0ff', 0.9], [0.25, '#4da3ff', 0.5], [1, '#2f6fff', 0]]) + round('puff', [[0, '#274a94', 0.7], [1, '#0a1a44', 0]]) +
    `<linearGradient id="col">${stops([[0, '#3c93ff', 0], [0.3, '#58b0ff', 0.45], [0.5, '#f2fcff', 0.95], [0.7, '#58b0ff', 0.45], [1, '#3c93ff', 0]])}</linearGradient>`,
  starfield(50, 420) + `<g class="a cloud">${many(12, i => `<ellipse cx="${n1(i * 145 + span(-40, 40))}" cy="${n1(span(10, 130))}" rx="${n1(span(170, 290))}" ry="${n1(span(55, 100))}" fill="url(#puff)"/>`)}</g>` +
    skyBolt(330, 60, 90) + skyBolt(960, 50, 80) + skyBolt(1520, 90, 80) + disc('g1', 1260, 760, 560) +
    peaks(780, 190, 190, '#081a45') + '<rect class="a beam" x="1150" y="-10" width="220" height="880" fill="url(#col)"/>' +
    [0, 1.6, 3.2].map(d => `<ellipse class="a ring" cx="1260" cy="850" rx="640" ry="120" fill="none" stroke="#9ad8ff" stroke-width="7" style="animation-delay:-${d}s"/>`).join('') +
    [[150, 520, 1], [300, 700, 0.6], [480, 330, 0.5], [1010, 560, 0.9], [1080, 350, 0.5], [1440, 420, 0.8], [1520, 640, 1.2], [1400, 250, 0.4], [700, 690, 0.5]].map(([x = 0, y = 0, s = 1]) => rock(x, y, s)).join('') +
    tiny(1260, 690, 15, '#2f7fe0', '<path d="M-3 -5.800l1.800 .8v1h-1.800zM3 -5.800l-1.800 .8v1h1.800z" fill="#f2fdff"/>', 'hover') +
    '<path d="M0 1000V880L130 862L210 894L330 856L450 886L610 866L760 892L910 858L1040 880L1120 846L1200 884L1260 872L1330 888L1410 842L1500 878L1600 860V1000Z" fill="#030a20"/>' +
    '<path d="M1120 846L1170 920L1150 1000M1330 888L1300 940L1340 1000M1410 842L1440 930L1420 1000M1200 884L1215 960" fill="none" stroke="#7cc8ff" stroke-opacity="0.8" stroke-width="4"/>' +
    risers(34, () => `<rect x="${n1(rnd() < 0.5 ? span(1080, 1440) : rnd() * 1600)}" y="1050" width="3.500" height="${n1(span(10, 34))}" rx="1.700" fill="#c9f0ff" opacity="${n1(span(0.4, 0.9))}"/>`, 4, 9),
)

/** A party on the hill: a big gold W in the sky, fireworks, searchlights, streamers and confetti. */
const CONFETTI_COLORS = ['#f5c542', '#ff6b6b', '#4cc38a', '#5aa9ff', '#ec9472', '#c08bff']
const firework = (x: number, y: number, r: number, color: string, dur: number, delay: number) =>
  `<g transform="translate(${x} ${y})"><g class="a boom" style="animation-duration:${dur}s;animation-delay:-${delay}s" stroke-linecap="round" fill="none">` +
  [1, 0.6].map((k, ring) => `<path d="${many(ring ? 9 : 16, i => { const a = (i / (ring ? 9 : 16)) * 6.28319 + ring * 0.2, c = Math.cos(a) * r * k, s = Math.sin(a) * r * k; return `M${n1(c * 0.55)} ${n1(s * 0.55)}L${n1(c)} ${n1(s)}` })}" stroke="${ring ? '#fff4cf' : color}" stroke-width="${ring ? 4 : 6}"/>`).join('') + `</g></g>`
const W_PATH = 'M0 0H26L41 74L58 18H74L91 74L106 0H132L103 112H79L66 64L53 112H29Z'
const SCENE_W = scene(
  [[0, '#120a2e'], [0.5, '#3a1857'], [0.82, '#8a3560']],
  TWINKLE + PULSE('shine', 0.6, 1, 2.6) +
    '.fall{animation-name:fall;animation-timing-function:linear}@keyframes fall{from{transform:translate(0,-60px) rotate(0)}to{transform:translate(70px,1100px) rotate(620deg)}}' +
    '.boom{animation-name:boom;animation-timing-function:ease-out}@keyframes boom{0%{transform:scale(0.05);opacity:0}8%{opacity:1}50%{transform:scale(1);opacity:0.8}75%,100%{transform:scale(1.1) translateY(14px);opacity:0}}' +
    '.beamA{transform-origin:50% 100%;animation:beamA 7s ease-in-out infinite alternate}@keyframes beamA{from{transform:rotate(-16deg)}to{transform:rotate(20deg)}}' +
    '.hop{animation:hop 0.9s cubic-bezier(0.3,0,0.6,1) infinite alternate}@keyframes hop{from{transform:translateY(0)}to{transform:translateY(-4px)}}',
  round('g1', [[0, '#ffd970', 0.7], [0.35, '#f5a524', 0.25], [1, '#f5a524', 0]]) +
    down('gold', [[0, '#fff3bf'], [0.45, '#f8c93f'], [0.55, '#e59f1f'], [1, '#ffd970']]) + down('ray', [[0, '#ffe9a8', 0], [1, '#ffe9a8', 0.4]]) + down('h1', [[0, '#4b1f4d'], [1, '#1e0d29']]),
  starfield(60, 520) + [[180, 0], [560, -3], [1020, -5], [1500, -2]].map(([x = 0, d = 0]) => `<path class="a beamA" d="M${x - 8} 900L${x - 85} 60H${x + 85}L${x + 8} 900Z" fill="url(#ray)" style="animation-delay:-${-d}s"/>`).join('') +
    firework(230, 240, 170, '#ff6b6b', 5, 1) + firework(560, 150, 130, '#5aa9ff', 6.5, 4.2) + firework(890, 250, 120, '#c08bff', 5.8, 2.6) + firework(1500, 420, 140, '#4cc38a', 6, 5) + firework(390, 490, 120, '#f5c542', 7, 0.4) +
    disc('g1', 1250, 270, 430, 'shine') +
    `<g transform="translate(1085 130) scale(2.500)" stroke-linejoin="round"><path d="${W_PATH}" transform="translate(5 6)" fill="#7a3d10"/><path d="${W_PATH}" fill="url(#gold)" stroke="#fff3bf" stroke-width="2"/></g>` +
    ridge(760, 36, [1, 2, 4], 'url(#h1)') + tiny(1250, 852, 13, '#d97757', '<path d="M-3 -4.300l.8 -1.100l.8 1.100M1.400 -4.300l.8 -1.100l.8 1.100" fill="none" stroke="#1f1e1d" stroke-width=".5"/>', 'hop') + ridge(872, 20, [1, 2], '#12081a') +
    many(60, i => {
      const at = `class="a fall" fill="${CONFETTI_COLORS[i % CONFETTI_COLORS.length]}" ${pace(span(6, 12))}`, x = span(-60, 1580)
      return i % 4 === 0 ? `<circle ${at} cx="${n1(x)}" cy="-14" r="${n1(span(4, 7))}"/>` : `<rect ${at} x="${n1(x)}" y="-24" width="${n1(span(9, 18))}" height="${n1(span(5, 10))}" rx="1"/>`
    }),
)

/** A rainy night street: one lamp, puddles rippling, and Clawd looking down under an umbrella. */
const SCENE_SAD = scene(
  [[0, '#0b111d'], [0.5, '#1d2a3d'], [0.85, '#3a4a5e']],
  PULSE('lamp', 0.75, 1, 3) + SWAY('c1', 110, 0, 50) + SWAY('c2', -130, 0, 64) + BOB +
    '.drop{animation-name:drop;animation-timing-function:linear}@keyframes drop{from{transform:translate(0,-80px)}to{transform:translate(-150px,1120px)}}' +
    '.ripple{opacity:0.2;animation-name:ripple;animation-timing-function:ease-out}@keyframes ripple{0%{transform:scale(0.1);opacity:0.8}70%,100%{transform:scale(1);opacity:0}}',
  round('g1', [[0, '#ffdf9e', 0.7], [0.3, '#f0b86a', 0.25], [1, '#f0b86a', 0]]) + round('puff', [[0, '#4a586d', 0.85], [1, '#27344a', 0]]) +
    down('wet', [[0, '#2c3a50'], [1, '#0c121d']]) + down('cone', [[0, '#ffdf9e', 0.35], [1, '#ffdf9e', 0]]),
  ['c1', 'c2'].map((c, k) => `<g class="a ${c}">${many(9, i => `<ellipse cx="${n1(i * 200 + span(-50, 50))}" cy="${n1(span(20, 150) + k * 50)}" rx="${n1(span(190, 300))}" ry="${n1(span(60, 110))}" fill="url(#puff)"/>`)}</g>`).join('') +
    towers(760, 120, 330, '#172234', 0) + towers(800, 70, 220, '#101928', 0.1) + '<rect y="800" width="1600" height="200" fill="url(#wet)"/>' +
    '<path d="M1180 330L1010 850H1350Z" fill="url(#cone)"/><path d="M1176 850V320Q1176 296 1200 296H1210" fill="none" stroke="#0a101a" stroke-width="10" transform="translate(-60 0)"/><path d="M1140 300h80l-14 -22h-52z" fill="#0a101a"/>' +
    disc('g1', 1180, 320, 260, 'lamp') + '<ellipse cx="1180" cy="308" rx="26" ry="9" fill="#fff0c9"/>' +
    '<ellipse cx="1200" cy="868" rx="190" ry="15" fill="#ffdf9e" opacity="0.2"/>' +
    many(14, () => `<ellipse class="a ripple" cx="${n1(span(30, 1570))}" cy="${n1(span(835, 975))}" rx="${n1(span(26, 52))}" ry="${n1(span(5, 9))}" fill="none" stroke="#a9c6e6" stroke-width="2.500" ${pace(span(2, 4))}/>`) +
    tiny(1250, 862, 9, '#c96c4e', '<path d="M-2.500 -4.800h1v1.300h-1zM1.500 -4.800h1v1.300h-1z" fill="#1f1e1d"/><path d="M-3 -5.200l1.700 -.8v.4l-1.700 .8zM3 -5.200l-1.700 -.8v.4l1.700 .8z" fill="#1f1e1d"/>', 'bob') +
    '<path d="M1302 832V738" stroke="#0a101a" stroke-width="5"/><path d="M1190 748Q1200 668 1302 662Q1404 668 1414 748Q1388 732 1362 748Q1332 732 1302 748Q1272 732 1242 748Q1216 732 1190 748Z" fill="#4a6fd8"/>' +
    many(90, () => `<path class="a drop" d="M${n1(span(0, 1760))} -20l-5 38" stroke="#b5d2f0" stroke-width="2" stroke-linecap="round" opacity="${n1(span(0.2, 0.6))}" ${pace(span(0.9, 1.7))}/>`),
)

/** A disco: a mirror ball, sweeping beams, a floor of lit tiles, and Clawd in the middle of it. */
const SCENE_DANCING = scene(
  [[0, '#0d0620'], [0.55, '#2a0f4a'], [0.8, '#4a1763']],
  RISE + PULSE('halo', 0.55, 1, 1.2) +
    '.ray{transform-box:view-box;transform-origin:1200px 170px;animation-name:ray;animation-timing-function:ease-in-out;animation-direction:alternate}@keyframes ray{from{transform:rotate(-24deg)}to{transform:rotate(24deg)}}' +
    '.tile{animation-name:tile;animation-timing-function:ease-in-out}@keyframes tile{0%,100%{opacity:0.15}50%{opacity:0.75}}' +
    '.glit{animation-name:glit}@keyframes glit{0%,100%{opacity:0.1}50%{opacity:1}}' +
    '.jive{transform-origin:50% 100%;animation:jive 0.5s ease-in-out infinite alternate}@keyframes jive{from{transform:translate(-2px,0) rotate(-9deg)}to{transform:translate(2px,-1.500px) rotate(9deg)}}',
  round('g1', [[0, '#ffffff', 0.5], [0.3, '#c08bff', 0.25], [1, '#c08bff', 0]]) + round('ball', [[0, '#e9edf7'], [0.6, '#9aa5bd'], [1, '#4d5673']]) +
    round('spot', [[0, '#ff8fc4', 0.6], [1, '#ff8fc4', 0]]) + '<clipPath id="orb"><circle cx="1200" cy="170" r="84"/></clipPath>',
  [['#ff5fa2', 62], ['#ffd24a', 30], ['#4cd6a0', 2], ['#5aa9ff', -28], ['#b07cff', -58]].map(([c, a]) =>
    `<g transform="rotate(${a} 1200 170)"><path class="ray" d="M1200 170L1040 2000H1360Z" fill="${c}" opacity="0.2" ${pace(span(5, 8))}/></g>`).join('') +
    disc('g1', 1200, 170, 330, 'halo') + '<path d="M1200 0V90" stroke="#c9d2e3" stroke-width="4"/><circle cx="1200" cy="170" r="84" fill="url(#ball)"/>' +
    `<g clip-path="url(#orb)"><path d="${many(8, i => `M1116 ${98 + i * 21}h168`)}${many(9, i => `M${1116 + i * 21} 86v168`)}" stroke="#3c4460" stroke-width="2" opacity="0.6"/>` +
    many(26, () => `<rect class="a glit" x="${1118 + Math.floor(rnd() * 8) * 21}" y="${100 + Math.floor(rnd() * 7) * 21}" width="17" height="17" fill="#fff" ${pace(span(1, 3))}/>`) + '</g>' +
    // spots of light drifting over the walls
    many(34, i => `<circle class="a glit" cx="${n1(span(20, 1580))}" cy="${n1(span(40, 720))}" r="${n1(span(4, 11))}" fill="${DISCO[i % DISCO.length]}" ${pace(span(2, 5))}/>`) +
    // the floor, in perspective
    '<path d="M0 780H1600V1000H0Z" fill="#150a2a"/>' +
    [[780, 830], [830, 900], [900, 1000]].map(([y0 = 0, y1 = 0]) => many(14, i => {
      const at = (k: number, y: number) => n1(800 + (k - 7) * (130 + (y - 780) * 0.8))
      return `<path class="a tile" d="M${at(i, y0)} ${y0}H${at(i + 1, y0)}L${at(i + 1, y1)} ${y1}H${at(i, y1)}Z" fill="${DISCO[Math.floor(rnd() * DISCO.length)]}" stroke="#150a2a" stroke-width="4" ${pace(span(1.5, 4))}/>`
    })).join('') +
    '<ellipse cx="1200" cy="880" rx="200" ry="34" fill="url(#spot)"/>' +
    tiny(1200, 880, 15, '#d97757', '<path d="M-3.300 -5.700h2.700v.4h1.200v-.4h2.700v1.500h-2.700v-.7h-1.200v.7h-2.700z" fill="#1f1e1d"/><path d="M-2.900 -5.400h.8v.4h-.8zM1 -5.400h.8v.4h-.8z" fill="#8fc2ff"/>', 'jive') +
    risers(14, () => `<path d="M${n1(span(40, 1560))} 1060v-44l26 -8v44" fill="none" stroke="${DISCO[Math.floor(rnd() * DISCO.length)]}" stroke-width="6" stroke-linejoin="round" opacity="0.7"/>`, 9, 16),
)

/** A volcano about to blow: a red sky, a river of lava, embers, and Clawd sweating on a rock. */
const SCENE_SWEATING = scene(
  [[0, '#1a0709'], [0.45, '#5a1512'], [0.75, '#b23a1c'], [0.9, '#f08a3c']],
  RISE + BOB + PULSE('hot', 0.6, 1, 1.6) + SWAY('c1', 90, -10, 22) +
    '.spurt{animation-name:spurt;animation-timing-function:ease-out}@keyframes spurt{0%{transform:translate(0,0);opacity:0}10%{opacity:1}100%{transform:translate(var(--dx),-300px);opacity:0}}' +
    '.flow{stroke-dasharray:60 34;animation:flow 3s linear infinite}@keyframes flow{from{stroke-dashoffset:94}to{stroke-dashoffset:0}}' +
    '.sweat{animation-name:sweat;animation-timing-function:ease-in}@keyframes sweat{0%{transform:translateY(0);opacity:0}20%{opacity:1}100%{transform:translateY(58px);opacity:0}}',
  round('g1', [[0, '#ffe08a', 0.9], [0.3, '#ff8a3c', 0.45], [1, '#ff5a1f', 0]]) + round('ash', [[0, '#3a1416', 0.9], [1, '#3a1416', 0]]) +
    down('cone', [[0, '#5b1f1c'], [1, '#1c090c']]) + down('lava', [[0, '#ffd45e'], [0.5, '#ff7a2a'], [1, '#d8321a']]),
  `<g class="a c1">${many(10, i => `<ellipse cx="${n1(950 + span(-260, 330))}" cy="${n1(60 + i * 18)}" rx="${n1(span(150, 290))}" ry="${n1(span(45, 85))}" fill="url(#ash)"/>`)}</g>` +
    disc('g1', 1000, 330, 420, 'hot') + peaks(700, 150, 220, '#4a1715') +
    '<path d="M560 900L900 350Q930 372 960 352Q1000 376 1040 352Q1070 372 1100 350L1460 900Z" fill="url(#cone)"/>' +
    '<path d="M900 350Q930 372 960 352Q1000 376 1040 352Q1070 372 1100 350L1078 330H922Z" fill="url(#lava)"/>' +
    '<path d="M985 355Q960 450 1010 530T980 700T1040 900" fill="none" stroke="#d8321a" stroke-width="38" stroke-linecap="round"/><path class="flow" d="M985 355Q960 450 1010 530T980 700T1040 900" fill="none" stroke="#ffd45e" stroke-width="15" stroke-linecap="round"/>' +
    many(16, () => `<circle class="a spurt" cx="${n1(span(935, 1065))}" cy="345" r="${n1(span(4, 10))}" fill="#ffb347" style="--dx:${n1(span(-170, 170))}px;animation-duration:${n1(span(1.4, 3))}s;animation-delay:-${n1(span(0, 3))}s"/>`) +
    ridge(850, 20, [1, 2], '#2a0d0f') + '<rect y="900" width="1600" height="100" fill="url(#lava)" class="a hot"/>' +
    '<path d="M0 1000V905L120 890L260 925L420 900L560 940L700 1000ZM1160 1000L1190 890L1290 868H1400L1480 900L1600 885V1000Z" fill="#160709"/>' +
    tiny(1345, 870, 10, '#e0603f', '<path d="M-3 -5.800h1.700v1.900h-1.700zM1.300 -5.800h1.700v1.900h-1.700z" fill="#fff"/><path d="M-2.500 -5.200h.8v.9h-.8zM1.800 -5.200h.8v.9h-.8z" fill="#1f1e1d"/>', 'bob') +
    [[1296, 806], [1393, 800], [1404, 822]].map(([x, y]) => `<path class="a sweat" d="M${x} ${y}q-8 13 0 16q8 -3 0 -16z" fill="#8fd0ff" ${pace(span(1.2, 2))}/>`).join('') +
    risers(40, () => `<circle cx="${n1(rnd() * 1600)}" cy="1060" r="${n1(span(1.5, 5))}" fill="${rnd() < 0.5 ? '#ffd27a' : '#ff8a3c'}" opacity="${n1(span(0.4, 0.9))}"/>`, 7, 16),
)

/** Each mood's backdrop, and the words that say what it shows. */
const BACKDROPS = {
  happy: { layer: SCENE_HAPPY, alt: 'A warm sunset over drifting hills, embers rising' },
  trick: { layer: SCENE_HAPPY, alt: 'A warm sunset over drifting hills, embers rising' },
  working: { layer: SCENE_WORKING, alt: 'A city at night with lit windows, code rising and Claude’s star turning' },
  waiting: { layer: SCENE_WAITING, alt: 'A giant hourglass draining in a desert at dusk' },
  writing: { layer: SCENE_WRITING, alt: 'Ink mountains drawing themselves on paper while paper planes fly over' },
  asleep: { layer: SCENE_ASLEEP, alt: 'A night sky over a still lake, with Clawd asleep by his tent' },
  power: { layer: SCENE_POWER, alt: 'Clawd floating in a column of blue light, with rocks rising and lightning' },
  celebrate: { layer: SCENE_W, alt: 'Confetti and fireworks around a big gold W' },
  sad: { layer: SCENE_SAD, alt: 'A rainy street at night, with Clawd under an umbrella' },
  dancing: { layer: SCENE_DANCING, alt: 'A disco with a mirror ball, sweeping lights and a glowing floor' },
  sweating: { layer: SCENE_SWEATING, alt: 'A volcano spitting lava under a red sky' },
} as const satisfies Record<Mood, { layer: string; alt: string }>

/** Each mood in the bar: what it is called, its drawing (a trick's depends on the press) and the terminal's version. */
const LOOKS: Record<Mood, { says: string; art?: string; glyph: string }> = {
  happy: { says: 'happy', art: CLAWD_IDLE, glyph: '▐▛█▜▌' },
  trick: { says: 'doing a trick', glyph: '\\▐▛█▜▌/' },
  working: { says: 'working at his laptop', art: CLAWD_WORKING, glyph: '▐▛█▜▌ ✻' },
  waiting: { says: 'waiting for a task to finish', art: CLAWD_WAITING, glyph: '▐▛█▜▌ ⧗' },
  writing: { says: 'taking notes as you write', art: CLAWD_WRITING, glyph: '▐▛█▜▌ ✎' },
  asleep: { says: 'asleep', art: CLAWD_ASLEEP, glyph: '▐▛█▜▌ zZ' },
  power: { says: 'powering up', art: CLAWD_POWER, glyph: '▐▛█▜▌ ⚡' },
  celebrate: { says: 'celebrating a W', art: CLAWD_W, glyph: '\\▐▛█▜▌/ W!' },
  sad: { says: 'sad that something failed', art: CLAWD_SAD, glyph: '▐▛█▜▌ ︶' },
  dancing: { says: 'dancing, the long task is done', art: CLAWD_DANCING, glyph: '\\▐▛█▜▌/ ♪' },
  sweating: { says: 'sweating, a limit is nearly full', art: CLAWD_SWEATING, glyph: '▐▛█▜▌ 💦' },
}

/** A one-cell ring for the terminal: empty, quarter, half, three quarters, full. */
function ringGlyph(percent: number | null): string {
  if (percent === null) return '○'
  const glyphs = ['○', '◔', '◑', '◕', '●']
  return glyphs[Math.min(4, Math.round(percent / 25))] ?? '●'
}

function figure(percent: number | null): string {
  return percent === null ? '–' : `${Math.round(percent)}%`
}

/** Clawd standing still, to try an outfit on. */
const CLAWD_MODEL = svg(`<g transform="translate(9.5 4.5)">${clawd({ eyes: roundEyes() })}</g>`)

/** Stops the sounds playing now; a new one for those after the last mute. */
let quiet = new AbortController()

type Sound = 'win' | 'done' | 'sad' | 'trick' | 'power' | 'sleep'

/** Plays one of his sounds, unless you muted him. It runs on a timer, so nothing waits for it to end. */
async function playSound($: EngineInterface, sound: Sound) {
  if (!(await read($, isSoundOn))) return
  const { signal } = quiet
  $.clock.after(0, async () => {
    try {
      await $.audio.play({ asset: `sounds/${sound}.wav` }, { signal })
    } catch {
      // no player here: he stays quiet
    }
  })
}

/** The outfits to choose from: everyone's, then your own if there is one. */
async function wardrobe($: EngineInterface): Promise<{ id: Outfit; name: string; art: string }[]> {
  const own = await read($, ownOutfit)
  return [...OUTFIT_IDS.map(id => ({ id, ...OUTFITS[id] })), ...(own ? [{ id: 'own' as const, ...own }] : [])]
}

/** The drawing of what he wears now. */
async function wornArt($: EngineInterface): Promise<string> {
  const id = await read($, outfit)
  return (await wardrobe($)).find(o => o.id === id)?.art ?? ''
}

/** Reads the outfit you made for yourself; most people have none. */
async function loadOwnOutfit($: EngineInterface) {
  let own = null
  try {
    const { name, art } = JSON.parse(await $.fs.read(`${$.plugin.root}/own/outfit.json`))
    if (typeof name === 'string' && typeof art === 'string') own = { name, art }
  } catch {
    // no outfit of your own
  }
  await update($, ownOutfit, () => own)
}

/** Takes up the outfit and the sound setting you last chose, in this chat or another. */
async function loadChoices($: EngineInterface) {
  try {
    const worn = await $.store.get('outfit')
    const id = (await wardrobe($)).find(o => o.id === worn)?.id ?? 'none'
    if ((await read($, outfit)) !== id) await update($, outfit, () => id)
    const isOn = (await $.store.get('isSoundOn')) !== false
    if ((await read($, isSoundOn)) !== isOn) await update($, isSoundOn, () => isOn)
  } catch {
    // the store cannot be read now: what he has on stays on
  }
}

async function wear($: EngineInterface, id: Outfit) {
  await update($, outfit, () => id)
  await $.store.set('outfit', id)
}

async function toggleSound($: EngineInterface) {
  const isOn = !(await read($, isSoundOn))
  await update($, isSoundOn, () => isOn)
  if (!isOn) {
    quiet.abort()
    quiet = new AbortController()
  }
  await $.store.set('isSoundOn', isOn)
  await playSound($, 'trick')
}

let tick: { cancel: () => void } | undefined

async function refresh($: EngineInterface) {
  const s = toSnapshot(await $.session.usage())
  await update($, snapshot, () => s)
  const t = await $.clock.now()
  await update($, now, () => t)
}

/** Notes that you did something, which wakes Clawd up. */
async function stampActivity($: EngineInterface) {
  const t = await $.clock.now()
  if (t - lastStamp < STAMP_EVERY_MS) return
  lastStamp = t
  await update($, lastActive, () => t)
}

/** You typed: Clawd takes notes until you stop for a moment. */
async function noteTyping($: EngineInterface) {
  lastEditAt = await $.clock.now()
  if (await read($, clawdNap)) await update($, clawdNap, () => false)
  if (await read($, clawdWriting)) return
  await update($, clawdWriting, () => true)
  const check = async () => {
    const quiet = (await $.clock.now()) - lastEditAt
    if (quiet >= WRITING_FOR_MS) await update($, clawdWriting, () => false)
    else $.clock.after(WRITING_FOR_MS - quiet, () => void check())
  }
  $.clock.after(WRITING_FOR_MS, () => void check())
}

/** Puts away the reaction picked from the list, for something newer. */
async function endShow($: EngineInterface) {
  if ((await read($, clawdShow)).mood !== null) await update($, clawdShow, ({ count }) => ({ count, mood: null }))
}

/** Ends the dance or the rain. */
async function endMoment($: EngineInterface) {
  if ((await read($, clawdMoment)).kind !== null) await update($, clawdMoment, ({ count }) => ({ count, kind: null }))
}

/** Cuts short whatever he is playing: reactions last a while, and the newest thing you do comes first. */
async function endReactions($: EngineInterface) {
  await endShow($)
  if ((await read($, clawdW)).isActive) await update($, clawdW, ({ count }) => ({ count, isActive: false }))
  if ((await read($, clawdPress)).isActive) await update($, clawdPress, ({ count }) => ({ count, isActive: false }))
  await endMoment($)
}

/** The sounds that belong to a reaction. */
const SOUND_OF: Partial<Record<Mood, Sound>> = { power: 'power', celebrate: 'win', dancing: 'done', sad: 'sad', asleep: 'sleep' }

/** You clicked a reaction in the list: he plays it, with its backdrop and sound. A click on the one playing stops it. */
async function showReaction($: EngineInterface, mood: Mood) {
  if (mood === 'trick') return pokeClawd($, true)
  const before = await read($, clawdShow)
  if (before.mood === mood) return endShow($)
  const count = before.count + 1
  await update($, clawdShow, () => ({ count, mood }))
  const sound = SOUND_OF[mood]
  if (sound) await playSound($, sound)
  $.clock.after(SHOW_MS, async () => {
    if ((await read($, clawdShow)).count === count) await endShow($)
  })
}

/** Every last press of the round is the power-up. */
const isPowerPress = (count: number) => (count - 1) % ALL_TRICKS.length === ALL_TRICKS.length - 1

/** You clicked Clawd: he plays his next trick. From the list it is never the power-up, which has its own place there. */
async function pokeClawd($: EngineInterface, isFromList = false) {
  const next = (await read($, clawdPress)).count + 1
  const count = isFromList && isPowerPress(next) ? next + 1 : next
  await endReactions($)
  await update($, clawdPress, () => ({ count, isActive: true }))
  await playSound($, isPowerPress(count) ? 'power' : 'trick')
  $.clock.after(trickMs(count), async () => {
    if ((await read($, clawdPress)).count === count) {
      await update($, clawdPress, () => ({ count, isActive: false }))
    }
  })
}

/** Plays a short reaction to how the work went. */
async function playMoment($: EngineInterface, kind: 'sad' | 'dancing') {
  const count = (await read($, clawdMoment)).count + 1
  await update($, clawdMoment, () => ({ count, kind }))
  $.clock.after(MOMENT_MS[kind], async () => {
    if ((await read($, clawdMoment)).count === count) await update($, clawdMoment, () => ({ count, kind: null }))
  })
}

/** Clawd's mood, for the bar and the backdrop alike: the first of these that holds. */
async function moodOf($: EngineInterface, isWorking: boolean): Promise<Mood> {
  const show = (await read($, clawdShow)).mood
  if (show !== null) return show
  const press = await read($, clawdPress)
  const busy = await read($, isRewriting)
  if ((await read($, clawdW)).isActive) return 'celebrate'
  const isPowerTrick = press.isActive && isPowerPress(press.count)
  if (isPowerTrick || (!press.isActive && busy)) return 'power'
  if (press.isActive) return 'trick'
  if (await read($, clawdNap)) return 'asleep'
  const moment = (await read($, clawdMoment)).kind
  if (moment !== null) return moment
  if (await read($, clawdWriting)) return 'writing'
  if (await read($, clawdWaiting)) return 'waiting'
  if (isWorking) return 'working'
  const active = await read($, lastActive)
  const t = await read($, now)
  if (!busy && active > 0 && t - active > SLEEP_AFTER_MS) return 'asleep'
  const s = await read($, snapshot)
  if (Math.max(s?.context ?? 0, s?.fiveHour ?? 0, s?.sevenDay ?? 0) >= NEARLY_FULL) return 'sweating'
  return 'happy'
}

async function rewrite($: EngineInterface, draft: string) {
  try {
    const r = await $.model.complete({
      model: MASTER_MODEL,
      system: MASTER_SYSTEM,
      prompt: `<draft>\n${draft}\n</draft>`,
    })
    if (!r.isAnswered) {
      $.ui.toast(`Master prompt failed (${r.reason}). Your draft is unchanged.`)
      return
    }
    const after = await $.prompt.read()
    if (after.text !== draft) {
      $.ui.toast('You edited the draft meanwhile, so it was left as is.')
      return
    }
    const filled = await $.prompt.fill({ text: r.text.trim(), mode: 'replace' })
    if (!filled.isFilled) $.ui.toast('Could not put the rewrite in the prompt box.')
  } finally {
    await update($, isRewriting, () => false)
  }
}

export const register: Register = on => {

  on('session.start', async ($, e, next) => {
    const result = await next(e)
    // a reload drops the timers that end these, so nothing left over may stay on for good
    await endReactions($)
    await update($, clawdWaiting, () => false)
    await update($, clawdWriting, () => false)
    await update($, isRewriting, () => false)
    await update($, turnRunning, () => false)
    await refresh($)
    await loadOwnOutfit($)
    await loadChoices($)
    lastStamp = 0
    await stampActivity($)
    // the backdrop behind the whole window follows Clawd's mood; its scenes are made for dark mode
    try {
      await $.theme.set({ backdrop: { scene: 'clawd-mood' }, overrideColorScheme: 'dark' })
    } catch {
      // a host with no themes: the bar works on without the backdrop
    }
    tick?.cancel()
    tick = $.clock.every(TICK_MS, async () => {
      await refresh($)
      await loadChoices($)
    })
    return result
  })

  on('session.measure', async ($, e, next) => {
    const s = toSnapshot(e)
    await update($, snapshot, () => s)
    const t = await $.clock.now()
    await update($, now, () => t)
    return next(e)
  })

  // anything you do wakes Clawd: typing, sending, pressing, and Claude answering you
  on('prompt.edit', async ($, e, next) => {
    const result = await next(e)
    await stampActivity($)
    await noteTyping($)
    return result
  })
  on('prompt.change', async ($, e, next) => {
    const result = await next(e)
    // the desktop app's own box reaches the engine this way; a recall, a clear or a plugin's fill is not typing
    const kind: string = e.origin.kind
    if (e.text !== '' && !['history', 'clear', 'plugin', 'undo'].includes(kind)) {
      await stampActivity($)
      await noteTyping($)
    }
    return result
  })
  on('prompt.submit', async ($, e, next) => {
    await stampActivity($)
    lastEditAt = 0
    await update($, clawdWriting, () => false)
    // a new message is a new start: he stops dancing or moping over the last one
    if (!e.isMeta) await endMoment($)
    const napping = !e.command && !e.isMeta && isSleepWord(e.text)
    if ((await read($, clawdNap)) !== napping) await update($, clawdNap, () => napping)
    if (napping) {
      await endReactions($)
      await playSound($, 'sleep')
    }
    if (!e.command && !e.isMeta && isW(e.text)) {
      await endReactions($)
      const count = (await read($, clawdW)).count + 1
      await update($, clawdW, () => ({ count, isActive: true }))
      await playSound($, 'win')
      $.clock.after(W_MS, async () => {
        if ((await read($, clawdW)).count === count) await update($, clawdW, () => ({ count, isActive: false }))
      })
    }
    return next(e)
  })
  on('ui.press', async ($, e, next) => {
    await stampActivity($)
    if (await read($, clawdNap)) await update($, clawdNap, () => false)
    return next(e)
  })
  // the clear sheets over the bar: a right-click opens the list of reactions, a click on Clawd still pokes him
  on('ui.message', async ($, e, next) => {
    if (e.data === 'menu') await update($, guideOpen, isOpen => !isOpen)
    if (e.data === 'press' && e.element === 'over-clawd') {
      await stampActivity($)
      if (await read($, clawdNap)) await update($, clawdNap, () => false)
      await pokeClawd($)
    }
    return next(e)
  })
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) {
      runningTurn = { id: e.turnId, since: await $.clock.now() }
      await update($, turnRunning, () => true)
    }
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) {
      await update($, turnRunning, () => false)
      const ran = runningTurn?.id === e.turnId ? (await $.clock.now()) - runningTurn.since : 0
      runningTurn = undefined
      // a step may have failed on the way, or been stopped by you: that is over now
      if ((await read($, clawdMoment)).kind === 'sad') await endMoment($)
      if (e.reason === 'error') {
        await playMoment($, 'sad')
        await playSound($, 'sad')
      } else if (e.reason === 'answer' && ran >= LONG_TURN_MS) {
        await playMoment($, 'dancing')
        await playSound($, 'done')
      }
    }
    const result = await next(e)
    lastStamp = 0
    await stampActivity($)
    return result
  })

  on('tool.call', async ($, e, next) => {
    const id = nextToolId++
    runningTools.add(id)
    $.clock.after(WAIT_AFTER_MS, async () => {
      if (runningTools.has(id)) await update($, clawdWaiting, () => true)
    })
    try {
      const result = await next(e)
      // a failed step is common and often soon fixed, so it makes no sound
      // a step you stopped yourself did not fail
      if (result.isError && !next.signal.aborted) await playMoment($, 'sad')
      return result
    } finally {
      runningTools.delete(id)
      if (runningTools.size === 0) await update($, clawdWaiting, () => false)
    }
  })

  on('ui.render', { component: 'Backdrop' }, async ($, e, next) => {
    if (e.props.plugin !== $.plugin.name || (e.surface !== 'desktop' && e.surface !== 'mobile')) return next(e)
    const ui = $.ui.resolve(e)
    if (!('Svg' in ui)) return next(e)
    const { layer: bare, alt } = BACKDROPS[await moodOf($, await read($, turnRunning))]
    const layer = dress(bare, await wornArt($))
    await read($, fadeEnds)
    const t = await $.clock.now()
    if (shown === undefined) {
      shown = { layer, alt, since: t, fadedAt: t, picture: backdropPicture(layer) }
    } else if (shown.layer !== layer && t >= shown.fadedAt) {
      const before = { layer: shown.layer, seconds: (t - shown.since) / 1000 }
      shown = { layer, alt, since: t, fadedAt: t + FADE_MS, picture: backdropPicture(layer, before) }
    } else if (shown.layer !== layer && !isRedrawDue) {
      // the mood changed in the middle of a fade: let that one finish, then look again
      isRedrawDue = true
      $.clock.after(shown.fadedAt - t, async () => {
        isRedrawDue = false
        await update($, fadeEnds, n => n + 1)
      })
    }
    return <ui.Svg source={shown.picture} alt={shown.alt} isInteractive />
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)

    const s = (await read($, snapshot)) ?? {
      context: null,
      fiveHour: null,
      sevenDay: null,
      cacheExpiresAt: null,
    }
    const t = await read($, now)
    const busy = await read($, isRewriting)

    const left = s.cacheExpiresAt === null ? 0 : s.cacheExpiresAt - t
    const minutes = Math.ceil(left / 60_000)
    const isWarm = left > 0

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui

    const ring = (key: string, label: string, percent: number | null) => {
      const text = `${label} ${figure(percent)}`
      if (e.surface === 'terminal' || !('Svg' in ui)) {
        return (
          <Box key={key} flexDirection="row">
            <Text color={percent === null ? 'inactive' : tone(percent)}>{ringGlyph(percent)} </Text>
            <Text>{text}</Text>
          </Box>
        )
      }
      const { Svg } = ui
      return (
        <Box key={key} flexDirection="row" alignItems="center" gap={1}>
          <Svg source={ringSvg(percent)} alt={`${label}: ${figure(percent)} used`} width={18} height={18} />
          <Text>{text}</Text>
        </Box>
      )
    }

    const masterPrompt = async () => {
      if (await read($, isRewriting)) return
      const draft = await $.prompt.read()
      if (draft.text.trim() === '') {
        $.ui.toast('Type a draft in the prompt box first, then press Master prompt.')
        return
      }
      await update($, isRewriting, () => true)
      // The model call can take longer than a press may run, so it runs on a timer.
      $.clock.after(0, () => void rewrite($, draft.text))
    }

    const mood = await moodOf($, e.props.isWorking)
    const look = LOOKS[mood]
    const worn = await read($, outfit)
    const art = dress(look.art ?? ALL_TRICKS[((await read($, clawdPress)).count - 1) % ALL_TRICKS.length] ?? CLAWD_IDLE, await wornArt($))

    const clawd = (
      <Button key="clawd" plain label={`Clawd, ${look.says}`} onPress={() => pokeClawd($)}>
        {e.surface === 'terminal' || !('Svg' in ui) ? (
          <Text color={CLAWD}>{look.glyph}</Text>
        ) : (
          <Box>
            <ui.Svg
              key="clawd-art"
              source={art}
              alt={`Clawd, ${look.says}`}
              {...ART}
            />
          </Box>
        )}
      </Button>
    )

    const cache = (
      <Text color={isWarm ? 'warning' : 'inactive'}>
        {isWarm ? `Cache ${minutes}m left` : 'Cache cold'}
      </Text>
    )
    const master =
      e.surface === 'terminal' || !('Svg' in ui) ? (
        <Button key="master" label={busy ? 'Rewriting…' : 'Master prompt'} hotkey="m" variant="primary" onPress={masterPrompt} />
      ) : (
        <Button key="master" plain label={busy ? 'Rewriting…' : 'Master prompt'} onPress={masterPrompt}>
          <Box>
            <ui.Svg source={masterSvg(busy)} alt={busy ? 'Rewriting…' : 'Master prompt'} width={MASTER_WIDTH} height={28} />
          </Box>
        </Button>
      )
    const hasSound = await read($, isSoundOn)
    const sound = (
      <Button key="sound" plain label={hasSound ? 'Mute Clawd' : 'Unmute Clawd'} onPress={() => toggleSound($)}>
        {e.surface === 'terminal' || !('Svg' in ui) ? (
          <Text color={hasSound ? undefined : 'inactive'}>{hasSound ? '♪ on' : '♪ off'}</Text>
        ) : (
          <Box>
            <ui.Svg source={speakerSvg(hasSound)} alt={hasSound ? 'Sound on' : 'Sound off'} width={28} height={28} />
          </Box>
        )}
      </Button>
    )
    const rings = [ring('ctx', 'Context', s.context), ring('5h', '5h', s.fiveHour), ring('7d', '7d', s.sevenDay)]

    if (e.surface !== 'desktop') {
      return (
        <Box flexDirection="row" alignItems="center" gap={2} flexWrap="wrap">
          {rings}
          {cache}
          {clawd}
          {sound}
          {master}
        </Box>
      )
    }

    const { Client, Svg } = $.ui.resolve(e)
    const isGuideOpen = await read($, guideOpen)
    const tab = await read($, guideTab)
    const playing = (await read($, clawdShow)).mood
    const outfits = await wardrobe($)
    const wearing = await wornArt($)
    return (
      <Box flexDirection="column" gap={1}>
        {isGuideOpen && (
          <Box key="guide" flexDirection="column" gap={1}>
            {tab === 'outfits' ? (
              <Box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={1}>
                {outfits.map(({ id, name, art }) => (
                  <Button key={`wear-${id}`} plain label={`Wear: ${name}`} onPress={() => wear($, id)}>
                    <Box flexDirection="column" alignItems="center">
                      <Svg source={dress(CLAWD_MODEL, art)} alt={`Clawd wearing: ${name}`} {...ART} />
                      <Text bold={id === worn} dimColor={id !== worn}>{`${id === worn ? '✓ ' : ''}${name}`}</Text>
                    </Box>
                  </Button>
                ))}
              </Box>
            ) : (
              <Box flexDirection="row" flexWrap="wrap" columnGap={2} rowGap={1}>
                {REACTIONS.filter(({ to }) => to === tab).map(({ mood: shows, name, how, art }) => (
                  <Button key={`play-${shows}`} plain label={`Play: ${name}`} onPress={() => showReaction($, shows)}>
                    <Box flexDirection="row" alignItems="center" gap={1} width={25}>
                      <Svg source={dress(art, wearing)} alt={`Clawd: ${name}`} {...ART} />
                      <Box flexDirection="column" flexShrink={1}>
                        <Text bold>{name}</Text>
                        <Text dimColor>{shows === playing ? '▶ Click to stop' : how}</Text>
                      </Box>
                    </Box>
                  </Button>
                ))}
              </Box>
            )}
            {/* next to the bar, so it stays put whatever the height of what is above */}
            <Box flexDirection="row" alignItems="center" gap={1}>
              {GUIDE_TABS.map(({ id, name, width }) => (
                <Button key={`tab-${id}`} plain label={name} onPress={() => update($, guideTab, () => id)}>
                  <Box>
                    <Svg source={wordSvg(name, width, id === tab)} alt={name} width={width} height={28} />
                  </Box>
                </Button>
              ))}
              <Box flexGrow={1} />
              <Button key="close-guide" plain label="Close" onPress={() => update($, guideOpen, () => false)}>
                <Box>
                  <Svg source={wordSvg('Close', 60, true)} alt="Close" width={60} height={28} />
                </Box>
              </Button>
            </Box>
          </Box>
        )}
        <Box flexDirection="row" alignItems="center" gap={2} flexWrap="wrap">
          <Box position="relative" flexDirection="row" alignItems="center" gap={2} flexWrap="wrap">
            {rings}
            {cache}
            <Box position="absolute" top={0} left={0} right={0} bottom={0}>
              <Client key="over-rings" module="./right-click.tsx" props={null} width="100%" height="100%" />
            </Box>
          </Box>
          <Box flexDirection="row" alignItems="center" gap={1} flexShrink={0}>
            <Box position="relative">
              {clawd}
              <Box position="absolute" top={0} left={0} right={0} bottom={0}>
                <Client key="over-clawd" module="./right-click.tsx" props={null} width="100%" height="100%" />
              </Box>
            </Box>
            {sound}
            {master}
          </Box>
        </Box>
      </Box>
    )
  })
}
