"""Page tests against the simulated watch. Usage: check.py <part> [shots_dir]
Parts: protocol v2 v1 odd wizard shots. They are independent, so run them side by side."""
import functools, http.server, pathlib, sys, threading
from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Quiet, directory=str(ROOT)))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f"http://127.0.0.1:{srv.server_port}/index.html"
part, fails, count = sys.argv[1], [], 0

def eq(name, got, want):
    global count; count += 1
    if got != want: fails.append(f"{name}: got {got!r}, want {want!r}")

def cmds(pg, c): return pg.evaluate("c => demoWatch.commands.filter(x => x.cmd === c).map(x => x.args)", c)
def connect(pg, mode):
    pg.goto(f"{URL}?demo={mode}"); pg.click("#connect")
def state(pg, s): pg.wait_for_function("s => document.body.dataset.state === s", arg=s, timeout=9000)

def report(pg):
    pg.click("#details summary"); pg.wait_for_function("document.getElementById('report').textContent.length > 50")
    return pg.inner_text("#report")

def protocol(pg):
    pg.goto(URL + "?demo")
    ev = pg.evaluate
    # Published example frame: fe ea 20 0a 31 68 a3 10 03 08
    eq("v2 frame", ev("Moy.hex(Moy.buildPacket(2, 0x31, [0x68,0xa3,0x10,0x03,8]))"), "fe ea 20 0a 31 68 a3 10 03 08")
    eq("v1 frame", ev("Moy.hex(Moy.buildPacket(1, 0x61))"), "fe ea 10 05 61")
    eq("v2 long length", ev("Array.from(Moy.buildPacket(2, 0x41, new Array(300).fill(1)).slice(0,5))"), [0xfe, 0xea, 0x21, 0x31, 0x41])
    eq("time is wall clock as GMT+8", ev("(()=>{const b=Moy.encodeTime(new Date(2026,11,26,9,30,15));return ((b[0]*2**24)+(b[1]<<16)+(b[2]<<8)+b[3])+8*3600 === Date.UTC(2026,11,26,9,30,15)/1000})()"), True)
    eq("steps", ev("Moy.decodeSteps([0x60,0x18,0, 0x10,0x11,0, 0xfa,0,0])"), {"steps": 6240, "meters": 4368, "kcal": 250})
    eq("steps short", ev("Moy.decodeSteps([1,2])"), None)
    eq("goal out/in order", ev("[Moy.encodeGoal(8000), Moy.decodeGoal([0x40,0x1f,0,0])]"), [[0, 0, 0x1f, 0x40], 8000])
    eq("alarm weekdays", ev("Moy.encodeAlarm({id:1,on:true,hour:7,minute:5,days:62})"), [1, 1, 2, 7, 5, 0, 0, 62])
    eq("alarm once tomorrow", ev("Moy.encodeAlarm({id:0,on:true,hour:7,minute:0,days:0}, new Date(2026,11,31,9,0))"), [0, 1, 0, 7, 0, (12 << 4) + 1, 1, 0])
    eq("alarms new style", ev("Moy.decodeAlarms([0x15,4,1, 2,1,1,6,45,0,0,127])"), [{"id": 2, "on": True, "hour": 6, "minute": 45, "days": 127}])
    eq("sleep over midnight", ev("(({deep,light,awake,total})=>[deep,light,awake,total])(Moy.decodeSleep([1,23,0,2,23,30,0,1,0,1,1,10,0,6,0]))"), [90, 320, 10, 410])
    eq("sleep empty", ev("Moy.decodeSleep([])"), None)
    eq("message", ev("(()=>{const b=Moy.encodeMessage('A:b','hé');return [b[0], new TextDecoder().decode(new Uint8Array(b.slice(1)))]})()"), [11, "A;b:hé"])
    eq("message fits v1", ev("Moy.encodeMessage('💗'.repeat(40),'💗'.repeat(200)).length <= 250"), True)
    eq("split reassembly", ev("(()=>{const r=new Moy.Reassembler(),p=Moy.buildPacket(2,9,[...Array(50).keys()]);let out;for(const c of Moy.chunks(p))out=r.push(c,1);return out.payload.length})()"), 50)
    eq("recovers after lost fragment", ev("(()=>{const r=new Moy.Reassembler();r.push(Moy.buildPacket(2,9,new Array(50)).slice(0,20),0);return r.push(Moy.buildPacket(2,7,[1]),5000).cmd})()"), 7)
    eq("junk ignored", ev("new Moy.Reassembler().push(new Uint8Array([1,2,3,4,5,6]))"), None)

