# Gridlock

A traffic-routing puzzle in your browser. Homes and workplaces appear on the map one by one, and you draw a limited road network to get every commuter to work and back. Last as many days as you can before a workplace fills up with waiting trips. Plain JavaScript on a canvas, no dependencies.

![Gridlock: a small town's road network with commuters on the way to work.](preview.jpg)

## Play

**[▶ Play in your browser](https://cubicobelus.github.io/gridlock/)**: nothing to download or install.

To play offline, download or clone this repo and open `index.html` in a browser.

Gridlock is made for a mouse on a computer screen; a phone layout comes later. Your best days, best scores, unlocked maps and one saved run are kept in your browser's local storage. Nothing is sent anywhere, and **Reset progress** on the map screen clears it.

## How a run goes

- A run starts paused with one house, one workplace of the same colour and a small stock of road tiles. Draw a road between them and the clock starts.
- A day lasts 24 seconds at 1×. A new building arrives every day: mostly houses, a workplace now and then, and a new colour on days 12, 23, 35 and 47 (five colours in all). From day 51 two buildings arrive a day, and from day 84 three.
- Each house sends a car to a workplace of its colour, and after a short stay the car drives home. Cars pick the fastest route when they leave, counting corners, lights and how long cars have been waiting on each road lately.
- Road tiles are a stock, not money. Erasing gives them back in full, so rebuilding only costs you the choice of where.
- Shape matters: cars keep full speed on a straight, slow a little for a 45° bend and a lot for a 90° corner.
- Crossings sort themselves out at first. A crossing of four roads is an all-way stop where cars take turns, and at a T the through road keeps going while turning cars stop. Once a crossing gets busy, a light, a roundabout or a priority sign does better.
- **Cards:** on the first trip, and then every Sunday, pick one of three cards. Each brings a tool or a road pack along with road tiles; the amount varies a little and is shown on the card. Every Sunday also brings 5 road tiles on top. Now and then a card has a catch, marked by a red line: lots of road but busier workplaces for a while, or two tools but the next two buildings arriving at once.
- When the town spreads somewhere only one tool can reach (across a river, say), that tool is in the next offer. Card luck never ends a run; your network does.

## Winning and losing

There is no finish line. Every workplace asks for a car every 11 seconds (slower on Sprawl, where towns are far apart), a little more often each day. Each ask adds a dot around it, and a car arriving clears one. A car that arrives with no dot to clear is stored (up to three) and covers the next ask, so a good network builds a small buffer. More than nine dots and the ring starts to fill; it drains once they are cleared. Over three quarters it turns red and pulses, and a full ring ends the run. Asks keep getting more frequent and the town keeps growing, so every run ends sometime: the goal is to last as many days as you can.

The game over screen shows the days you lasted, your score and the likely cause (houses with no road, a crossing where commuters lost time, routes that are too long, or simply more trips than the roads can carry), and it points at the spot on the map. The score counts trips, and quick trips count more: a trip as fast as a good route scores 1, one that takes twice as long scores half.

Last 25 days on a map to unlock the next one.

## Tools

| Tool | How to use it |
|---|---|
| Traffic light | Click a crossing. It turns green for whichever road has cars waiting, with a short stop between. |
| Roundabout | Click the middle of a crossing with a free 3 by 3 area. Steady flow for busy junctions. |
| Priority sign | Click a crossing. Cars on the road it points along never stop; the side roads wait for a gap. Click again to turn it. |
| Bridge | Drag from land across 1 to 4 tiles of water. |
| Tunnel | Drag under up to 6 tiles of hill or water. The surface stays free. |
| Highway | Click where it starts, then where it ends: any angle, 4 to 20 tiles. Twice road speed, passes over everything, and joins roads only at its two ends. |
| One-way street | Drag along a road to set its direction; drag the other way to turn it round. Cars must always have a way back, so one-ways go on loops. |
| Fast lane | Drag along a road to make cars drive it faster. Good for a long busy stretch. |
| Road pack | More road tiles. |

Bridges and tunnels only turn up on maps with water or hills. The full **How to play** page is on the map screen and in the pause menu.

## Maps

Five made-up places, each built around one tool, which turns up twice as often in its card offers. They unlock in order.

1. **Plain town** (traffic lights): flat land with a park in the middle and a small pond to route around. Learn the basics here.
2. **Old town** (roundabouts): parks and ponds break the land into tight blocks, so every road ends up a crossing, and busy crossings jam fast.
3. **River city** (bridges): a river splits the town. The east bank opens on day 8 and a bridge comes with it; you choose where to cross.
4. **Ridge valley** (tunnels): a hill ridge splits two valleys, with one gap at the far north end. The second valley opens on day 10. Go the long way round or tunnel under.
5. **Sprawl** (highways): a big map with four far-apart neighbourhoods and a river through the middle. The corners open one by one (days 1, 8, 15 and 22), and most trips cross the map.

## Controls

Left-drag draws, right-drag erases. With the erase tool (E), drag a box to clear everything inside it. Scroll to zoom, middle-drag or Space-drag to pan. Space pauses, 1 2 3 set the speed (1×, 2×, 4×), R road, E erase, Ctrl+Z undo, Esc menu. When cards are offered, 1 2 3 pick one.

## Development

- `npm start` runs the dev page at http://localhost:8123/dev.html
- `npm run build` builds the single-file `index.html` from `src/` and `maps/`. Rebuild after every change; a test fails when `index.html` is out of date.
- `npm test` runs the tests
- `python tests/smoke.py` runs the browser smoke test (needs the `playwright` package and drives the installed Edge)
- `node tools/bot.mjs --seeds 5 --days 200` runs the balance bot: it plays every map from fixed seeds without a screen and writes a summary to `out/`
- `npm run perf` times the busiest towns on each map

| Folder | Holds |
|---|---|
| `src/sim/` | The simulation: roads, routes, cars, crossings, demand, cards. No drawing, and the same seed always plays the same, so it runs in Node for tests and the bot |
| `src/render/` | Drawing on the canvas |
| `src/ui/` | HUD, tool tray, cards, map select, menus, how to play |
| `src/input/` | Mouse, touch and keys: drawing roads, placing tools, undo |
| `src/audio/` | Sounds, made with Web Audio |
| `src/tuning.js` | Every tunable number |
| `maps/` | One JSON file per map: terrain, the areas where buildings may appear and when they open, and the tools they guarantee |
| `tools/` | Build, dev server, headless sim, balance bot, perf bench |

## Credits

Outfit font by Rodrigo Fuenzalida via Google Fonts (SIL Open Font License).

## License

MIT, see [LICENSE](LICENSE).
