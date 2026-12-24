"""Design shots: every screen on a phone (light and dark) and on a computer, full page, plus jank numbers
(long tasks, layout shift, tab-switch time, blurred layers). For reviewing the design, not a test.

Usage: shots.py <phone dir> <out dir>
"""
import json, os, re, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

phone_root, out = sys.argv[1], sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
os.makedirs(out, exist_ok=True)
EMU = 8812
log = open(f"{out}/emu.log", "w")
emu = subprocess.Popen(["tsx", "--tsconfig", "tsconfig.json", "server.ts", str(EMU), os.path.abspath(phone_root), "dbs-shots"], cwd=f"{HERE}/emu", stdout=log, stderr=subprocess.STDOUT)
cloud = f"http://127.0.0.1:{EMU}"
for _ in range(60):
    try:
        urllib.request.urlopen(cloud + "/__garmin")
        break
    except Exception:
        time.sleep(1)

FAKE_NATIVE = """
window.Capacitor = { isNativePlatform: () => true, registerPlugin: () => ({
  signInWithApple: async () => ({ identityToken: 'test:shots1' }),
  garminLogin: async () => ({ ticket: 'ST-0000001-TESTTICKET' }),
}) };
"""
# Long tasks and layout shifts, from the start.
PERF = """
window.__lt = []; window.__cls = [];
try { new PerformanceObserver(l => l.getEntries().forEach(e => window.__lt.push([Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: 'longtask', buffered: true }); } catch (e) {}
try { new PerformanceObserver(l => l.getEntries().forEach(e => { if (!e.hadRecentInput) window.__cls.push([Math.round(e.startTime), +e.value.toFixed(4), (e.sources || []).map(s => s.node && (s.node.className || s.node.nodeName)).slice(0, 3)]); })).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
"""
report = {"errors": [], "tabs": {}, "pages": {}}


def close_rr(pg):
    """A run review that opens by itself (a new run arrived) sits over everything: close it first."""
    for _ in range(3):
        if pg.locator(".modal.rr").count():
            pg.locator(".rr .run-close").first.click()
            pg.wait_for_timeout(600)


def perf(pg, label):
    r = pg.evaluate("""() => { const lt = window.__lt.splice(0); const cls = window.__cls.splice(0);
      const blur = [...document.querySelectorAll('body *')].filter(e => { const c = getComputedStyle(e); return (c.backdropFilter && c.backdropFilter !== 'none') || (c.webkitBackdropFilter && c.webkitBackdropFilter !== 'none'); });
      const vis = blur.filter(e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight * 3; });
      return { longTasks: lt.length, longMs: lt.reduce((a, x) => a + x[1], 0), worst: lt.sort((a, b) => b[1] - a[1]).slice(0, 3), cls: +cls.reduce((a, x) => a + x[1], 0).toFixed(3), shifts: cls.slice(0, 4), blurred: blur.length, blurredNear: vis.length, nodes: document.querySelectorAll('*').length, docH: document.documentElement.scrollHeight, sideways: document.documentElement.scrollWidth > innerWidth + 2 }; }""")
    report["pages"][label] = r
    print(label, json.dumps(r)[:400], flush=True)


def tab_switch(pg, name):
    t = pg.evaluate("""async (name) => { const b = [...document.querySelectorAll('.p-tabs .p-tab')].find(x => x.innerText.trim() === name); if (!b) return null;
      const t0 = performance.now(); b.click(); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); return Math.round(performance.now() - t0); }""", name)
    report["tabs"][name] = t
    return t


def sign_in(ctx):
    pg = ctx.new_page()
    pg.on("pageerror", lambda e: report["errors"].append(str(e)[:300]))
    pg.on("console", lambda m: report["errors"].append("console: " + m.text[:300]) if "[plan history]" in m.text else None)
    pg.goto(cloud + "/")
    pg.wait_for_selector(".apple-btn", timeout=30000)
    pg.locator(".apple-btn").click()
    pg.wait_for_selector(".p-app", timeout=60000)
    pg.wait_for_timeout(2500)
    return pg


