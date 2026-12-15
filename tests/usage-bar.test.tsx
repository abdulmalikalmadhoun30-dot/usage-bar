import { expect, mock, test } from 'claude-code/testing'
import type { On, SessionUsage } from 'claude-code'

const BAND = {
  plugin: 'usage-bar',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const SURFACES = ['terminal', 'desktop'] as const
const T0 = 1_000_000

function usage(over: Partial<SessionUsage> = {}): SessionUsage {
  return {
    startedAt: 0,
    context: { tokens: 84_000, window: 200_000, percent: 42 },
    rateLimits: [
      { kind: 'five_hour', percentUsed: 63.5 },
      { kind: 'seven_day', percentUsed: 12 },
    ],
    promptCache: { isWarm: true, expiresAt: T0 + 37 * 60_000, ttl: '1h' },
    ...over,
  }
}

function engine(on: On, u: SessionUsage, ownFile?: { name: string; art: string }) {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: u }))
  on('fs.read', (_, e) => {
    if (!ownFile || !/own.outfit\.json$/.test(e.path)) throw new Error('no such file')
    return { value: JSON.stringify(ownFile) }
  })
  const kept = new Map<string, unknown>()
  on('store.get', (_, e) => ({ value: kept.get(e.key) }))
  on('store.set', (_, e) => {
    kept.set(e.key, e.value)
    return { value: undefined }
  })
  return kept
}

test('the bar shows context, 5h, 7d rings and a warm cache, on both surfaces', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, usage())
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ type: 'Text', text: /Context 42%/ }))?.text).toBe('Context 42%')
    expect((await ui.find({ type: 'Text', text: /^5h/ }))?.text).toBe('5h 64%')
    expect((await ui.find({ type: 'Text', text: /^7d/ }))?.text).toBe('7d 12%')
    expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache 37m left')
    expect(await ui.find({ type: 'Button', key: 'master' })).toBeTruthy()
    await ui.unmount()
  }
})

test('the cache counts down and turns cold', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage({ promptCache: { isWarm: true, expiresAt: T0 + 2 * 60_000, ttl: '1h' } }))
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache 2m left')

  await clock.advance(90_000)
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache 1m left')

  await clock.advance(60_000)
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache cold')
  await ui.unmount()
})

test('a measurement updates the rings without a model call', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, usage())
  let modelCalls = 0
  on('model.complete', () => {
    modelCalls += 1
    return { value: { isAnswered: false, reason: 'aborted' } } as never
  })
  on('session.measure', (_, e) => ({ changed: e.changed }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.session.measure({
    context: { tokens: 180_000, window: 200_000, percent: 90 },
    rateLimits: [{ kind: 'five_hour', percentUsed: 99 }],
    changed: ['context', 'rateLimits'],
  } as never)

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await ui.find({ type: 'Text', text: /Context/ }))?.text).toBe('Context 90%')
  expect((await ui.find({ type: 'Text', text: /^5h/ }))?.text).toBe('5h 99%')
  expect((await ui.find({ type: 'Text', text: /^7d/ }))?.text).toBe('7d –')
  expect((await ui.find({ type: 'Text', text: /Cache/ }))?.text).toBe('Cache cold')
  expect(modelCalls).toBe(0)
  await ui.unmount()
})

