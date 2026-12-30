"""Temporary: drives the Android app against a local compose stack. Removed before merge."""
import json, os, re, subprocess, sys, time, urllib.request, xml.etree.ElementTree as ET

BASE = 'http://127.0.0.1:3000'
EMAIL = 'board-owner@example.com'
OUT = os.environ['E2E_OUT']
STATE = os.path.join(OUT, 'state.json')
http = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def sh(*args, **kw):
    return subprocess.check_output(args, text=True, **kw)


def compose(*args):
    return sh('docker', 'compose', *args, cwd='deploy/compose')


def api(path, body=None, token=None, method=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    request = urllib.request.Request(BASE + path, headers=headers, method=method,
                                     data=json.dumps(body).encode() if body is not None else None)
    with http.open(request, timeout=60) as response:
        return json.load(response)


def wait(what, check, seconds=180, every=3):
    end = time.time() + seconds
    while time.time() < end:
        value = check()
        if value:
            return value
        time.sleep(every)
    raise AssertionError(f'Timed out waiting for {what}')


def dev_code():
    codes = [re.search(r'"sign_in_code"\s*:\s*"(\d{6})"', line)
             for line in compose('logs', '--no-color', 'backend').splitlines()
             if EMAIL in line and 'auth.email_otp.dev_code' in line]
    return [c.group(1) for c in codes if c]


PAGE = '''<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<body style="font-family:sans-serif;padding:24px"><h2>Sample metric (fake data)</h2><div id="root">Loading</div>
<script>
const show = (items) => {
  const run = items.find((i) => i.data.ranAt)
  document.getElementById('root').innerHTML = run
    ? `<p style="font-size:56px;margin:8px 0">${run.data.output}</p><p>Updated ${new Date(run.data.ranAt).toISOString()}</p>`
    : 'No data yet'
}
window.nuphos.board.items.list().then(show)
window.nuphos.board.onChange(show)
</script>'''


def seed():
    out = compose('exec', '-T', 'backend', 'nuphos-admin', 'bootstrap', '--email', EMAIL, '--team', 'Sample team')
    team = re.search(r'ATLAS_ADMIN_TEAM_ID=([0-9a-f]{24})', out).group(1)
    code = re.search(r'\): (\d{6})$', out, re.M).group(1)
    token = api('/auth/email/verify-code', {'email': EMAIL, 'code': code})['token']
    join = compose('exec', '-T', 'backend', 'nuphos-admin', 'join-token', '--team', team)
    os.environ['NUPHOS_JOIN_TOKEN'] = re.search(r'nbj_[A-Za-z0-9_-]{20,}', join).group(0)
    # The Compose runtime image's computer agent (0.37.2) does not offer the job that runs Board
    # runners, though it ships the program and its engine supports it. Name the job for this test.
    agent = os.path.abspath(os.path.join(os.environ['E2E_OUT'], '..', 'agent'))
    os.makedirs(agent, exist_ok=True)
    sh('sh', '-c', f'curl -fsSL https://github.com/nuphos/nuphos/releases/download/cli-v0.37.2/nuphos-agent-linux-x64.tar.gz | tar -xz -C {agent}')
    os.rename(f'{agent}/openab', f'{agent}/openab.real')
    with open(f'{agent}/openab', 'w') as f:
        f.write('#!/bin/sh\n'
                'export OPENAB_RUNTIME_JOBS="panel=$(command -v node) --max-old-space-size=512 /opt/nuphos-agent/panel-job.mjs"\n'
                'export OPENAB_RUNTIME_JOB_MAX_TIMEOUT_MS=300000\n'
                'exec /opt/nuphos-agent/openab.real "$@"\n')
    os.chmod(f'{agent}/openab', 0o755)
    sh('chmod', '-R', 'a+rX', agent)
    with open('deploy/compose/docker-compose.override.yml', 'w') as f:
        f.write(f'services:\n  runtime:\n    volumes:\n      - {agent}:/opt/nuphos-agent:ro\n')
    compose('up', '-d', 'runtime')
    wait('the runtime to join', lambda: any(r.get('local', {}).get('online') for r in
         api(f'/teams/{team}/agent-runtimes', token=token)['runtimes']), 420)
    board = api(f'/teams/{team}/boards', {'title': 'Sample board', 'html': PAGE}, token)
    board_id = (board.get('board') or board)['id']
    runners = f'/teams/{team}/boards/{board_id}/runners'
    created = api(runners, {'code': 'emit(Math.floor(Date.now() / 1000) % 100000)'}, token)
    runner_id = (created.get('runner') or created)['id']
    state = {'team': team, 'token': token, 'board': board_id, 'runner': runner_id}

    def first_run():
        try:
            api(f'{runners}/{runner_id}/run', token=token, method='POST')
        except urllib.error.HTTPError as error:
            print('run:', error.code, error.read().decode(), flush=True)
        time.sleep(10)
        return 'output' in item(state)

    wait('the first run', first_run, 300)
    print('seeded', item(state), flush=True)
    with open(STATE, 'w') as f:
        json.dump(state, f)


def item(state):
    listed = api(f"/teams/{state['team']}/boards/{state['board']}/items", token=state['token'])
    return next((i['data'] for i in listed['items'] if i['id'] == state['runner']), {})


def nodes():
    try:
        sh('adb', 'shell', 'uiautomator', 'dump', '/sdcard/ui.xml', stderr=subprocess.STDOUT)
        return list(ET.fromstring(sh('adb', 'exec-out', 'cat', '/sdcard/ui.xml')).iter('node'))
    except (subprocess.CalledProcessError, ET.ParseError):
        return []


def find(found, label):
    return next((n for n in found if label in (n.get('text'), n.get('content-desc'))), None)


def tap(node):
    x1, y1, x2, y2 = map(int, re.findall(r'\d+', node.get('bounds')))
    sh('adb', 'shell', 'input', 'tap', str((x1 + x2) // 2), str((y1 + y2) // 2))
    time.sleep(2)


def shot(name):
    with open(os.path.join(OUT, f'{name}.png'), 'wb') as f:
        f.write(subprocess.check_output(['adb', 'exec-out', 'screencap', '-p']))


def texts():
    return [n.get('text') or n.get('content-desc') for n in nodes() if n.get('text') or n.get('content-desc')]


def reach(label, others=(), seconds=180, relaunch=None):
    """Waits for `label`, tapping whatever known interstitial shows up first."""
    def step():
        found = nodes()
        target = find(found, label)
        if target is not None:
            return [target]  # a childless Element is falsy
        for other in others:
            node = find(found, other)
            if node is not None:
                tap(node)
                break
        else:
            if relaunch:
                relaunch()
        return None
    try:
        return wait(label, step, seconds)[0]
    except AssertionError:
        shot('failed')
        print('on screen:', texts(), flush=True)
        raise


def drive():
    with open(STATE) as f:
        state = json.load(f)
    def launch():
        # Not through the launcher: the debug build also has a LeakCanary launcher entry.
        sh('adb', 'shell', 'am', 'start', '-n', 'ai.nuphos.android/.MainActivity')
    # A slow emulator's "Pixel Launcher isn't responding" dialog would cover the app.
    sh('adb', 'shell', 'settings', 'put', 'global', 'hide_error_dialogs', '1')
    launch()
    dialogs = ('Allow', "Don't allow", 'Don’t allow', 'Wait')
    tap(reach('Email address', dialogs, 300, launch))
    sh('adb', 'shell', 'input', 'text', EMAIL)
    before_codes = len(dev_code())
    tap(reach('Continue', dialogs))
    code = wait('the sign-in code', lambda: dev_code()[before_codes:], 90)[-1]
    time.sleep(3)
    sh('adb', 'shell', 'input', 'text', code)
    agree = 'Agree and continue'
    with open('apps/android/app/src/main/res/values/strings_profile.xml') as f:
        match = re.search(r'name="profile_consent_agree">([^<]+)<', f.read())
    agree = match.group(1) if match else agree
    tap(reach('Boards', dialogs + (agree, 'Sign in', 'Skip', 'Not now')))
    tap(reach('Sample board', dialogs))
    reload_button = reach('Reload', dialogs)
    time.sleep(8)
    first = item(state)
    shot('1-board-open')
    print('on open', first, texts(), flush=True)
    record = subprocess.Popen(['adb', 'shell', 'screenrecord', '--time-limit', '45', '/sdcard/refresh.mp4'])
    time.sleep(2)
    tap(reload_button)
    shot('2-just-tapped-reload')
    time.sleep(30)
    shot('3-after-reload')
    second = item(state)
    print('after reload', second, texts(), flush=True)
    record.wait()
    sh('adb', 'pull', '/sdcard/refresh.mp4', os.path.join(OUT, 'refresh.mp4'))
    assert second['ranAt'] != first['ranAt'], f'Reload did not run the runner: {first} -> {second}'
    assert str(second['output']) in ' '.join(texts()), 'The page does not show the new number'
    print('PASS: Reload ran the runner and the page shows the new number', flush=True)


if __name__ == '__main__':
    {'seed': seed, 'drive': drive}[sys.argv[1]]()