def full(pg, mode):
    connect(pg, mode); state(pg, "on")
    pg.wait_for_function("document.getElementById('sleeptotal').textContent.includes(' h ')")
    eq("steps", pg.inner_text("#steps"), "6,240"); eq("goal", pg.inner_text("#goalline"), "of 8,000")
    eq("distance", pg.inner_text("#dist"), "2.7"); eq("battery", "82%" in pg.inner_text("#status"), True)
    eq("sleep", pg.inner_text("#sleeptotal"), "9 h 35 min")
    eq("week days filled", pg.evaluate("[...document.querySelectorAll('#week b')].filter(b=>b.textContent).length"), 3)
    eq("time synced", len(cmds(pg, 0x31)), 1)
    eq("nothing overwritten on connect", [cmds(pg, c) for c in (0x11, 0x12, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x1b)], [[]] * 8)
    eq("picker hides nothing", pg.evaluate("[demoWatch.request.acceptAllDevices, 'filters' in demoWatch.request]"), [True, False])
    pg.evaluate("demoWatch.walk(2000)"); eq("live steps", pg.inner_text("#goalline"), "Goal reached")
    pg.click("#heartbtn"); pg.wait_for_function("document.getElementById('heart').textContent==='84'")
    eq("other sensor waits", cmds(pg, 0x6b), []); pg.wait_for_timeout(50); eq("heart stopped", cmds(pg, 0x6d), [[0], [255]])
    pg.click("#spo2btn"); pg.wait_for_function("document.getElementById('spo2').textContent==='98'")
    pg.click("#find"); pg.fill("#msg", "Dinner is ready " + "x" * 90); pg.click("#sendmsg"); pg.wait_for_function("document.getElementById('msg').value===''")
    eq("find", len(cmds(pg, 0x61)), 1); eq("message", bytes(cmds(pg, 0x41)[0][1:]).decode()[:27], "Watch Buddy:Dinner is ready")
    said = lambda t: pg.wait_for_function("t => document.getElementById('say').textContent === t", arg=t)
    pressed = lambda: pg.evaluate("[...document.querySelectorAll('#faces [aria-pressed=true]')].map(b => b.textContent)")
    eq("face read", pressed(), ["2"]); pg.click("#faces button >> nth=4"); said("Face 5 is on the watch."); eq("face set", (pg.evaluate("demoWatch.face"), pressed()), (5, ["5"]))
    pg.click("#faces button >> nth=8"); said("This watch has no face 9."); eq("missing face off", (pg.is_disabled("#faces button >> nth=8"), pressed()), (True, ["5"]))
    pg.evaluate("demoWatch.turnFace(13)"); pg.wait_for_function("document.getElementById('facenow').textContent.startsWith('Showing face 13')"); eq("face changed on watch", (len(pg.query_selector_all("#faces button")), pressed()), (12, ["13"]))
    eq("alarms read", pg.evaluate("[...document.querySelectorAll('.alarm input[type=time]')].map(i=>i.value)"), ["07:00", "09:30", "12:00"])
    pg.locator(".alarm .switch").nth(1).click(); pg.wait_for_function("demoWatch.alarms[1][1]===1")
    eq("only that alarm sent", cmds(pg, 0x11), [[1, 1, 1, 9, 30, 0, 0, 127]])
    pg.click("#settings summary"); pg.wait_for_function("document.getElementById('s-goal').value==='8000'"); pg.fill("#s-name", "Test"); pg.fill("#s-goal", "9000"); pg.select_option("#s-clock", "1"); eq("watch is in French", pg.input_value("#s-lang"), "5"); pg.select_option("#s-lang", "0"); pg.click("#saveset")
    pg.wait_for_function("document.getElementById('say').textContent==='Saved to the watch.'")
    eq("settings on watch", pg.evaluate("[demoWatch.goal, demoWatch.clock, demoWatch.lang]"), [9000, 1, 0]); eq("no body data unless filled", cmds(pg, 0x12), [])
    eq("hello", pg.inner_text("#hello"), "Hi, Test"); eq("write size", pg.evaluate("demoWatch.maxWrite") <= 20, True)
    rep = report(pg); eq("report", ("framing: " + mode in rep, "44 69 6e 6e 65 72" in rep), (True, False))
    pg.evaluate("demoWatch.drop()"); state(pg, "off"); state(pg, "on"); n = len(cmds(pg, 0x31)); eq("reconnected by itself", n, 2)
    pg.evaluate("demoWatch.walk(1)"); eq("no doubled listeners", pg.inner_text("#steps"), "8,241")
    pg.click("#connect"); state(pg, "off"); pg.wait_for_timeout(1900); eq("stays off when asked", pg.evaluate("document.body.dataset.state"), "off")
    pg.reload(); eq("remembered", (pg.inner_text("#hello"), pg.inner_text("#steps")), ("Hi, Test", "8,241"))

