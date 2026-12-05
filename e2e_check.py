"""Optional browser check (not needed to run the app).

Serves the app folder on http://localhost, drives it with Playwright + Chrome, takes screenshots
at 390px and 1440px, and checks two-browser sync against a fake, in-memory Google Drive
(all Google requests are intercepted – nothing leaves the machine).

    pip install playwright && python -m playwright install chromium
    python tests/e2e_check.py            # screenshots go to tests/screens/
"""
import hashlib, http.server, json, os, re, sys, threading, time, urllib.parse
from functools import partial
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'tests', 'screens')
os.makedirs(OUT, exist_ok=True)
CHROME = os.environ.get('CHROME_PATH')  # optional

class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), partial(Quiet, directory=ROOT))
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = 'http://localhost:%d/' % srv.server_address[1]

results = []
def check(name, ok, detail=''):
    results.append((name, bool(ok)))
    print(('  PASS ' if ok else '  FAIL ') + name + (' – ' + detail if detail and not ok else ''))

# ---------- fake Google Drive ----------
class FakeDrive:
    def __init__(self): self.files = {}; self.n = 0; self.calls = 0
    def meta(self, f): return {'id': f['id'], 'name': f['name'], 'md5Checksum': hashlib.md5(f['body'].encode()).hexdigest(), 'modifiedTime': '2026-01-01T00:00:%02dZ' % (self.n % 60)}
    def handle(self, route):
        self.calls += 1
        req = route.request; u = urllib.parse.urlparse(req.url); q = urllib.parse.parse_qs(u.query)
        def ok(obj, text=False): route.fulfill(status=200, body=obj if text else json.dumps(obj), headers={'content-type': 'application/json', 'access-control-allow-origin': '*'})
        if req.method == 'OPTIONS':
            return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
        if u.path.endswith('/about'): return ok({'user': {'emailAddress': 'tester@example.com'}})
        m = re.search(r'/files/([^/?]+)$', u.path)
        if req.method == 'GET' and u.path.endswith('/drive/v3/files'):
            return ok({'files': [self.meta(f) for f in self.files.values()]})
        if req.method == 'GET' and m:
            f = self.files.get(m.group(1))
            if not f: return route.fulfill(status=404, body='{}')
            return ok(f['body'], True) if q.get('alt') == ['media'] else ok(self.meta(f))
        if req.method == 'POST' and 'upload' in u.path:
            body = req.post_data; parts = body.split('\r\n\r\n')
            content = parts[2].rsplit('\r\n--', 1)[0]
            self.n += 1; fid = 'file%d' % self.n
            self.files[fid] = {'id': fid, 'name': 'trip-budget-data.json', 'body': content}
            return ok(self.meta(self.files[fid]))
        if req.method == 'PATCH' and m:
            f = self.files[m.group(1)]; f['body'] = req.post_data; self.n += 1
            return ok(self.meta(f))
        route.fulfill(status=400, body='{}')

FAKE_CONFIG = """window.TRIP_CONFIG = { GOOGLE_CLIENT_ID: 'test-client.apps.googleusercontent.com',
  GOOGLE_DRIVE_LINK: 'https://drive.google.com/drive/folders/TESTFOLDER1234567890', DATA_FILE_NAME: 'trip-budget-data.json',
  GOOGLE_SCOPE: 'https://www.googleapis.com/auth/drive' };"""

def shot(page, name):
    page.wait_for_timeout(250)
    page.screenshot(path=os.path.join(OUT, name + '.png'), full_page=True)