test('Master prompt rewrites the draft and puts it back in the box', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  const draft = 'fix the login bug'
  let asked = ''
  let filled = ''
  on('prompt.read', () => ({ value: { text: draft, cursor: draft.length } }))
  on('model.complete', (_, e) => {
    asked = e.prompt
    return {
      value: {
        isAnswered: true,
        text: '  Find and fix the login bug, add a regression test, and verify.  ',
        model: 'opus',
        usage: { input_tokens: 10, output_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 },
      },
    } as never
  })
  on('prompt.fill', (_, e) => {
    filled = e.text
    return { isFilled: true } as never
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  for (const surface of SURFACES) {
    filled = ''
    const ui = await $.ui.mount({ ...BAND, surface })
    await ui.press({ key: 'master' })
    expect((await ui.find({ type: 'Button', key: 'master' }))?.text).toBe('Rewriting…')
    await clock.advance(0)
    expect(asked).toContain(draft)
    expect(filled).toBe('Find and fix the login bug, add a regression test, and verify.')
    await ui.unmount()
  }
})

test('Master prompt with an empty draft calls no model', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, usage())
  let modelCalls = 0
  let toast = ''
  on('prompt.read', () => ({ value: { text: '   ', cursor: 0 } }))
  on('model.complete', () => {
    modelCalls += 1
    return {} as never
  })
  on('ui.toast', (_, e) => {
    toast = String((e as { text?: string }).text ?? '')
    return { value: undefined } as never
  })
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  await ui.press({ key: 'master' })
  expect(modelCalls).toBe(0)
  expect(toast).toMatch(/Type a draft/)
  await ui.unmount()
})

test('Clawd is happy when idle, works at a laptop while Claude works, and does a trick when pressed', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const mood = async (ui: { find: (q: { type: string; key: string }) => Promise<{ props: Record<string, unknown> } | undefined> }) =>
    (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  const idle = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect(await mood(idle)).toBe('Clawd, happy')

  await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
  expect(await mood(idle)).toBe('Clawd, doing a trick')
  await clock.advance(2_500)
  expect(await mood(idle)).toBe('Clawd, happy')
  await idle.unmount()

  const busy = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, isWorking: true } })
  expect(await mood(busy)).toBe('Clawd, working at his laptop')
  await busy.unmount()
})

test('Clawd waits while a long task runs, and goes back to work when it ends', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  let finish = () => {}
  on('tool.call', () => new Promise(done => { finish = () => done({ result: {} }) }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, isWorking: true } })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  const render = $.tool.call({ tool: 'Bash', command: 'render' })
  await clock.advance(1_000)
  expect(await mood()).toBe('Clawd, working at his laptop')
  await clock.advance(2_000)
  expect(await mood()).toBe('Clawd, waiting for a task to finish')
  finish()
  await render
  expect(await mood()).toBe('Clawd, working at his laptop')
  await ui.unmount()
})

test('Clawd falls asleep when you are away, and wakes when you press him', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  await clock.advance(2 * 60_000)
  expect(await mood()).toBe('Clawd, happy')
  await clock.advance(90_000)
  expect(await mood()).toBe('Clawd, asleep')

  await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
  expect(await mood()).toBe('Clawd, doing a trick')
  await clock.advance(2_500)
  expect(await mood()).toBe('Clawd, happy')
  await ui.unmount()
})

test('the fourth press powers Clawd up for longer than the other tricks', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  for (let i = 0; i < 3; i++) {
    await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
    await clock.advance(2_500)
  }
  await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
  expect(await mood()).toBe('Clawd, powering up')
  await clock.advance(11_000)
  expect(await mood()).toBe('Clawd, powering up')
  await clock.advance(2_000)
  expect(await mood()).toBe('Clawd, happy')
  await ui.unmount()
})

test('sending a W makes Clawd celebrate, and "w/" for "with" does not', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  const send = (text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })
  await send('w/ tests please')
  expect(await mood()).toBe('Clawd, happy')

  for (const w of ['W', 'w!!', 'big W', "that's a w", 'www']) {
    await send(w)
    expect(await mood()).toBe('Clawd, celebrating a W')
    await clock.advance(16_000)
    expect(await mood()).toBe('Clawd, happy')
  }
  await ui.unmount()
})

test('saying "sleep" puts Clawd to sleep at once, even while Claude answers, and a press wakes him', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, isWorking: true } })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label
  const send = (text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

  await send('sleep')
  expect(await mood()).toBe('Clawd, asleep')
  await clock.advance(60_000)
  expect(await mood()).toBe('Clawd, asleep')

  await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
  expect(await mood()).toBe('Clawd, doing a trick')
  await clock.advance(2_500)
  expect(await mood()).toBe('Clawd, working at his laptop')

  await send('Goodnight Clawd!')
  expect(await mood()).toBe('Clawd, asleep')
  await send('fix the bug please')
  expect(await mood()).toBe('Clawd, working at his laptop')
  await ui.unmount()
})

