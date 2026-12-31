# FairMap

A SillyTavern extension that gives the chat AI a map of the story's world, so rooms stay where they are and people and things stay where they were left.

The AI gets the map with every request. When someone or something changes place, it records that with a tool call, and the extension checks it against the map. If you allow it, the AI also puts new places on the map as the story finds them.

## Install

In SillyTavern, open Extensions, click Install Extension, paste this URL, and confirm:

```
https://github.com/elana-voss/SillyTavern-Extension-FairMap
```

It needs SillyTavern 1.20.0 or newer, and a Chat Completion model that supports tool calling.

## Setup

1. In the Chat Completion Presets panel, tick **Enable function calling**.
2. In the API panel, set Prompt Post-Processing to `None` or to one of the "with tools" options.

If something is missing, the map window says what.

## Use

Open a chat, then **Map** in the Extensions menu (the wand beside the message box). Let the AI **make a map from the card and lorebook**, paste or write one, or start from the example. Check it and save.

- **Make a map from the card and lorebook**: one call to the model you chat with. It reads the card (in a group, all cards), the active lorebook entries and the chat so far.
- **The AI may add new places**: off, the map is complete and the AI keeps to it; on, it grows with the story.
- **Start new chats with this map**: keeps the map, as shown, with the character.
- The window always shows the map as it stands. You can correct it at any time. A last line `HERE: place` means the story has cut away to a scene without you.

The map costs tokens: about 1,300 to 2,500 in each request, depending on its size, and one more request whenever someone moves.

Swipe, delete or regenerate a reply, or branch the chat, and the map follows. One limit: a map you edited by hand is the new starting point, so a swipe or a branch from an earlier message starts from it too.

## The map

```
world Eldra
  town Millford
    "Small walled market town on a river"
    road north to Kesh: 30km, 1d walk | 4h ride
    building Inn
      room hall: east kitchen, up landing, out
      room kitchen: down cellar
      room landing
      room cellar
  town Kesh

@user: Eldra/Millford/Inn/hall
@Mira: Eldra/Millford/Inn/kitchen
@brass key: @Mira
```

- Indented means inside. Each line starts with a type: `world planet country region island forest city town village district building castle house inn shop ship station floor area`, `room spot street square`, or `road path trail passage`. For others, put a line at the top: `types: temple = area, bay = site, river = route`.
- After the colon come the ways out: direction, then where it leads. Directions are north, east, south, west, northeast and so on, up, down, in and out. `out` leads to the place around it. The way back is added by itself; `oneway` before the direction prevents that.
- A road names its end, then distance and times. Write the way back only if it differs.
- A line in quotes describes the place or road above it.
- `@Name` is a character or item: in a place, on a road (`Millford to Kesh, halfway`), or carried (`@Mira`). `@user` is you.
- Names with `/`, `,`, `:`, `@` or the word "to" go in quotes.

More examples are in `docs/examples`.

## Development

`npm test`. `index.js` is the only file that uses SillyTavern; the rest is in `src/`.
