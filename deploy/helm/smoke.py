#!/usr/bin/env python3
"""Exercise an installed release of the chart; creates a disposable test user/team.

Needs kubectl and helm pointed at the cluster, and Python 3. No cloud or model
credentials required. NAMESPACE and RELEASE (both default `nuphos`) name the
release. When backend.url and storage.url point at 127.0.0.1, the test reaches
both services through `kubectl port-forward` on those ports; otherwise it uses
the URLs as they are, so it also runs against an install behind an ingress.
"""
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

namespace = os.environ.get('NAMESPACE', 'nuphos')
release = os.environ.get('RELEASE', 'nuphos')
chart = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'nuphos')
fullname = release if 'nuphos' in release else f'{release}-nuphos'


def run(*args):
    return subprocess.check_output(args, text=True)


def kubectl(*args):
    return run('kubectl', '-n', namespace, *args)


values = json.loads(run('helm', 'get', 'values', release, '-n', namespace, '--all', '-o', 'json'))
base = values['backend']['url'].rstrip('/')
r = values['redis']
redis = values['valkey']['enabled'] or bool(r['url'] or r['urlSecret']['name'])
# A runtime keeps the credential of its first join over a new token, so only a
# release that was never given one can join this run's team.
runtime = values['runtime']['enabled'] and not values['secrets'].get('runtimeJoinToken')
# Ignore host proxy settings: every request in this test goes straight to the release.
http = urllib.request.build_opener(urllib.request.ProxyHandler({}))
token = None
forwards = []


def forward():
    """(Re)start port-forwards for the URLs that name 127.0.0.1; pods change on restart."""
    for process in forwards:
        process.terminate()
        process.wait()
    forwards.clear()
    for service, url, target in (('backend', base, 3000), ('rustfs', values['storage']['url'], 9000)):
        parsed = urlsplit(url)
        if parsed.hostname not in ('127.0.0.1', 'localhost') or service == 'rustfs' and not values['storage']['enabled']:
            continue
        forwards.append(subprocess.Popen(
            ['kubectl', '-n', namespace, 'port-forward', f'svc/{fullname}-{service}',
             f'{parsed.port}:{target}'], stdout=subprocess.DEVNULL))
    for _ in range(30):
        try:
            if api('/health/ready')['status'] == 'ok':
                return
        except (OSError, urllib.error.URLError):
            pass
        time.sleep(1)
    raise AssertionError('The backend is not reachable')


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
    # Presigned URLs name storage.url, which this test reaches as it is.
    request = urllib.request.Request(url, data=data, headers={'Content-Type': 'text/plain'},
                                    method='PUT' if data is not None else 'GET')
    with http.open(request, timeout=30) as response:
        return response.read()


def admin(*args):
    return kubectl('exec', f'deploy/{fullname}-backend', '--', 'nuphos-admin', *args)


def wait_rollouts():
    for kind, component, enabled in (('statefulset', 'mongo', values['mongo']['enabled']),
                                     ('statefulset', 'rustfs', values['storage']['enabled']),
                                     ('statefulset', 'valkey', values['valkey']['enabled']),
                                     ('deployment', 'backend', True),
                                     ('statefulset', 'runtime', values['runtime']['enabled'])):
        if enabled:
            kubectl('rollout', 'status', f'{kind}/{fullname}-{component}', '--timeout=300s')


def wait_for_computer(what):
    for _ in range(60):
        # One computer lists an agent per provider, and which providers show depends
        # on its latest report, so compare computers by device.
        found = {r['local']['deviceId'] for r in api(f'/teams/{team_id}/agent-runtimes')['runtimes']
                 if r.get('local', {}).get('online')}
        if found:
            return found
        time.sleep(5)
    raise AssertionError(f'The runtime did not join as a computer {what}')


def env_secret_keys():
    """Key names, never values, of each Secret backend.envFrom loads."""
    keys = {}
    for source in values['backend']['envFrom']:
        name = source.get('secretRef', {}).get('name')
        if name:
            data = json.loads(kubectl('get', 'secret', name, '-o', 'jsonpath={.data}') or '{}')
            keys[name] = set(data)
    return keys