test('the backdrop behind the window follows Clawd\'s mood', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  on('prompt.submit', (_, e) => ({ text: e.text }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({
    plugin: 'usage-bar',
    component: 'Backdrop',
    surface: 'desktop',
    props: { scene: 'clawd-mood', plugin: 'usage-bar', glass: false, overrideColorScheme: 'dark' },
  })
  const bar = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const scene = async () => (await ui.find({ type: 'Svg' }))?.props.alt
  const send = (text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

  const picture = async () => String((await ui.find({ type: 'Svg' }))?.props.source)
  expect(await scene()).toMatch(/embers/)
  expect(await picture()).not.toContain('fade-in')
  await send('w')
  expect(await scene()).toMatch(/Confetti/)
  // both places are in the picture, the new one fading in
  expect(await picture()).toContain('fade-in')
  // a mood that changes mid-fade waits for the fade to end
  await clock.advance(500)
  await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
  expect(await scene()).toMatch(/Confetti/)
  await clock.advance(5_000)
  await send('gn')
  // the party may still be fading out: the night comes in once it has
  await clock.advance(2_000)
  expect(await scene()).toMatch(/night sky/)
  await $.ui.press({ plugin: 'usage-bar', key: 'clawd' })
  await clock.advance(5_000)
  expect(await scene()).toMatch(/embers/)
  await bar.unmount()
  await ui.unmount()
})

test('a right-click on the bar lists every reaction and how to get it, and a left-click still pokes Clawd', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const shows = async (text: RegExp) => (await ui.find({ type: 'Text', text })) !== undefined
  const isOpen = async () => (await ui.find({ type: 'Button', key: 'close-guide' })) !== undefined

  expect(await isOpen()).toBe(false)
  for (const sheet of ['over-rings', 'over-clawd']) {
    await ui.pointer({ type: 'down', button: 'right', x: 1, y: 0, in: sheet })
    for (const [tab, names] of [
      ['claude', ['Working', 'Waiting', 'Dancing', 'Sad', 'Sweating']],
      ['outfits', ['✓ Nothing', 'Crown', 'Headphones']],
      ['you', ['Happy', 'Trick', 'Power-up', 'Taking notes', 'Asleep', 'Celebrating']],
    ] as const) {
      await ui.press({ key: `tab-${tab}` })
      for (const name of names) expect(await shows(new RegExp(`^${name}$`))).toBe(true)
      // whichever part shows, the way out is there
      expect(await isOpen()).toBe(true)
    }
    expect(await shows(/Send "w"/)).toBe(true)
    await ui.pointer({ type: 'down', button: 'right', x: 1, y: 0, in: sheet })
    expect(await isOpen()).toBe(false)
  }

  await ui.pointer({ type: 'down', button: 'right', x: 1, y: 0, in: 'over-rings' })
  await ui.press({ key: 'close-guide' })
  expect(await isOpen()).toBe(false)

  await ui.pointer({ type: 'down', button: 'left', x: 1, y: 0, in: 'over-clawd' })
  expect((await ui.find({ type: 'Button', key: 'clawd' }))?.props.label).toBe('Clawd, doing a trick')
  await clock.advance(2_500)
  await ui.pointer({ type: 'down', button: 'left', x: 1, y: 0, in: 'over-rings' })
  expect((await ui.find({ type: 'Button', key: 'clawd' }))?.props.label).toBe('Clawd, happy')
  await ui.unmount()
})

test('Clawd is sad for a moment when a step fails, and not when it works', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  let fails = false
  on('tool.call', () => (fails ? { isError: true, result: 'no', text: 'no' } : { result: {} }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, isWorking: true } })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  await $.tool.call({ tool: 'Bash', command: 'ok' })
  expect(await mood()).toBe('Clawd, working at his laptop')
  fails = true
  await $.tool.call({ tool: 'Bash', command: 'bad' })
  expect(await mood()).toBe('Clawd, sad that something failed')
  await clock.advance(19_000)
  expect(await mood()).toBe('Clawd, sad that something failed')
  await clock.advance(2_000)
  expect(await mood()).toBe('Clawd, working at his laptop')
  await ui.unmount()
})

