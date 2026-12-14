# Gridlock

A traffic-routing puzzle. Homes and workplaces spawn on a random map, and you build a limited road network to keep commuters flowing. Last as many days as you can before a workplace fills up with waiting trips.

![Gridlock: a small town's road network with commuters on the way to work.](preview.jpg)

## Play

**[▶ Play in your browser](https://cubicobelus.github.io/gridlock/)**: nothing to download or install.

To play offline, download or clone this repo and open `index.html` in a browser.

## Controls

Left-drag draws, right-drag erases. With the erase tool (E), drag a box to clear everything inside it. Scroll to zoom, middle-drag or Space-drag to pan. Space pause, 1 2 3 speed, R road, E erase, Ctrl+Z undo, Esc menu.

## Development

- `npm start` runs the dev page (at `/dev.html`)
- `npm run build` builds the single-file `index.html` from `src/` and `maps/`
- `npm test` runs the tests
- `python tests/smoke.py` runs the browser smoke test

## Credits

Outfit font by Rodrigo Fuenzalida via Google Fonts (SIL Open Font License).

## License

MIT