def no_overflow(page):
    return page.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 1')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=CHROME) if CHROME else p.chromium.launch()
    errors = []

    # ---------- 1. core flow on a phone-sized screen ----------
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, has_touch=True)
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.goto(BASE + 'index.html')
    page.wait_for_selector('text=Plan your first trip')
    shot(page, '390-01-empty')

    page.click('text=New trip')
    page.fill('#tf-name', 'Test <b>trip</b>')
    page.fill('#tf-dest', 'Lisbon')
    page.fill('#tf-start', '2026-03-01'); page.fill('#tf-end', '2026-03-05')
    page.fill('#tf-n', '2'); page.fill('#tf-cur', 'INR'); page.fill('#tf-tcur', 'EUR'); page.fill('#tf-rate', '90')
    page.click('#trip-form button[type=submit]')
    page.wait_for_selector('text=Planned total')
    check('trip created and plan opened', '#plan' in page.url)
    check('user text is escaped', page.locator('#trip-switch b').count() == 0 and 'Test <b>trip</b>' in page.inner_text('#trip-switch'))

    # Food: 30 EUR per person per day → 30 × 5 × 2 = 300 EUR = 27,000 INR
    food = page.locator('section.plan-cat', has=page.locator('h3', has_text='Food'))
    food.locator('[data-action=line-add]').click()
    food = page.locator('section.plan-cat', has=page.locator('h3', has_text='Food'))
    food.locator('select[data-change=line-basis]').select_option('pday')
    food.locator('select[data-change=line-cur]').select_option('EUR')
    food.locator('input[data-change=line-amt]').fill('20+10')
    food.locator('input[data-change=line-amt]').press('Enter')
    page.wait_for_timeout(200)
    calc = food.locator('.calc').inner_text()
    check('per-person-per-day calculator', '5 days' in calc and '2 people' in calc and '27,000' in calc, calc)
    check('plan total updates', '27,000' in page.inner_text('#plan-total'), page.inner_text('#plan-total'))
    shot(page, '390-02-plan')

    # Add an expense with a sum, in home currency
    page.click('#fab')
    page.select_option('#exp-cur', 'INR')
    page.fill('#exp-amount', '450+120')
    check('sum hint shown', '570' in page.inner_text('#exp-amount-hint'))
    page.select_option('#exp-cat', label='Food')
    page.fill('#exp-date', '2026-03-02')
    page.fill('#exp-note', 'Lunch & <script>x</script>')
    shot(page, '390-03-add-expense')
    page.click('#exp-form button[type=submit]')
    page.wait_for_timeout(200)
    # second expense in EUR with "save + another", category/date should be remembered
    page.click('#fab')
    check('category defaults to last used', page.eval_on_selector('#exp-cat', 'e => e.options[e.selectedIndex].text') == 'Food')
    check('date defaults to last used', page.input_value('#exp-date') == '2026-03-02')
    page.select_option('#exp-cur', 'EUR')
    check('rate field appears for trip currency', page.is_visible('#exp-rate') and page.input_value('#exp-rate') == '90')
    page.fill('#exp-amount', '300')
    page.click('#exp-form button[type=submit]')
    page.wait_for_timeout(200)

    page.goto(BASE + 'index.html#dash'); page.wait_for_selector('.kpis')
    txt = page.inner_text('#view')
    # Food budget 27,000; spent 570 + 300×90 = 27,570 → over by 570
    check('dashboard actual total', '27,570' in txt, txt[:400])
    check('over budget shown in words, not only colour', 'Over budget by' in txt and 'Over' in page.inner_text('table.cats'))
    check('variance column', '−₹570' in page.inner_text('table.cats') or '−₹ 570' in page.inner_text('table.cats'))
    shot(page, '390-04-dashboard')
    page.goto(BASE + 'index.html#exp'); page.wait_for_selector('.exp-list')
    check('expenses grouped by day', 'Day 2' in page.inner_text('#view'))
    check('note escaped in list', page.locator('.exp-list script').count() == 0)
    shot(page, '390-05-expenses')

    # Sample trip for the remaining screens
    page.goto(BASE + 'index.html#settings'); page.wait_for_selector('text=Load sample trip')
    shot(page, '390-06-settings')
    page.click('text=Load sample trip'); page.wait_for_selector('.kpis')
    shot(page, '390-07-sample-dashboard')
    for r in ['plan', 'exp', 'reports', 'trips']:
        page.goto(BASE + 'index.html#' + r); page.wait_for_timeout(300)
        check('no sideways scrolling at 390px on ' + r, no_overflow(page))
        shot(page, '390-08-sample-' + r)
    page.goto(BASE + 'index.html#reports'); page.wait_for_timeout(200)
    rep = page.inner_text('#view')
    check('reports: who owes whom', 'pays' in rep or 'settled' in rep, rep[-300:])
    small = page.evaluate("""[...document.querySelectorAll('#view button, #view select, #view input, #nav a, #fab')]
      .filter(e => e.offsetParent && !e.closest('.sr')).map(e => e.getBoundingClientRect()).filter(r => r.height < 43.5 || r.width < 43.5).length""")
    check('touch targets ≥ 44px', small == 0, '%d small targets' % small)

    # Duplicate as template copies plan, not expenses
    page.goto(BASE + 'index.html#dash'); page.wait_for_selector('.kpis')
    page.click('[data-action=trip-menu]'); page.click('[data-action=trip-dup]')
    page.fill('#tf-name', 'Copied trip'); page.click('#trip-form button[type=submit]'); page.wait_for_timeout(200)
    d = page.evaluate('window.__tripApp.data')
    copy = [t for t in d['trips'] if t['name'] == 'Copied trip'][0]
    check('duplicate copies lines but not expenses', any(l['trip'] == copy['id'] for l in d['lines']) and not any(e['trip'] == copy['id'] for e in d['exp']))

    # Offline: service worker serves the app with the saved data
    page.goto(BASE + 'index.html#trips'); page.wait_for_timeout(1500)
    page.evaluate('navigator.serviceWorker.ready')
    page.reload(); page.wait_for_timeout(500)
    ctx.set_offline(True)
    page.reload(); page.wait_for_selector('.trip-grid', timeout=5000)
    check('opens offline with saved data', 'Sample trip' in page.inner_text('#view'))
    ctx.set_offline(False)
    check('no script errors (390px run)', not errors, '; '.join(errors[:5]))
    ctx.close()

    # ---------- 2. desktop screenshots ----------
    errors.clear()
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    page = ctx.new_page(); page.on('pageerror', lambda e: errors.append(str(e)))
    page.goto(BASE + 'index.html'); page.click('text=Load sample trip'); page.wait_for_selector('.kpis')
    for r in ['dash', 'plan', 'exp', 'reports', 'settings', 'trips']:
        page.goto(BASE + 'index.html#' + r); page.wait_for_timeout(300)
        check('no sideways scrolling at 1440px on ' + r, no_overflow(page))
        shot(page, '1440-' + r)
    check('no script errors (1440px run)', not errors, '; '.join(errors[:5]))
    ctx.close()

    # ---------- 3. two browsers, one offline, through a fake Drive ----------
    drive = FakeDrive()
    def make(name):
        c = browser.new_context(viewport={'width': 390, 'height': 844}, service_workers='block')
        c.route('**/config.js', lambda r: r.fulfill(status=200, body=FAKE_CONFIG, headers={'content-type': 'text/javascript'}))
        c.route('https://www.googleapis.com/**', drive.handle)
        c.add_init_script("""if (!localStorage.getItem('trip.v1.token')) {
          localStorage.setItem('trip.v1.token', JSON.stringify({ access_token: 'fake', exp: Date.now() + 3600e3 }));
          localStorage.setItem('trip.v1.meta', JSON.stringify({ connected: true, dirty: false })); }""")
        pg = c.new_page(); pg.on('pageerror', lambda e: errors.append(name + ': ' + str(e)))
        return c, pg
    errors.clear()
    ca, A = make('A'); cb, B = make('B')
    A.goto(BASE + 'index.html'); A.click('text=Load sample trip'); A.wait_for_selector('.kpis')
    A.evaluate('window.__tripApp.sync()'); A.wait_for_timeout(800)
    check('A uploads to Drive', len(drive.files) == 1 and 'Sample trip' in list(drive.files.values())[0]['body'])
    check('sync chip says Synced', A.inner_text('#sync-text') == 'Synced', A.inner_text('#sync-text'))
    B.goto(BASE + 'index.html#trips'); B.wait_for_timeout(1500)
    check('B receives the trip', 'Sample trip' in B.inner_text('#view'))

    # B goes offline and edits; A edits online at the same time.
    cb.set_offline(True); B.wait_for_timeout(300)
    check('B shows Offline', B.inner_text('#sync-text') == 'Offline', B.inner_text('#sync-text'))
    B.on('dialog', lambda d: d.accept())
    B.evaluate("location.hash = '#exp'"); B.wait_for_selector('.exp-list')
    B.click('#fab'); B.select_option('#exp-cur', 'INR'); B.fill('#exp-amount', '100+11'); B.fill('#exp-note', 'offline B')
    B.click('#exp-form button[type=submit]'); B.wait_for_timeout(200)
    B.click('.exp-row:has-text("Street food")'); B.click('#exp-delete'); B.wait_for_timeout(300)
    A.evaluate("""() => { const d = window.__tripApp.data, t = d.trips[0];
      const cat = d.cats.find(c => c.trip === t.id && c.name === 'Shopping');
      d.exp.push({ id: 'from-A', trip: t.id, d: t.start, cat: cat.id, a: 222, cur: t.cur, rate: 1, by: 'Alex', mode: 'Card', note: 'online A', pre: 0, t: Date.now() });
      cat.name = 'Gifts'; cat.t = Date.now();
      window.__tripApp.commit(); }""")
    A.wait_for_timeout(3500)
    cb.set_offline(False); B.wait_for_timeout(2500)
    A.evaluate('window.__tripApp.sync()'); A.wait_for_timeout(1200)
    da = A.evaluate('window.__tripApp.data'); db = B.evaluate('window.__tripApp.data')
    def norm(d):
        return json.dumps({k: sorted(d[k], key=lambda r: r['id']) for k in ['trips', 'cats', 'lines', 'exp', 'rec']}, sort_keys=True)
    live = lambda d: {e['id'] for e in d['exp'] if not e.get('del')}
    check('both browsers converge to identical data', norm(da) == norm(db))
    check('offline add kept', any(e.get('note') == 'offline B' and e['a'] == 111 and not e.get('del') for e in da['exp'])); check('online add kept', 'from-A' in live(db))
    check('offline delete kept', not any(e.get('note') == 'Street food' and not e.get('del') for e in da['exp']))
    check('online rename kept', any(c['name'] == 'Gifts' for c in db['cats']))
    check('Drive file equals both', norm(json.loads(list(drive.files.values())[0]['body'])) == norm(da))
    check('no script errors (sync run)', not errors, '; '.join(errors[:5]))

    # Sign-in return path restores the screen and trip
    A.goto(BASE + 'index.html#reports'); A.wait_for_timeout(300)
    A.evaluate("""localStorage.removeItem('trip.v1.token'); localStorage.setItem('trip.v1.auth', JSON.stringify({ state: 'abc', hash: '#reports', silent: false, at: Date.now() }))""")
    A.goto(BASE + '#access_token=newtoken&expires_in=3599&state=abc&token_type=Bearer'); A.wait_for_timeout(800)
    check('sign-in return restores the screen', A.url.endswith('#reports') and 'Per-person split' in A.inner_text('#view'), A.url)
    check('token stored, address cleaned', 'newtoken' in A.evaluate("localStorage.getItem('trip.v1.token')") and 'access_token' not in A.url)
    ca.close(); cb.close()
    browser.close()

srv.shutdown()
bad = [n for n, ok in results if not ok]
print('\n%d checks, %d failed' % (len(results), len(bad)))
sys.exit(1 if bad else 0)