def wizard(pg):
    said = lambda t: pg.wait_for_function("t => document.getElementById('c-title').textContent.startsWith(t)", arg=t, timeout=45000)
    writes = lambda: pg.evaluate("demoWatch.commands.filter(c => [0x11,0x12,0x16,0x17,0x18,0x19,0x1a,0x1b,0x41,0x61].includes(c.cmd) || (c.cmd === 0xb9 && c.args[0] !== 0x11)).map(c => c.cmd)")
    connect(pg, "v2"); state(pg, "on"); pg.wait_for_function("document.querySelectorAll('.alarm').length === 3")
    before = pg.evaluate("JSON.stringify([demoWatch.clock, demoWatch.face, demoWatch.raise, demoWatch.alarms])")
    pg.click("#c-start"); said("Step count"); eq("first part only reads", writes(), [])
    eq("asks about steps", "6,240" in pg.inner_text("#c-text"), True); pg.click("#c-yes")
    said("Find"); pg.click("#c-do"); pg.click("#c-yes"); said("Message"); pg.click("#c-do"); pg.click("#c-no")
    said("Heart"); pg.click("#c-do"); said("Blood"); pg.click("#c-do")
    said("Clock"); pg.click("#c-do"); pg.wait_for_selector("#c-yes", state="visible"); eq("clock changed for test", pg.evaluate("demoWatch.clock"), 1); eq("asks 24", "24 hour" in pg.inner_text("#c-text"), True)
    # watch drops out in the middle of a test: the setting must come back by itself, and the place must be kept
    pg.evaluate("demoWatch.drop()"); state(pg, "off"); state(pg, "on"); pg.wait_for_function("demoWatch.clock === 0"); eq("place kept", pg.inner_text("#c-title"), "Clock format (6 of 12)")
    pg.click("#c-yes") if pg.is_visible("#c-yes") else (pg.click("#c-do"), pg.click("#c-yes"))
    said("Watch face"); pg.click("#c-do"); pg.wait_for_selector("#c-yes", state="visible"); eq("face changed for test", pg.evaluate("demoWatch.face"), 1); pg.click("#c-yes")
    said("Raise to wake off"); pg.click("#c-do"); pg.click("#c-yes"); said("Raise to wake on"); pg.click("#c-skip")
    said("Alarm rings"); pg.click("#c-do"); pg.wait_for_selector("#c-yes", state="visible"); eq("alarm borrowed", pg.evaluate("[demoWatch.alarms[2][1], demoWatch.alarms[2][7]]"), [1, 0]); pg.click("#c-yes")
    said("Alarm list"); pg.wait_for_selector("#c-yes", state="visible"); eq("alarm list text", pg.inner_text("#c-text").count(" on") + pg.inner_text("#c-text").count(" off"), 3); pg.click("#c-yes"); said("Sleep"); pg.click("#c-yes"); said("All done")
    eq("everything put back", pg.evaluate("JSON.stringify([demoWatch.clock, demoWatch.face, demoWatch.raise, demoWatch.alarms])"), before)
    sm = pg.inner_text("#c-sum"); eq("summary", [x in sm for x in ("Message: no", "Heart rate: yes, read 84", "Raise to wake on: skipped", "No answer (12): Other notifications, Automatic heart rate, Heart rate history, Heart rate by minute, Sleep yesterday, Sleep 2 days ago, Steps by time of day, Workout list, Faces supported, Face layout, Watch screens, Edition")], [True] * 4)
    eq("nothing left to undo", pg.evaluate("JSON.parse(localStorage.getItem('watch-buddy-demo')).undo"), None)
    pg.reload(); eq("results kept", "Message: no" in pg.inner_text("#c-sum"), True)

