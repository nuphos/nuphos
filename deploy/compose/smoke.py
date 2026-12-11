#!/usr/bin/env python3
"""Exercise an already running local stack; creates a disposable test user/team.

Run from deploy/compose with Python 3. No cloud or model credentials required.
"""
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit, urlunsplit


def compose(*args):
    return subprocess.check_output(['docker', 'compose', *args], text=True)


settings = json.loads(compose('config', '--format', 'json'))
services = settings['services']
backend_port = services['backend']['ports'][0]['published']
storage_port = services['rustfs']['ports'][0]['published']
base = f'http://127.0.0.1:{backend_port}'
# Ignore host proxy settings: every request in this test is local.
http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
token = None


def api(path, body=None):
    headers = {'Content-Type': 'application/json'}
    if token:
        headers['Authorization'] = f'Bearer {token}'
    request = urllib.request.Request(base + path,
                                    data=json.dumps(body).encode() if body is not None else None,
                                    headers=headers)
    with http.open(request, timeout=60) as response:
        return json.load(response)


def transfer(url, data=None):
    # Match the documented hosts mapping without modifying the test machine.
    # Preserve the signed Host header; custom published ports work here too.
    parsed = urlsplit(url)
    if parsed.hostname != 'rustfs':
        raise RuntimeError('Expected the local RustFS endpoint')
    local = urlunsplit(parsed._replace(netloc=f'127.0.0.1:{storage_port}'))
    request = urllib.request.Request(local, data=data,
                                    headers={'Host': parsed.netloc, 'Content-Type': 'text/plain'},
                                    method='PUT' if data is not None else 'GET')
    with http.open(request, timeout=30) as response:
        return response.read()


assert api('/health/ready')['status'] == 'ok'
assert api('/health/redis')['status'] == 'disabled'
assert set(services) == {'mongo', 'rustfs', 'backend', 'runtime'}
print('PASS: backend and MongoDB are ready without Redis', flush=True)

email = f'compose-smoke-{time.time_ns()}@example.com'
try:
    api('/auth/email/request-code', {'email': email.replace('-', '..', 1)})
    raise AssertionError('A malformed address was accepted')
except urllib.error.HTTPError as error:
    assert error.code == 400, error.code
    assert json.load(error)['error']['code'] == 'invalid_email'
print('PASS: a malformed address gets 400 invalid_email', flush=True)
api('/auth/email/request-code', {'email': email})
logs = compose('logs', '--no-color', 'backend')
code = None
for line in logs.splitlines():
    if email in line and 'auth.email_otp.dev_code' in line:
        match = re.search(r'"sign_in_code"\s*:\s*"(\d{6})"', line)
        if match:
            code = match.group(1)
assert code, 'The development OTP was not logged'
token = api('/auth/email/verify-code', {'email': email, 'code': code})['token']
team_id = api('/teams', {'name': 'Compose smoke test'})['team']['id']
root = f'/teams/{team_id}'
assert api(root + '/agent-triggers/scheduler-status')['cronEnabled'] is False
print('PASS: email sign-in and team creation; cron is disabled', flush=True)

admin_email = f'compose-admin-{time.time_ns()}@example.com'
out = compose('exec', '-T', 'backend', 'nuphos-admin', 'bootstrap',
              '--email', admin_email, '--team', 'Compose admin')
admin_team = re.search(r'ATLAS_ADMIN_TEAM_ID=([0-9a-f]{24})', out).group(1)
admin_code = re.search(r'\): (\d{6})$', out, re.M).group(1)
user_token, token = token, None
token = api('/auth/email/verify-code', {'email': admin_email, 'code': admin_code})['token']
assert admin_team in [team['id'] for team in api('/teams')['teams']]
admin_token, token = token, user_token
join = compose('exec', '-T', 'backend', 'nuphos-admin', 'join-token', '--team', admin_team)
join_token = re.search(r'nbj_[A-Za-z0-9_-]{20,}', join).group(0)
print('PASS: nuphos-admin bootstrap signs in to its team and issues a join token', flush=True)

# The runtime stays unjoined until it has a token. Keep it exported so the later
# `compose` calls keep it set, as a `.env` entry would.
os.environ['NUPHOS_JOIN_TOKEN'] = join_token
compose('up', '-d', 'runtime')


def computers():
    global token
    token, saved = admin_token, token
    try:
        return [r for r in api(f'/teams/{admin_team}/agent-runtimes')['runtimes']
                if r.get('local', {}).get('online')]
    finally:
        token = saved


def wait_for_computer(what):
    for _ in range(60):
        # One computer lists an agent per provider, and which providers show depends
        # on its latest report, so compare computers by device.
        found = {r['local']['deviceId'] for r in computers()}
        if found:
            return found
        time.sleep(5)
    raise AssertionError(f'The runtime did not join as a computer {what}')


joined = wait_for_computer('after the token was set')
assert len(joined) == 1, joined
print('PASS: the runtime joined the team as an online computer', flush=True)

payload = b'Compose storage round trip\n'
group = api(root + '/file-transfers', {
    'direction': 'upload',
    'files': [{'fileName': 'smoke.txt', 'size': len(payload), 'contentType': 'text/plain'}],
})
transfer(group['files'][0]['uploadUrl'], payload)
api(root + f"/file-transfers/{group['groupId']}/finalize", {})
download = api(root + f"/file-transfers/{group['groupId']}/download")
assert transfer(download['files'][0]['downloadUrl']) == payload
print('PASS: presigned upload, backend finalization and download', flush=True)
# Restart the stack and reuse the SAME token, team, runtime and object. A new
# user after restart would not prove the original data survived.
compose('restart')
compose('up', '-d', '--wait', '--wait-timeout', '300')
assert api('/health/ready')['status'] == 'ok'
assert api('/health/redis')['status'] == 'disabled'
assert wait_for_computer('again after restart') == joined, 'The runtime rejoined as a new computer'
download = api(root + f"/file-transfers/{group['groupId']}/download")
assert transfer(download['files'][0]['downloadUrl']) == payload
print('PASS: sign-in, team, joined computer and stored file survive restart', flush=True)
print('PASS: local stack smoke test (model sign-in/inference is a separate operator step)')
