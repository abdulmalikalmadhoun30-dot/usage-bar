/** The parts of the list a right-click opens. */
export type GuideTab = 'outfits' | 'you' | 'claude'

/** Everything Clawd can be up to. */
export type Mood =
  | 'happy' | 'trick' | 'working' | 'waiting' | 'writing' | 'asleep'
  | 'power' | 'celebrate' | 'sad' | 'dancing' | 'sweating'

/** What Clawd can wear. */
export type Outfit = 'none' | 'crown' | 'shades' | 'wizard' | 'santa' | 'cowboy' | 'pirate' | 'headphones' | 'own'

/** An outfit of your own, from `own/outfit.json` in the mod's folder: SVG on his 11 x 7 grid. */
export type OwnOutfit = { name: string; art: string }

export type Snapshot = {
  /** Context window fill, 0 to 100; null before the first response. */
  context: number | null
  /** Percent used of the 5-hour window; null with no reading. */
  fiveHour: number | null
  /** Percent used of the 7-day window; null with no reading. */
  sevenDay: number | null
  /** When the prompt cache expires, in $.clock.now() ms; null when nothing is cached. */
  cacheExpiresAt: number | null
}

declare module 'claude-code' {
  interface PluginState {
    'usage-bar': {
      snapshot: Snapshot | null
      now: number
      isRewriting: boolean
      /** Presses on Clawd so far, and whether his trick is still playing. */
      clawdPress: { count: number; isActive: boolean }
      /** Whether the list of Clawd's reactions is open. */
      guideOpen: boolean
      /** Which part of that list shows. */
      guideTab: GuideTab
      /** What Clawd wears. */
      outfit: Outfit
      /** The outfit only you have, if you made one. */
      ownOutfit: OwnOutfit | null
      /** Whether Clawd's sounds play. */
      isSoundOn: boolean
      /** Whether a tool has run long enough that Clawd sits back and waits. */
      clawdWaiting: boolean
      /** The short reaction playing, if any, and how many have played. */
      clawdMoment: { count: number; kind: 'sad' | 'dancing' | null }
      /** The reaction picked from the list and playing now, if any, and how many have played. */
      clawdShow: { count: number; mood: Mood | null }
      /** When you last did something, in $.clock.now() ms; 0 before the first. */
      lastActive: number
      /** W celebrations so far, and whether one is playing. */
      clawdW: { count: number; isActive: boolean }
      /** Whether you are typing in the prompt box right now. */
      clawdWriting: boolean
      /** Whether you told Clawd to sleep; typing, sending or pressing wakes him. */
      clawdNap: boolean
      /** Whether Claude's main turn is running, for the backdrop. */
      turnRunning: boolean
      /** Counts the backdrop fades that ended with another mood waiting. */
      fadeEnds: number
    }
  }
}