CONTRAST_JS = r"""
() => {
  const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const blend = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const bgOf = (el) => { const stack = []; for (let e = el; e; e = e.parentElement) { const cs = getComputedStyle(e); if (cs.backgroundImage && cs.backgroundImage !== 'none' && !/gradient/.test(cs.backgroundImage)) return null; const c = parse(cs.backgroundColor); if (c && c.a > 0) { stack.push(c); if (c.a >= 0.99) break; } } let out = { r: 255, g: 255, b: 255, a: 1 }; for (let i = stack.length - 1; i >= 0; i--) out = blend(stack[i], out); return out; };
  const bad = [];
  const els = document.querySelectorAll('.p-pane.on button, .p-pane.on a, .p-pane.on [role=tab], .p-pushed button, .p-tabs button, .p-head button, .p-pane.on .p-chip, .p-pane.on .vz-chip, .p-pane.on .p-pill');
  for (const el of els) {
    const r = el.getBoundingClientRect(); if (!r.width || !r.height) continue;
    const txt = (el.innerText || '').trim(); if (!txt) continue;
    // The text's own element: the deepest child with text, else the element.
    let t = el; for (const c of el.querySelectorAll('*')) { if (c.childElementCount === 0 && (c.textContent || '').trim()) { t = c; break; } }
    const fg = parse(getComputedStyle(t).color); const bg = bgOf(t); if (!fg || !bg) continue;
    const f = blend(fg, bg);
    const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1, L2) + 0.05) / (Math.min(L1, L2) + 0.05);
    if (ratio < 3) bad.push({ text: txt.slice(0, 40).replace(/\s+/g, ' '), cls: (el.className && el.className.baseVal === undefined ? el.className : '') .toString().slice(0, 60), ratio: Math.round(ratio * 100) / 100 });
  }
  return bad;
}
"""


OVERFLOW_JS = r"""
() => {
  const W = window.innerWidth;
  const out = [];
  const scrolls = (el) => { for (let e = el.parentElement; e; e = e.parentElement) { const cs = getComputedStyle(e); if (/(auto|scroll)/.test(cs.overflowX) && e.scrollWidth > e.clientWidth + 1 && e !== document.scrollingElement && e !== document.body) return true; if (cs.overflowX === 'hidden' && e.getBoundingClientRect().right <= W + 1) return true; } return false; };
  for (const el of document.querySelectorAll('.p-pane.on *, .p-pushed *')) {
    const r = el.getBoundingClientRect();
    if (!r.width || r.right <= W + 1) continue;
    if (scrolls(el)) continue;
    const cls = (typeof el.className === 'string' ? el.className : (el.className && el.className.baseVal) || '').slice(0, 50);
    // Only the outermost offender of each chain.
    const p = el.parentElement && el.parentElement.getBoundingClientRect();
    if (p && p.right > W + 1 && !scrolls(el.parentElement)) continue;
    out.push({ tag: el.tagName.toLowerCase(), cls, right: Math.round(r.right), text: (el.innerText || '').slice(0, 40).replace(/\s+/g, ' ') });
    if (out.length > 12) break;
  }
  return out;
}
"""


def overflow(pg, where):
    try:
        bad = pg.evaluate(OVERFLOW_JS)
        if bad:
            report.setdefault("overflow", {})[where] = bad
    except Exception as e:
        report.setdefault("overflow", {})[where] = [{"error": str(e)[:200]}]


def contrast(pg, where):
    try:
        bad = pg.evaluate(CONTRAST_JS)
        if bad:
            report.setdefault("contrast", {})[where] = bad
    except Exception as e:
        report.setdefault("contrast", {})[where] = [{"error": str(e)[:200]}]