def check_redis():
    assert api('/health/redis')['status'] == ('ok' if redis else 'disabled')
    assert api(root + '/agent-triggers/scheduler-status')['cronEnabled'] is redis


try:
    forward()
    replicas = int(kubectl('get', f'deploy/{fullname}-backend', '-o', 'jsonpath={.status.readyReplicas}'))
    print(f'PASS: backend is ready with {replicas} replica(s)', flush=True)

    email = f'helm-smoke-{time.time_ns()}@example.com'
    out = admin('bootstrap', '--email', email, '--team', 'Helm smoke test')
    team_id = re.search(r'ATLAS_ADMIN_TEAM_ID=([0-9a-f]{24})', out).group(1)
    code = re.search(r'\): (\d{6})$', out, re.M).group(1)
    token = api('/auth/email/verify-code', {'email': email, 'code': code})['token']
    assert team_id in [team['id'] for team in api('/teams')['teams']]
    root = f'/teams/{team_id}'
    check_redis()
    print(f"PASS: nuphos-admin bootstrap signs in to its team; cron is {'on' if redis else 'off'}",
          flush=True)

    # Connectors are configured only through a Secret the operator manages. Slack reports
    # whether its OAuth settings are complete, so it shows that envFrom reached the backend.
    slack = {'SLACK_OAUTH_CLIENT_ID', 'SLACK_OAUTH_CLIENT_SECRET', 'SLACK_OAUTH_SETUP_REDIRECT',
             'SLACK_TOKEN_ENCRYPTION_KEY'}
    for name, keys in env_secret_keys().items():
        if slack <= keys:
            assert api(root + '/slack-installations')['oauthAvailable'] is True
            print(f'PASS: backend.envFrom loads Secret {name}; Slack OAuth is configured', flush=True)

    joined = None
    if runtime:
        join = admin('join-token', '--team', team_id, '--label', 'helm-smoke')
        join_token = re.search(r'nbj_[A-Za-z0-9_-]{20,}', join).group(0)
        run('helm', 'upgrade', release, chart, '-n', namespace, '--reuse-values',
            '--set', f'secrets.runtimeJoinToken={join_token}')
        kubectl('rollout', 'status', f'statefulset/{fullname}-runtime', '--timeout=300s')

        joined = wait_for_computer('after the token was set')
        assert len(joined) == 1, joined
        print('PASS: the runtime joined the team as an online computer', flush=True)
    elif values['runtime']['enabled']:
        print('SKIP: the runtime joined in an earlier run; reinstall to test joining', flush=True)

    payload = b'Helm storage round trip\n'
    group = api(root + '/file-transfers', {
        'direction': 'upload',
        'files': [{'fileName': 'smoke.txt', 'size': len(payload), 'contentType': 'text/plain'}],
    })
    transfer(group['files'][0]['uploadUrl'], payload)
    api(root + f"/file-transfers/{group['groupId']}/finalize", {})
    download = api(root + f"/file-transfers/{group['groupId']}/download")
    assert transfer(download['files'][0]['downloadUrl']) == payload
    print('PASS: presigned upload, backend finalization and download', flush=True)

    # Restart every workload and reuse the SAME token, team, runtime and object. A new
    # user after restart would not prove the original data survived.
    kubectl('rollout', 'restart', 'deployment,statefulset', '-l',
            f'app.kubernetes.io/instance={release}')
    wait_rollouts()
    forward()
    check_redis()
    if runtime:
        assert wait_for_computer('again after restart') == joined, 'The runtime rejoined as a new computer'
    download = api(root + f"/file-transfers/{group['groupId']}/download")
    assert transfer(download['files'][0]['downloadUrl']) == payload
    print('PASS: sign-in, team, joined computer and stored file survive restart', flush=True)
    print('PASS: Helm release smoke test (model sign-in/inference is a separate operator step)')
finally:
    for process in forwards:
        process.terminate()