test('Clawd dances when a long task is done, not a short or a stopped one, and is sad when a reply fails', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label
  const turn = async (turnId: string, ms: number, reason: string) => {
    await $.turn.start({ text: 'go', turnId } as never)
    await clock.advance(ms)
    await $.turn.complete({ answer: 'done', turnId, reason } as never)
    const now = await mood()
    await clock.advance(21_000)
    expect(await mood()).toBe('Clawd, happy')
    return now
  }

  expect(await turn('short', 20_000, 'answer')).toBe('Clawd, happy')
  expect(await turn('long', 70_000, 'answer')).toBe('Clawd, dancing, the long task is done')
  expect(await turn('stopped', 70_000, 'aborted')).toBe('Clawd, happy')
  expect(await turn('broken', 5_000, 'error')).toBe('Clawd, sad that something failed')
  await ui.unmount()
})

test('Clawd sweats when a ring reaches 90%, with the volcano behind him', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, usage({ rateLimits: [{ kind: 'five_hour', percentUsed: 91 }] as never }))
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const bar = await $.ui.mount({ ...BAND, surface: 'desktop' })
  expect((await bar.find({ type: 'Button', key: 'clawd' }))?.props.label).toBe('Clawd, sweating, a limit is nearly full')
  const ui = await $.ui.mount({
    plugin: 'usage-bar',
    component: 'Backdrop',
    surface: 'desktop',
    props: { scene: 'clawd-mood', plugin: 'usage-bar', glass: false, overrideColorScheme: 'dark' },
  })
  expect((await ui.find({ type: 'Svg' }))?.props.alt).toMatch(/volcano/)
  await ui.unmount()
  await bar.unmount()
})

test('an outfit you pick is worn in the bar, the list and the backdrop, and kept for the next chat', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const kept = engine(on, usage())
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const scene = await $.ui.mount({
    plugin: 'usage-bar',
    component: 'Backdrop',
    surface: 'desktop',
    props: { scene: 'clawd-mood', plugin: 'usage-bar', glass: false, overrideColorScheme: 'dark' },
  })
  const GOLD = /#f5c542/
  const bar = async () => String((await ui.findAll({ type: 'Svg' })).find(x => /^Clawd, /.test(String(x.props.alt)))?.props.source)
  const behind = async () => String((await scene.find({ type: 'Svg' }))?.props.source)
  expect(await bar()).not.toMatch(GOLD)
  expect(await behind()).not.toMatch(GOLD)
  expect(await bar()).not.toMatch(/worn/)
  expect(await behind()).not.toMatch(/worn/)

  await ui.pointer({ type: 'down', button: 'right', x: 1, y: 0, in: 'over-rings' })
  await ui.press({ key: 'tab-outfits' })
  await ui.press({ key: 'wear-crown' })
  expect(await ui.find({ type: 'Text', text: /^✓ Crown$/ })).toBeTruthy()
  expect(await bar()).toMatch(GOLD)
  expect(await behind()).toMatch(GOLD)

  expect(kept.get('outfit')).toBe('crown')

  // another chat picks something else: this one follows at its next tick
  kept.set('outfit', 'santa')
  await clock.advance(31_000)
  expect(await ui.find({ type: 'Text', text: /^✓ Santa hat$/ })).toBeTruthy()
  // a value no version knows is nothing at all
  kept.set('outfit', 'toaster')
  await clock.advance(31_000)
  expect(await ui.find({ type: 'Text', text: /^✓ Nothing$/ })).toBeTruthy()
  await scene.unmount()
  await ui.unmount()
})