def odd(pg):
    connect(pg, "none"); pg.wait_for_selector("#nofind", state="visible"); eq("help after no pick", pg.inner_text("#say"), "No watch picked. Search again looks a different way."); eq("reason shown", "User cancelled" in pg.inner_text("#tried"), True); pg.click("#again"); pg.wait_for_function("document.getElementById('tried').textContent.startsWith('Search 2')"); eq("can retry", pg.is_enabled("#again"), True)
    pg.evaluate("document.documentElement.scrollWidth - innerWidth") and fails.append("help card overflows")
    connect(pg, "picky"); state(pg, "on"); eq("moved on to a search that works", pg.evaluate("demoWatch.requests.length"), 3); eq("help hidden", pg.is_visible("#nofind"), False)
    connect(pg, "refuse"); pg.wait_for_selector("#nofind", state="visible"); eq("all refused", (pg.inner_text("#say"), pg.inner_text("#tried").count("Search "), "undefined" in pg.inner_text("#tried")), ("This browser refused every search.", 5, False))
    connect(pg, "mislabeled"); state(pg, "on"); eq("fell back to v2", "framing: v2" in report(pg), True)
    connect(pg, "silent"); state(pg, "mute"); eq("mute notice", pg.is_visible("#mute"), True); eq("tried both", sorted({r[2] for r in pg.evaluate("demoWatch.rx")}), [16, 32])
    connect(pg, "other"); state(pg, "foreign"); eq("foreign notice", pg.is_visible("#foreign"), True); eq("disabled", pg.is_disabled("#find"), True)
    pg.goto(URL); pg.evaluate("Object.defineProperty(navigator,'bluetooth',{value:undefined,configurable:true})"); pg.click("#connect"); eq("bluefy notice", pg.is_visible("#nobt"), True)

def shots(browser):
    out = pathlib.Path(sys.argv[2]); out.mkdir(parents=True, exist_ok=True)
    pg = browser.new_page(viewport={"width": 820, "height": 1180}, device_scale_factor=1); connect(pg, "v2"); state(pg, "on")
    pg.click("#c-start"); pg.wait_for_function("document.getElementById('c-title').textContent.startsWith('Step count')", timeout=30000); pg.click("#c-yes"); pg.click("#c-do"); pg.wait_for_selector("#c-yes", state="visible"); pg.locator("#check").screenshot(path=str(out / "check-step.png"))
    pg.click("#c-yes")
    for _ in range(10): pg.click("#c-skip"); pg.wait_for_timeout(400)
    pg.wait_for_function("document.getElementById('c-title').textContent === 'All done'"); pg.locator("#check").screenshot(path=str(out / "check-done.png")); pg.close()
    pg = browser.new_page(viewport={"width": 820, "height": 1180}); connect(pg, "none"); pg.wait_for_selector("#nofind", state="visible"); pg.screenshot(path=str(out / "help.png")); pg.close()
    for name, w, h, dark in (("portrait", 820, 1180, False), ("landscape", 1180, 820, True), ("phone", 390, 844, False)):
        pg = browser.new_page(viewport={"width": w, "height": h}, color_scheme="dark" if dark else "light")
        connect(pg, "v2"); state(pg, "on"); pg.wait_for_function("document.getElementById('sleeptotal').textContent.includes(' h ')")
        pg.click("#settings summary"); pg.wait_for_timeout(700)
        eq(name + " no sideways scroll", pg.evaluate("document.documentElement.scrollWidth - innerWidth"), 0)
        pg.screenshot(path=str(out / f"{name}.png"), full_page=True); pg.close()

with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", headless=True)
    if part == "shots": shots(b)
    else:
        pg = b.new_page(viewport={"width": 820, "height": 1180}); pg.set_default_timeout(9000)
        pg.on("pageerror", lambda e: fails.append(f"page error: {e}"))
        try: {"protocol": protocol, "v1": lambda x: full(x, "v1"), "v2": lambda x: full(x, "v2"), "odd": odd, "wizard": wizard}[part](pg)
        except Exception as e: fails.append(f"stopped: {type(e).__name__} {str(e)[:400]}")
    b.close()
print(f"{part}: {count} checks, {len(fails)} failed"); [print("  " + f) for f in fails]
sys.exit(bool(fails))
