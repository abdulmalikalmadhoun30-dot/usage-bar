# usage-bar

A mod for Claude Code that puts a small bar above the prompt: how much you have used, a button that improves your prompt, and Clawd, a little pixel buddy who reacts to what you do.

## What's in the bar

- **Usage rings** for your context window, your 5-hour limit and your 7-day limit. They turn from green to amber at 50% and red at 80%.
- **Prompt cache**: whether it is warm, and how many minutes are left.
- **Master prompt** (hotkey `M` in a terminal): rewrites the draft in your prompt box with Opus, so it is clearer and more ambitious. It only replaces the draft; you decide whether to send it. Each rewrite is a model call, so it uses some of your usage.
- **Clawd**, who has moods.

## Clawd's moods

| When | Clawd |
| --- | --- |
| Nothing much is going on | strolls around, happy |
| You press him | does a trick, with a power-up on every fourth press |
| Claude is working | types at his laptop |
| A tool runs for more than 2 seconds | sits back and waits by an hourglass |
| You are typing | takes notes |
| You are away for 3 minutes, or you send "sleep" or "gn" | falls asleep |
| You send "w" | celebrates with confetti |
| A task that took over a minute finishes | dances at the disco |
| A step or a reply fails | is sad, under his own raincloud |
| Any ring reaches 90% | sweats (when nothing else is going on) |

In the desktop app, right-click the bar to dress him and to see all of his reactions and how to get each one. Click one in the list and he plays it for 20 seconds, with its backdrop and sound; click it again to stop. The list has three tabs: outfits, reactions to you and reactions to Claude. Right-click again, or press Close, to put the list away.

He also powers up while Master prompt is rewriting your draft. Words like "sleep" and "w" are still sent to Claude as normal messages.

## Outfits

Right-click the bar in the desktop app and pick one: a crown, sunglasses, a wizard hat, a Santa hat, a cowboy hat, a pirate hat or headphones. He wears it in his reactions and in the backdrops (asleep in the bar, he keeps his nightcap on). Your pick is kept for every chat; chats that are already open follow within 30 seconds.

To give him one only you have, put `own/outfit.json` in the mod's folder: `{ "name": "...", "art": "..." }`, the art being SVG shapes on a grid where his head spans x 1 to 10 and starts at y 0.

## Sounds

Clawd makes a small sound when you press him, when he powers up, when you send "w" or "gn", when a task that took over a minute finishes, and when a whole reply fails. Press the speaker in the bar to mute him in every chat; chats that are already open follow within 30 seconds. They play on a Mac; a Linux or Windows terminal stays quiet.

The sounds are made from scratch by `tools/make-sounds.py`.

## Backdrops

In the desktop app, the whole window gets an animated backdrop to match Clawd's mood: a sunset, a city at night, a desert with a giant hourglass, ink mountains, a moonlit lake, a storm of blue light, fireworks, a rainy street, a disco, or a volcano. They fade from one to the next.

The backdrops replace any other theme you have on, and switch the app to dark mode. In a terminal you get a simpler text version of the bar, with no backdrop.

## Install

At the prompt of a terminal session:

```
/plugin install usage-bar --marketplace abdulmalikalmadhoun30-dot/usage-bar
```

Answer `y` to add the marketplace, then choose a scope (the first one, user, works everywhere).

From a shell:

```
claude plugin install usage-bar --marketplace abdulmalikalmadhoun30-dot/usage-bar
```

In the desktop app, where `/plugin` does not run: click **+** next to the prompt box, then **Plugins**, **Add marketplace** with `abdulmalikalmadhoun30-dot/usage-bar`, then **Add plugin**.

## Version

Built and tested on Claude Code 2.1.345. Older versions may not work: 2.1.302 refuses the Clawd button.

## Unofficial

This is a fan project. It is not made, endorsed or supported by Anthropic.