test('Clawd makes his sounds at the right moments, and none once muted', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  const kept = engine(on, usage())
  const played: string[] = []
  on('audio.play', (_, e) => {
    played.push(JSON.stringify(e).match(/sounds\/(\w+)\.wav/)?.[1] ?? '?')
    return { value: undefined } as never
  })
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ isError: true, result: 'no', text: 'no' }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const heard = async () => {
    await clock.advance(10)
    return played.splice(0).join()
  }
  const turn = async (turnId: string, ms: number, reason: string) => {
    await $.turn.start({ text: 'go', turnId } as never)
    await clock.advance(ms)
    await $.turn.complete({ answer: 'done', turnId, reason } as never)
  }

  for (const sound of ['trick', 'trick', 'trick', 'power']) {
    await ui.press({ key: 'clawd' })
    expect(await heard()).toBe(sound)
  }
  await $.prompt.submit({ text: 'w' } as never)
  expect(await heard()).toBe('win')
  await $.prompt.submit({ text: 'gn' } as never)
  expect(await heard()).toBe('sleep')
  await $.tool.call({ tool: 'Bash', command: 'bad' })
  expect(await heard()).toBe('')
  await turn('short', 5_000, 'answer')
  expect(await heard()).toBe('')
  await turn('long', 70_000, 'answer')
  expect(await heard()).toBe('done')
  await turn('broken', 5_000, 'error')
  expect(await heard()).toBe('sad')

  await ui.press({ key: 'sound' })
  expect((await ui.find({ type: 'Button', key: 'sound' }))?.props.label).toBe('Unmute Clawd')
  await ui.press({ key: 'clawd' })
  expect(await heard()).toBe('')
  expect(kept.get('isSoundOn')).toBe(false)
  await ui.press({ key: 'sound' })
  expect(await heard()).toBe('trick')
  await ui.unmount()
})

test('an outfit of your own joins the list and is worn like the rest', async ($, on) => {
  mock.clock(on, { now: T0 })
  const kept = engine(on, usage(), { name: 'Mine', art: '<circle cx="5" cy="0" r="1" fill="#123456"/>' })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.pointer({ type: 'down', button: 'right', x: 1, y: 0, in: 'over-rings' })
  await ui.press({ key: 'tab-outfits' })
  await ui.press({ key: 'wear-own' })
  expect(await ui.find({ type: 'Text', text: /^✓ Mine$/ })).toBeTruthy()
  expect(kept.get('outfit')).toBe('own')
  const bar = (await ui.findAll({ type: 'Svg' })).find(x => /^Clawd, /.test(String(x.props.alt)))
  expect(String(bar?.props.source)).toMatch(/#123456/)
  await ui.unmount()
})

test('clicking a reaction in the list plays it in the bar, the backdrop and the speakers, until it ends or you stop it', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  on('theme.set', () => ({ value: { isDrawn: true, requestId: 'look' } }))
  const played: string[] = []
  on('audio.play', (_, e) => {
    played.push(JSON.stringify(e).match(/sounds\/(\w+)\.wav/)?.[1] ?? '?')
    return { value: undefined } as never
  })
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  // even while Claude works
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop', props: { ...BAND.props, isWorking: true } })
  const scene = await $.ui.mount({
    plugin: 'usage-bar',
    component: 'Backdrop',
    surface: 'desktop',
    props: { scene: 'clawd-mood', plugin: 'usage-bar', glass: false, overrideColorScheme: 'dark' },
  })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label
  const behind = async () => (await scene.find({ type: 'Svg' }))?.props.alt
  await ui.pointer({ type: 'down', button: 'right', x: 1, y: 0, in: 'over-rings' })

  for (const [key, says, place, sound] of [
    ['sad', /sad/, /rainy street/, 'sad'],
    ['dancing', /dancing/, /disco/, 'done'],
    ['sweating', /sweating/, /volcano/, ''],
    ['celebrate', /celebrating/, /fireworks/, 'win'],
    ['power', /powering up/, /blue light/, 'power'],
    ['waiting', /waiting/, /hourglass/, ''],
    ['writing', /taking notes/, /paper planes/, ''],
    ['asleep', /asleep/, /night sky/, 'sleep'],
    ['happy', /happy/, /sunset/, ''],
  ] as const) {
    await ui.press({ key: `tab-${['happy', 'power', 'writing', 'asleep', 'celebrate'].includes(key) ? 'you' : 'claude'}` })
    await ui.press({ key: `play-${key}` })
    await clock.advance(2_000)
    expect(await mood()).toMatch(says)
    expect(await behind()).toMatch(place)
    expect(played.splice(0).join()).toBe(sound)
  }

  // the rain stays a good while, then Clawd goes back to what he was doing
  await ui.press({ key: 'tab-claude' })
  await ui.press({ key: 'play-sad' })
  await clock.advance(18_000)
  expect(await mood()).toMatch(/sad/)
  expect(await ui.find({ type: 'Text', text: /Click to stop/ })).toBeTruthy()
  await clock.advance(3_000)
  expect(await mood()).toMatch(/working/)

  // a second click stops it, and something newer takes its place
  await ui.press({ key: 'play-sad' })
  await ui.press({ key: 'play-sad' })
  expect(await mood()).toMatch(/working/)
  await ui.press({ key: 'play-sad' })
  await $.prompt.submit({ text: 'w' } as never)
  expect(await mood()).toMatch(/celebrating/)
  await clock.advance(16_000)
  await ui.press({ key: 'tab-you' })
  for (let i = 0; i < 5; i++) {
    await ui.press({ key: 'play-trick' })
    expect(await mood()).toBe('Clawd, doing a trick')
  }
  await scene.unmount()
  await ui.unmount()
})

