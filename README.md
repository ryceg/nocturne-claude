# Nocturne sky

A Claude Desktop backdrop drawn from your Nocturne data: a night sky (a pale dawn in light mode) with nothing behind the conversation's text.

- **Left of the conversation:** current glucose colored by range, trend arrow and delta, eventual glucose, and time in range over 24 h with a low/in/high bar.
- **Right of the conversation:** insulin and carbs on board, last bolus and carbs, pump mode, reservoir and battery, and sensor/site ages with how far through their life they are.
- **Under the message box:** a small sparkline of the last 3 hours plus the forecast. It follows the box's own layout rules (centered right of the sidebar, at most `chatWidth` wide, padded in narrow windows), so it stays attached as the window resizes. In a terminal it is a row of block characters above the prompt.
- **Narrow windows:** the columns fold into one line in the top right.

Range colors follow the thresholds set in your Nocturne.


## Install

At the prompt of a Claude Code terminal session:

```
/plugin install nocturne-sky --marketplace ryceg/nocturne-claude
```

From a shell:

```
claude plugin install nocturne-sky --marketplace ryceg/nocturne-claude
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `ryceg/nocturne-claude`, then Add plugin.

Answer `y` to add the marketplace, then pick a scope. Then link your Nocturne with `/nocturne-connect your-instance.example`.

## Realtime

With Node.js 22 or newer on your computer, the mod keeps a live connection to your Nocturne. New readings, device status and treatments show the moment they land, and the corner says `live`. It runs a small helper with `node`, which subscribes to Nocturne's Socket.IO `/storage` namespace with the mod's access token, the same way AAPS and xDrip+ do. Nocturne joins it only to the collections that token may read. The token is passed on the helper's standard input, never on its command line. If Node isn't there, or the connection drops, the mod checks once a minute instead and retries the connection with growing pauses. Turn it off with the `realtime` setting. Realtime runs wherever Claude Code itself runs on your machine (the desktop app and terminal), not in the mobile app.

## Using it with your own theme

`/nocturne-look plain` drops the sky and the mod's colors and keeps just the numbers on a neutral ground, so the app's own colors show. If another mod sets a theme, plain mode keeps that theme's colors, style and sound and adds only the numbers as its backdrop. `/nocturne-look sky` brings the night sky back, and `/nocturne-look` alone switches between the two. The choice is saved as the `look` setting.

## Linking

1. Run `/nocturne-connect you.nocturne.run` with your instance's address. The mod checks the address by registering itself with Nocturne and starting a device authorization (RFC 8628). It then saves the address as its `url` setting. The code shows in the backdrop and in the transcript.
2. Approve the code in Nocturne. The backdrop fills in within a few seconds.

Once the address is saved, `/nocturne-connect` alone relinks the same instance. Giving a different address unlinks the old one first.

`/nocturne-disconnect` revokes the grant. The mod asks for `glucose.read devices.read treatments.read therapy.read` and never writes.

The refresh token is kept in the mod's own store (`$.store`), shared by every Claude session so they all use one grant. Refreshes are coordinated with a short lock, since Nocturne revokes a grant whose old refresh token is replayed. Mods have no access to the OS keychain, so the store is plain JSON in your Claude profile. The grant is read-only and you can revoke it at any time.

## Settings

| Option | What it does |
| --- | --- |
| `url` | Your Nocturne instance, e.g. `https://you.nocturne.run`. Empty shows the public demo. |
| `units` | `mg/dL` or `mmol/L`. |
| `look` | `Night sky` or `Plain`. `/nocturne-look` switches it. |
| `realtime` | Keep a live connection for instant updates (default on, needs Node.js 22+). |
| `chatWidth` | Width of the message box in px (default 768). The stat columns sit just outside it. |
| `sidebarWidth` | Width of the app's sidebar in px (default 288). The backdrop runs under it, so the layout centers on the room to its right. A mod can't see the sidebar, so after resizing or collapsing it run `/nocturne-sidebar wider`, `narrower` or `hidden` (or a number) until the sparkline sits under the message box. |

It reads `/api/v4/glucose/sensor`, `/api/v4/predictions`, `/api/v4/summary`, `/api/v4/current-therapy-state`, `/api/v4/insulin/boluses` and `/api/v4/nutrition/carbs`.

## License

AGPL-3.0. See [LICENSE](LICENSE).

`hooks/make-colors.js` and `hooks/make-colors.d.ts` are Claude Code's own theme helper, included unmodified as Claude Code's mod guide asks. They belong to their authors and are not covered by this repository's license.