try:
    with sync_playwright() as p:
        b = p.chromium.launch()
        ph = b.new_context(viewport={"width": 375, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, timezone_id="Europe/Zurich")
        ph.add_init_script(FAKE_NATIVE)
        ph.add_init_script(PERF)
        pp = sign_in(ph)
        pp.locator(".p-start-pills button", has_text="Garmin").click()
        try:
            pp.wait_for_selector(".modal.rr", timeout=60000)
            pp.wait_for_timeout(800)
            pp.screenshot(path=f"{out}/p-00-review.png")
            pp.locator(".rr .run-close").first.click()
        except Exception:
            pass
        pp.wait_for_timeout(2000)
        # A plan with the builder's defaults.
        pp.locator(".p-tabs").get_by_role("tab", name="Plan", exact=True).click()
        pp.wait_for_timeout(1200)
        build = pp.get_by_role("button", name=re.compile("Build your (training )?plan"))
        if not pp.locator(".p-subnav").count() and build.count():
            build.first.click()
            pp.wait_for_timeout(1500)
            pp.screenshot(path=f"{out}/p-01-builder.png", full_page=True)
            for step in range(8):
                use = pp.get_by_role("button", name=re.compile("Use this plan|Tap again to replace"))
                if use.count():
                    pp.screenshot(path=f"{out}/p-02-builder-review.png", full_page=True)
                    use.first.click()
                    pp.wait_for_timeout(1500)
                    if pp.get_by_role("button", name=re.compile("Tap again")).count():
                        pp.get_by_role("button", name=re.compile("Tap again")).first.click()
                        pp.wait_for_timeout(1500)
                    break
                nxt = pp.locator(".pb-nav .btn-primary")
                if not nxt.count():
                    break
                nxt.last.click()
                pp.wait_for_timeout(1500)
            pp.wait_for_timeout(2000)
            if pp.locator(".p-back").count():
                pp.locator(".p-back").click()
                pp.wait_for_timeout(1000)
        for _ in range(3):
            if pp.locator(".modal.rr").count():
                pp.locator(".rr .run-close").first.click()
                pp.wait_for_timeout(600)
        pp.reload()
        pp.wait_for_selector(".p-app", timeout=60000)
        pp.wait_for_timeout(4000)
        perf(pp, "phone load")

        for theme in ["light", "dark"]:
            if theme == "dark":
                pp.evaluate("() => { try { localStorage.setItem('cc-appearance', JSON.stringify({ mode: 'dark', accent: 'coral' })); } catch (e) {} }")
                pp.reload()
                pp.wait_for_selector(".p-app", timeout=60000)
                pp.wait_for_timeout(3500)
            tabs = [t.strip() for t in pp.locator(".p-tabs .p-tab").all_inner_texts()]
            for i, name in enumerate(tabs):
                close_rr(pp)
                ms = tab_switch(pp, name)
                pp.wait_for_timeout(2200)
                pp.evaluate("window.scrollTo(0,0)")
                pp.screenshot(path=f"{out}/p-{theme}-{i}-{name.lower()}.png", full_page=True)
                contrast(pp, f"{theme} {name}")
                overflow(pp, f"{theme} {name}")
                if theme == "light":
                    pp.screenshot(path=f"{out}/p-{theme}-{i}-{name.lower()}-top.png")
                    perf(pp, f"phone {name} ({ms} ms to paint)")
                subs = pp.locator(".p-pane.on .p-subnav [role=tab]")
                for k in range(1, subs.count()):
                    close_rr(pp)
                    subs.nth(k).click()
                    pp.wait_for_timeout(1800)
                    pp.evaluate("window.scrollTo(0,0)")
                    pp.screenshot(path=f"{out}/p-{theme}-{i}-{name.lower()}-{k}.png", full_page=True)
                    contrast(pp, f"{theme} {name} sub {k}")
                    overflow(pp, f"{theme} {name} sub {k}")
                if subs.count():
                    subs.nth(0).click()
                    pp.wait_for_timeout(600)
                if name == "Plan":
                    for label in ["Adjust plan", "New workout"]:
                        ov = pp.locator(".p-pane.on .p-subnav [role=tab]", has_text="Overview")
                        if ov.count():
                            ov.first.click()
                            pp.wait_for_timeout(1200)
                        tool = pp.locator(".p-pane.on .p-tool", has_text=label)
                        if tool.count():
                            tool.first.click()
                            pp.wait_for_timeout(2000)
                            pp.screenshot(path=f"{out}/p-{theme}-plan-{label.split()[0].lower()}.png", full_page=True)
                            contrast(pp, f"{theme} Plan > {label}")
                            if pp.locator(".p-back").count():
                                pp.locator(".p-back").click()
                                pp.wait_for_timeout(800)
                if name == "Plan" and pp.locator(".p-pane.on .p-subnav [role=tab]", has_text="Week").count():
                    pp.locator(".p-pane.on .p-subnav [role=tab]", has_text="Week").first.click()
                    pp.wait_for_timeout(1200)
                if name == "Today" and pp.locator(".p-pane.on .wd-day").count():
                    # A day in the week opens over Today: same tab, same scroll, and closing leaves it as it was.
                    close_rr(pp)
                    pp.evaluate("window.scrollTo(0, 120)")
                    pp.wait_for_timeout(300)
                    y0 = pp.evaluate("window.scrollY")
                    pp.locator(".p-pane.on .wd-day").nth(4).click()
                    pp.wait_for_timeout(700)
                    pp.screenshot(path=f"{out}/p-{theme}-{i}-today-day.png")
                    b0 = pp.locator(".ds .wd").bounding_box()
                    pp.locator(".ds .wd-day").nth(6).click()
                    pp.wait_for_timeout(500)
                    b1 = pp.locator(".ds .wd").bounding_box()
                    pp.locator(".ds-head button").click()
                    pp.wait_for_timeout(400)
                    print("DAYSHEET", theme, "tab", pp.locator(".p-tab.on").inner_text().strip(), "scroll", y0, pp.evaluate("window.scrollY"), "strip moved", b0 != b1, "left open", pp.locator(".ds").count())
                    pp.evaluate("window.scrollTo(0,0)")
                if theme == "light" and name == "Plan" and pp.locator(".p-pane.on .pw-chip.now").count():
                    # The week strip: next week, a day opened, then a missed day's tools in this week.
                    close_rr(pp)
                    pp.locator(".p-pane.on .pw-chip.now + .pw-chip").first.click()
                    pp.wait_for_timeout(1000)
                    pp.screenshot(path=f"{out}/p-light-{i}-plan-nextweek.png")
                    days = pp.locator(".p-pane.on .pw-day:not(.rest)")
                    if days.count():
                        days.first.click()
                        pp.wait_for_timeout(1000)
                        ch = pp.locator(".ds .dh-change-btn")
                        if ch.count():
                            ch.first.click()
                            pp.wait_for_timeout(500)
                            pb = pp.locator(".ds .pb-row .p-tool")
                            if pb.count():
                                pb.first.click()
                                pp.wait_for_timeout(800)
                        pp.screenshot(path=f"{out}/p-light-{i}-plan-nextweek-pick.png")
                        overflow(pp, "Plan > Week with a day open")
                        pp.locator(".ds-head button").click()
                        pp.wait_for_timeout(400)
                    pp.locator(".p-pane.on .pw-chip.now").first.click()
                    pp.wait_for_timeout(800)
                if theme == "light" and name == "Plan":
                    # Switching to the MS method (spec v1.6): the preview, then the plan after.
                    close_rr(pp)
                    tab = pp.locator(".p-pane.on .p-subnav [role=tab]", has_text="Overview")
                    if tab.count():
                        tab.first.click()
                        pp.wait_for_timeout(1500)
                    pm = pp.locator(".p-pane.on .pm").first
                    if pm.count():
                        pm.scroll_into_view_if_needed()
                        pm.screenshot(path=f"{out}/p-light-{i}-plan-mileage-ran.png")
                        pm.locator(".pm-mode button", has_text="With plan").click()
                        pp.wait_for_timeout(600)
                        pm.screenshot(path=f"{out}/p-light-{i}-plan-mileage-plan.png")
                        box = pm.locator(".pm-svg").bounding_box()
                        if box:
                            pp.mouse.click(box["x"] + box["width"] * 0.8, box["y"] + box["height"] * 0.5)
                            pp.wait_for_timeout(400)
                            pm.screenshot(path=f"{out}/p-light-{i}-plan-mileage-pick.png")
                        overflow(pp, "Plan > mileage")
                    sw = pp.get_by_role("button", name=re.compile("Switch to the MS method"))
                    if sw.count():
                        sw.first.click()
                        pp.wait_for_timeout(2500)
                        pp.locator(".p-pane.on .mc").first.scroll_into_view_if_needed()
                        pp.screenshot(path=f"{out}/p-light-{i}-plan-method-preview.png", full_page=True)
                        contrast(pp, "Plan > Method preview")
                        overflow(pp, "Plan > Method preview")
                        go = pp.get_by_role("button", name=re.compile("^Switch from"))
                        if go.count():
                            go.first.click()
                            pp.wait_for_timeout(6000)
                            pp.evaluate("window.scrollTo(0,0)")
                            pp.screenshot(path=f"{out}/p-light-{i}-plan-method-ms.png", full_page=True)
                            contrast(pp, "Plan after the MS switch")
                            overflow(pp, "Plan after the MS switch")
                    else:
                        report.setdefault("errors", []).append("no MS switch button on Plan")
                if theme == "light" and name == "Progress":
                    rows = pp.locator(".p-pane.on .pg-details .p-row-btn")
                    for k in range(rows.count()):
                        title = rows.nth(k).locator(".p-row-title").inner_text()
                        rows.nth(k).click()
                        pp.wait_for_timeout(2500)
                        pp.screenshot(path=f"{out}/p-light-{i}-progress-d{k}-{re.sub('[^a-z]+', '-', title.lower())[:24]}.png", full_page=True)
                        contrast(pp, f"Progress > {title}")
                        perf(pp, f"phone Progress > {title}")
                        pp.locator(".p-back").click()
                        pp.wait_for_timeout(1000)
            if theme == "light":
                # A run, and settings.
                pp.locator(".p-tabs").get_by_role("tab", name="Runs", exact=True).click()
                pp.wait_for_timeout(1500)
                if pp.locator(".p-runcard").count():
                    pp.locator(".p-runcard").first.click()
                    pp.wait_for_selector(".run-modal", timeout=20000)
                    pp.wait_for_timeout(2000)
                    pp.screenshot(path=f"{out}/p-light-run.png")
                    try:
                        bad = pp.evaluate(CONTRAST_JS.replace(".p-pane.on button, .p-pane.on a", ".run-modal button, .run-modal a"))
                        if bad:
                            report.setdefault("contrast", {})["Run view"] = bad
                    except Exception:
                        pass
                    pp.locator(".run-modal .run-body, .run-modal").first.evaluate("e => { const s = e.querySelector('.run-body') || e; s.scrollTo(0, 900); }")
                    pp.wait_for_timeout(600)
                    pp.screenshot(path=f"{out}/p-light-run-2.png")
                    pp.locator(".run-modal .run-close").first.click()
                    pp.wait_for_timeout(600)
                    # Heatmap.
                    if pp.get_by_role("button", name="Heatmap").count():
                        pp.get_by_role("button", name="Heatmap").first.click()
                        pp.wait_for_timeout(4000)
                        pp.screenshot(path=f"{out}/p-light-heatmap.png")
                        pp.locator(".p-back").click()
                        pp.wait_for_timeout(800)
                pp.locator(".p-gear").click()
                pp.wait_for_timeout(1500)
                pp.screenshot(path=f"{out}/p-light-settings.png", full_page=True)
                contrast(pp, "Settings")
                if pp.locator(".pz-row").count():
                    pp.locator(".pz-row").first.click()
                    pp.wait_for_timeout(1500)
                    pp.screenshot(path=f"{out}/p-light-paces.png", full_page=True)
                    overflow(pp, "Settings > Paces")
                    pp.locator(".pz-step button").last.click()
                    pp.wait_for_timeout(500)
                    pp.screenshot(path=f"{out}/p-light-paces-edit.png", full_page=True)
                    pp.locator(".p-back").click()
                    pp.wait_for_timeout(600)
                pp.locator(".p-back").click()
                pp.wait_for_timeout(600)

        # A computer.
        for (w, h) in [(1440, 900), (1024, 768)]:
            pc = b.new_context(viewport={"width": w, "height": h}, timezone_id="Europe/Zurich")
            pc.add_init_script(FAKE_NATIVE)
            pc.add_init_script(PERF)
            wp = pc.new_page()
            wp.on("pageerror", lambda e: report["errors"].append("web: " + str(e)[:300]))
            wp.goto(cloud + "/")
            wp.wait_for_selector(".apple-btn", timeout=30000)
            wp.locator(".apple-btn").click()
            wp.wait_for_selector(".p-app", timeout=60000)
            wp.goto(cloud + "/web")
            wp.wait_for_selector(".p-app", timeout=60000)
            wp.wait_for_timeout(4000)
            tabs = [t.strip() for t in wp.locator(".p-tabs .p-tab").all_inner_texts()]
            for i, name in enumerate(tabs):
                wp.locator(".p-tabs .p-tab").nth(i).click()
                wp.wait_for_timeout(2200)
                wp.evaluate("window.scrollTo(0,0)")
                wp.screenshot(path=f"{out}/w{w}-{i}-{name.lower() or i}.png", full_page=True)
                if w == 1440:
                    perf(wp, f"web {name}")
                subs = wp.locator(".p-pane.on .p-subnav [role=tab]")
                for k in range(1, subs.count()):
                    subs.nth(k).click()
                    wp.wait_for_timeout(1800)
                    wp.screenshot(path=f"{out}/w{w}-{i}-{name.lower() or i}-{k}.png", full_page=True)
            pc.close()
        # A day already run, but not as planned: fix it from the day sheet (clock on the Friday after).
        import datetime as _dt
        t = _dt.date.today()
        mon = t + _dt.timedelta(days=21 - t.weekday())
        fx = b.new_context(viewport={"width": 375, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, timezone_id="Europe/Zurich")
        fx.add_init_script(FAKE_NATIVE)
        fp = fx.new_page()
        fp.on("pageerror", lambda e: report["errors"].append("fix: " + str(e)[:300]))
        fp.clock.install(time=_dt.datetime.combine(mon + _dt.timedelta(days=4), _dt.time(12, 0)))
        fp.goto(cloud + "/")
        fp.wait_for_selector(".apple-btn", timeout=30000)
        fp.locator(".apple-btn").click()
        fp.wait_for_selector(".p-app", timeout=60000)
        fp.wait_for_timeout(8000)
        close_rr(fp)
        fp.locator(".p-tabs .p-tab", has_text="Plan").click()
        fp.wait_for_timeout(1500)
        close_rr(fp)
        rows = lambda: [x.replace("\n", " ") for x in fp.locator(".p-pane.on .pw-day").all_inner_texts()]
        print("FIXDAY before", rows())
        fp.screenshot(path=f"{out}/fix-week.png")
        fp.locator(".p-pane.on .pw-day", has=fp.locator(".pw-off")).first.click()
        fp.wait_for_timeout(1200)
        fp.screenshot(path=f"{out}/fix-open.png")
        box = fp.locator(".ds .dh-change-btn").bounding_box()
        print("FIXDAY button on screen without scrolling", box)
        # From the run's own page: the button closes it and opens the day, ready to fix.
        fp.locator(".ds .dh-run").first.click()
        fp.wait_for_selector(".run-fix", timeout=15000)
        fp.wait_for_timeout(800)
        fp.screenshot(path=f"{out}/fix-run.png")
        fp.locator(".run-fix").click()
        fp.wait_for_timeout(500)
        fp.locator(".fd [aria-label='Move the planned session to'] .fd-chip", has_text="Sat").first.click()
        fp.wait_for_timeout(300)
        fp.locator(".fd").scroll_into_view_if_needed()
        fp.locator(".fd .pb-actions").scroll_into_view_if_needed()
        fp.wait_for_timeout(400)
        fp.screenshot(path=f"{out}/fix-day.png")
        fp.locator(".fd .p-pill").first.click()
        fp.wait_for_timeout(1500)
        fp.screenshot(path=f"{out}/fix-day-after.png")
        fp.locator(".ds-head button").click()
        fp.wait_for_timeout(500)
        print("FIXDAY after", rows())
        # From the missed day: it was run on a day already past, whose own session then moves on.
        fp.locator(".p-pane.on .pw-day").nth(0).click()
        fp.wait_for_timeout(800)
        fp.locator(".ds .dh-change-btn").click()
        fp.wait_for_timeout(400)
        fp.locator(".fd [aria-label='Move the missed session to'] .fd-chip", has_text="Thu").first.click()
        fp.wait_for_timeout(300)
        fp.locator(".fd [aria-label='Move the planned session to'] .fd-chip", has_text="Mon").first.click()
        fp.wait_for_timeout(300)
        fp.locator(".fd .pb-actions").scroll_into_view_if_needed()
        fp.wait_for_timeout(400)
        fp.screenshot(path=f"{out}/fix-missed.png")
        fp.locator(".fd .p-pill").first.click()
        fp.wait_for_timeout(1500)
        fp.locator(".ds-head button").click()
        fp.wait_for_timeout(500)
        print("FIXDAY missed", rows())
        b.close()
finally:
    json.dump(report, open(f"{out}/report.json", "w"), indent=1)
    emu.terminate()
