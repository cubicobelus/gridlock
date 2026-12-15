"""Smoke test: every page loads at desktop and phone size with no page errors and no failed requests,
and a first road drawn while the opening camera zoom is still moving comes out where it was aimed.

Run from the repo root:  python tests/smoke.py
Needs: pip install playwright (drives the installed Microsoft Edge; no browser download).
Passing prints "smoke: all N checks passed" and exits 0.
"""
import functools, http.server, os, sys, threading
from playwright.sync_api import sync_playwright

PAGES = ["index.html", "dev.html"]
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SIZES = {"desktop": dict(viewport={"width": 1280, "height": 720}),
         "phone": dict(viewport={"width": 390, "height": 844}, is_mobile=True, has_touch=True)}


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=ROOT))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f"http://127.0.0.1:{srv.server_address[1]}/"
    failures, checks = [], 0
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="msedge")
        for page_name in PAGES:
            for size, opts in SIZES.items():
                checks += 1
                ctx = browser.new_context(**opts)
                page = ctx.new_page()
                problems = []
                page.on("pageerror", lambda e: problems.append(f"page error: {e}"))
                page.on("requestfailed", lambda r: problems.append(f"failed request: {r.url}"))
                page.on("response", lambda r: problems.append(f"HTTP {r.status}: {r.url}") if r.status >= 400 else None)
                page.goto(base + page_name, wait_until="load")
                page.wait_for_timeout(2500)
                if not page.title():
                    problems.append("page has no title")
                for msg in problems:
                    failures.append(f"{page_name} ({size}): {msg}")
                ctx.close()
        checks += 1
        for msg in draw_during_opening_zoom(browser, base):
            failures.append(f"dev.html (desktop): {msg}")
        browser.close()
    srv.shutdown()
    if failures:
        print("\n".join(failures))
        print(f"smoke: {len(failures)} problem(s) in {checks} checks")
        sys.exit(1)
    print(f"smoke: all {checks} checks passed")


def draw_during_opening_zoom(browser, base):
    """Every run opens with a camera zoom. A road drawn during it used to follow the
    moving map instead of the hand and came out bent or short. Draw from the house
    straight out 5 tiles past its door, at a few moments of the zoom, on two maps."""
    problems = []
    ctx = browser.new_context(viewport={"width": 1280, "height": 720})
    page = ctx.new_page()
    page.on("pageerror", lambda e: problems.append(f"page error: {e}"))
    page.goto(base + "dev.html", wait_until="load")
    page.evaluate("() => { localStorage.clear(); localStorage.setItem('commute.progress', JSON.stringify({v:1, tutorialDone:true, best:{}, unlocked:['plain','oldtown','river']})); }")
    page.reload(wait_until="load")
    page.wait_for_function("() => window.__commute && window.__commute.startMap")
    for mp in ["plain", "river"]:
        for delay in [0, 400]:
            page.evaluate(f"() => window.__commute.startMap('{mp}')")
            page.wait_for_timeout(50 + delay)
            pos = page.evaluate("""() => { const c = window.__commute, h = c.run.game.houses[0], r = document.querySelector('canvas').getBoundingClientRect();
              const door = [h.x + h.door[0], h.y + h.door[1]], tgt = [door[0] + 5 * h.door[0], door[1] + 5 * h.door[1]];
              const s = (t) => { const [x, y] = c.cam.toScreen((t[0] + .5) * 32, (t[1] + .5) * 32); return [r.left + x, r.top + y]; };
              return { a: s([h.x, h.y]), b: s(tgt), door, tgt, moving: !!c.cam.anim }; }""")
            (ax, ay), (bx, by) = pos["a"], pos["b"]
            page.mouse.move(ax, ay); page.mouse.down()
            for i in range(1, 16):
                page.mouse.move(ax + (bx - ax) * i / 15, ay + (by - ay) * i / 15); page.wait_for_timeout(30)
            page.mouse.up(); page.wait_for_timeout(50)
            links = page.evaluate("() => window.__commute.run.game.links.map(l => [l.a, l.b])")
            d, t = pos["door"], pos["tgt"]
            tiles = {tuple(x) for l in links for x in l}
            straight = all((x[0] - d[0]) * (t[1] - d[1]) == (x[1] - d[1]) * (t[0] - d[0]) for x in tiles)
            if not pos["moving"]:
                problems.append(f"{mp} {delay} ms: the opening zoom had already stopped (check needs updating)")
            elif not (len(links) == 5 and tuple(t) in tiles and straight):
                problems.append(f"{mp} {delay} ms: first road drawn during the opening zoom came out wrong: {links}")
    ctx.close()
    return problems


if __name__ == "__main__":
    main()