test('the newest thing you do cuts a long reaction short', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('tool.call', () => ({ isError: true, result: 'no', text: 'no' }) as never)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label
  const send = (text: string) => $.prompt.submit({ text } as never)

  await send('w')
  await ui.press({ key: 'clawd' })
  expect(await mood()).toBe('Clawd, doing a trick')
  await send('w')
  await send('gn')
  expect(await mood()).toBe('Clawd, asleep')
  await ui.press({ key: 'clawd' })
  await clock.advance(2_500)
  expect(await mood()).toBe('Clawd, happy')
  await $.tool.call({ tool: 'Bash', command: 'bad' })
  expect(await mood()).toBe('Clawd, sad that something failed')
  await send('try again')
  expect(await mood()).toBe('Clawd, happy')
  // a party cut short does not end the next one early
  await send('w')
  await clock.advance(10_000)
  await send('w')
  await clock.advance(10_000)
  expect(await mood()).toBe('Clawd, celebrating a W')
  await ui.unmount()
})

test('the rain stops once Claude recovers, and nothing is left on after a reload', async ($, on) => {
  mock.clock(on, { now: T0 })
  engine(on, usage())
  on('prompt.submit', (_, e) => ({ text: e.text }) as never)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('tool.call', () => ({ isError: true, result: 'no', text: 'no' }) as never)
  const start = () => $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await start()
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const mood = async () => (await ui.find({ type: 'Button', key: 'clawd' }))?.props.label

  for (const reason of ['answer', 'aborted']) {
    await $.turn.start({ text: 'go', turnId: reason } as never)
    await $.tool.call({ tool: 'Bash', command: 'bad' })
    expect(await mood()).toBe('Clawd, sad that something failed')
    await $.turn.complete({ answer: 'fixed', turnId: reason, reason } as never)
    expect(await mood()).toBe('Clawd, happy')
  }

  await $.prompt.submit({ text: 'w' } as never)
  expect(await mood()).toBe('Clawd, celebrating a W')
  await start()
  expect(await mood()).toBe('Clawd, happy')
  await ui.unmount()
})

test('muting stops the sound that is playing', async ($, on) => {
  const clock = mock.clock(on, { now: T0 })
  engine(on, usage())
  let signal: AbortSignal | undefined
  on('audio.play', (_, e, next) => {
    signal = next.signal
    return new Promise(done => next.signal.addEventListener('abort', () => done({ value: undefined } as never)))
  })
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  await ui.press({ key: 'clawd' })
  await clock.advance(10)
  expect(signal?.aborted).toBe(false)
  await ui.press({ key: 'sound' })
  expect(signal?.aborted).toBe(true)
  await ui.unmount()
})
