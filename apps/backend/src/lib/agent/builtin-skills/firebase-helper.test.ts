import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'

import { describe, expect, test } from 'bun:test'

import { getBuiltinSkillsDirectory } from '@/lib/agent/skill-store/inject'

const firebaseDir = join(getBuiltinSkillsDirectory(), 'firebase')
const helper = join(firebaseDir, 'scripts/firebase-inspect.py')
const apiHelper = join(firebaseDir, 'scripts/firebase-api.py')
const skillDoc = join(firebaseDir, 'SKILL.md')

function collectPythonScripts(dir: string): string[] {
  const scripts: string[] = []

  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)

    if (entry.isDirectory()) {
      scripts.push(...collectPythonScripts(fullPath))
    } else if (entry.name.endsWith('.py')) {
      scripts.push(fullPath)
    }
  }

  return scripts
}

test('Firebase helper uses selected credentials per invocation and outputs metadata only', () => {
  const result = Bun.spawnSync(['python3', '-c', `
import importlib.util, contextlib, io, json, os, sys
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('firebase_helper', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
calls = []
def get(url, token):
    calls.append((url, token))
    if len(calls) == 1:
        return {'projectId':'bound-project', 'accessToken':'secret-access-token'}
    return {'apps':[{'appId':'web-app', 'platform':'WEB', 'apiKeyId':'hidden'}], 'nextPageToken':'next'}
with patch.dict(os.environ, {'NUPHOS_TOKEN':'secret-session-token', 'NUPHOS_BACKEND_URL':'https://backend.invalid', 'OPENAB_CREDENTIALS_DIR':''}), patch.object(m, 'get_json', get), patch.object(sys, 'argv', ['firebase-inspect.py','team','bound-project','binding','apps']):
    output = io.StringIO()
    with contextlib.redirect_stdout(output): m.main()
assert calls == [('https://backend.invalid/teams/team/gcp-projects/bound-project/credentials?serviceAccountId=binding','secret-session-token'), ('https://firebase.googleapis.com/v1beta1/projects/bound-project:searchApps?pageSize=100','secret-access-token')]
assert json.loads(output.getvalue()) == {'apps':[{'appId':'web-app','platform':'WEB'}], 'nextPageToken':'next'}
assert 'secret' not in output.getvalue()
assert m.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://untrusted.invalid') is None
`, helper])

  expect(result.exitCode).toBe(0)
  expect(result.stdout.toString()).toBe('')
})

test('denied credential handout prevents every Firebase call', () => {
  const result = Bun.spawnSync(['python3', '-c', `
import importlib.util, os, sys
from unittest.mock import patch
from urllib.error import HTTPError
spec = importlib.util.spec_from_file_location('firebase_helper', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
calls = []
def denied(url, token):
    calls.append(url)
    raise HTTPError(url,403,'denied',{},None)
with patch.dict(os.environ, {'NUPHOS_TOKEN':'fixture', 'NUPHOS_BACKEND_URL':'https://backend.invalid', 'OPENAB_CREDENTIALS_DIR':''}), patch.object(m,'get_json',denied), patch.object(sys,'argv',['firebase-inspect.py','team','bound-project','binding','project']):
    try: m.main()
    except HTTPError as e: assert e.code == 403
    else: raise AssertionError('expected denial')
assert len(calls) == 1
assert 'firebase.googleapis.com' not in calls[0]
`, helper])

  expect(result.exitCode).toBe(0)
})

test('without a backend URL the helper calls nothing', () => {
  const result = Bun.spawnSync(['python3', '-c', `
import importlib.util, os, sys
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('firebase_helper', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
def called(url, token):
    raise AssertionError('called ' + url)
os.environ.pop('NUPHOS_BACKEND_URL', None)
with patch.dict(os.environ, {'NUPHOS_TOKEN':'fixture', 'OPENAB_CREDENTIALS_DIR':''}), patch.object(m,'get_json',called), patch.object(sys,'argv',['firebase-inspect.py','team','bound-project','binding','project']):
    try: m.main()
    except ValueError as e: assert 'NUPHOS_BACKEND_URL is not set' in str(e)
    else: raise AssertionError('expected a missing backend URL to stop the helper')
`, helper])

  expect(result.stderr.toString()).toBe('')
  expect(result.exitCode).toBe(0)
})

describe('firebase-api.py helper', () => {
  test('reads and confirmed writes use the selected GCP token in memory with project scoping', () => {
    const result = Bun.spawnSync(['python3', '-c', `
import importlib.util, contextlib, io, json, os, sys
from unittest.mock import patch
spec = importlib.util.spec_from_file_location('firebase_api', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
calls = []
def fake_send(url, method, headers, body=None):
    calls.append((url, method, headers, body))
    if '/gcp-projects/' in url:
        return 200, None, json.dumps({'projectId': 'bound-project', 'accessToken': 'ya29-ephemeral-token'}).encode()
    return 200, '"etag-123"', json.dumps({'parameters': {'flag': {'defaultValue': {'value': 'on'}}}}).encode()

env = {'NUPHOS_TOKEN': 'nuphos-session-secret', 'NUPHOS_BACKEND_URL': 'https://backend.invalid', 'OPENAB_CREDENTIALS_DIR': ''}
with patch.dict(os.environ, env), patch.object(m, 'send_request', fake_send):
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = m.main(['team-1', 'bound-project', 'sa-1', 'firebaseremoteconfig.googleapis.com', '/v1/projects/bound-project/remoteConfig'])
    assert code == 0
    assert json.loads(out.getvalue())['parameters']['flag']['defaultValue']['value'] == 'on'
    assert 'ETag: "etag-123"' in err.getvalue()
    assert 'ya29-ephemeral-token' not in out.getvalue() and 'ya29-ephemeral-token' not in err.getvalue()

    calls.clear()
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = m.main([
            'team-1', 'bound-project', 'sa-1',
            'firebaseremoteconfig.googleapis.com', '/v1/projects/bound-project/remoteConfig',
            '--method', 'PUT', '--header', 'If-Match: "etag-123"', '--data', '{"parameters":{}}', '--confirm',
        ])
    assert code == 0
    assert len(calls) == 2
    api_url, api_method, api_headers, api_body = calls[1]
    assert api_url == 'https://firebaseremoteconfig.googleapis.com/v1/projects/bound-project/remoteConfig'
    assert api_method == 'PUT'
    assert api_headers['Authorization'] == 'Bearer ya29-ephemeral-token'
    assert api_headers['X-Goog-User-Project'] == 'bound-project'
    assert api_headers['If-Match'] == '"etag-123"'
    assert api_headers['Content-Type'] == 'application/json'
    assert api_body == b'{"parameters":{}}'
    assert m.NoRedirect().redirect_request(None, None, 302, '', {}, 'https://untrusted.invalid') is None
`, apiHelper])

    expect(result.stderr.toString()).toBe('')
    expect(result.exitCode).toBe(0)
  })

  test('mutating calls without --confirm exit 3 as a dry run before minting any token', () => {
    const proc = Bun.spawnSync([
      'python3',
      apiHelper,
      'team-1',
      'bound-project',
      'sa-1',
      'firestore.googleapis.com',
      '/v1/projects/bound-project/databases/(default)/documents/items/item-1',
      '--method',
      'PATCH',
      '--data',
      '{"fields":{}}',
    ])

    expect(proc.exitCode).toBe(3)
    expect(proc.stdout.toString()).toContain('DRY RUN - nothing was changed.')
    expect(proc.stdout.toString()).toContain(
      'Would PATCH https://firestore.googleapis.com/v1/projects/bound-project/databases/(default)/documents/items/item-1',
    )
    expect(proc.stdout.toString()).toContain('Body (13 bytes, top-level keys: fields): {"fields":{}}')
  })

  test.each([
    ['iam.googleapis.com', '/v1/projects/bound-project/serviceAccounts', 'not in the Firebase API allowlist'],
    ['serviceusage.googleapis.com', '/v1/projects/bound-project/services', 'not in the Firebase API allowlist'],
    [
      'cloudfunctions.googleapis.com',
      '/v2/projects/bound-project/locations/us-central1/functions',
      'not in the Firebase API allowlist',
    ],
    ['firebase.googleapis.com', '/v1beta1/projects', 'Path must stay scoped under'],
    ['firebase.googleapis.com', '/v1beta1/projects/other-project', 'Path must stay scoped under'],
    ['firebase.googleapis.com', '/v1beta1/projects/-/sites', 'Path must stay scoped under'],
    ['firestore.googleapis.com', '/v1/projects/bound-project/../other-project/databases', 'Path traversal segments'],
    ['firestore.googleapis.com', '/v1/projects/bound-project/%2e%2e/other-project', 'disallowed percent-encoded'],
    ['firestore.googleapis.com', '/v1/projects/bound-project/databases/(default):setIamPolicy', 'IAM policy mutations'],
    ['firebasehosting.googleapis.com', '/v1beta1/projects/bound-project/sites?pageSize=10', 'Pass query parameters with --query'],
  ])('refuses disallowed host or path (%s %s) before making any call', (host, path, expectedError) => {
    const proc = Bun.spawnSync([
      'python3',
      apiHelper,
      'team-1',
      'bound-project',
      'sa-1',
      host,
      path,
    ])

    expect(proc.exitCode).toBe(2)
    expect(proc.stderr.toString()).toContain(expectedError)
  })

  test('refuses reserved header overrides and redacts tokens on HTTP errors', () => {
    const reserved = Bun.spawnSync([
      'python3',
      apiHelper,
      'team-1',
      'bound-project',
      'sa-1',
      'firebasehosting.googleapis.com',
      '/v1beta1/projects/bound-project/sites',
      '--header',
      'Authorization: Bearer injected',
    ])

    expect(reserved.exitCode).toBe(2)
    expect(reserved.stderr.toString()).toContain('managed by the helper')

    const methodOverride = Bun.spawnSync([
      'python3',
      apiHelper,
      'team-1',
      'bound-project',
      'sa-1',
      'firebasehosting.googleapis.com',
      '/v1beta1/projects/bound-project/sites',
      '--header',
      'X-HTTP-Method-Override: DELETE',
    ])

    expect(methodOverride.exitCode).toBe(2)
    expect(methodOverride.stderr.toString()).toContain('managed by the helper')

    const redacted = Bun.spawnSync(['python3', '-c', `
import importlib.util, contextlib, io, json, os, sys
from unittest.mock import patch
from urllib.error import HTTPError
spec = importlib.util.spec_from_file_location('firebase_api', sys.argv[1])
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
def fake_send(url, method, headers, body=None):
    if '/gcp-projects/' in url:
        return 200, None, json.dumps({'projectId': 'bound-project', 'accessToken': 'ya29-super-secret'}).encode()
    raise HTTPError(url, 403, 'Forbidden', {}, io.BytesIO(b'denied for ya29-super-secret'))

env = {'NUPHOS_TOKEN': 'session-secret', 'NUPHOS_BACKEND_URL': 'https://backend.invalid', 'OPENAB_CREDENTIALS_DIR': ''}
with patch.dict(os.environ, env), patch.object(m, 'send_request', fake_send):
    err = io.StringIO()
    with contextlib.redirect_stderr(err):
        code = m.main(['team-1', 'bound-project', 'sa-1', 'firebasehosting.googleapis.com', '/v1beta1/projects/bound-project/sites'])
    assert code == 1
    assert 'HTTP 403' in err.getvalue()
    assert 'ya29-super-secret' not in err.getvalue()
    assert '[REDACTED]' in err.getvalue()
`, apiHelper])

    expect(redacted.stderr.toString()).toBe('')
    expect(redacted.exitCode).toBe(0)
  })

  test('firebase-inspect.py parses arguments when executed directly', () => {
    const proc = Bun.spawnSync(['python3', helper, '--help'])

    expect(proc.exitCode).toBe(0)
    expect(proc.stdout.toString()).toContain('firebase-inspect.py')
  })

  test('built-in skill Python scripts do not shadow standard library modules', () => {
    const stdlib = Bun.spawnSync([
      'python3',
      '-c',
      'import json, sys; print(json.dumps(sorted(sys.stdlib_module_names)))',
    ])

    expect(stdlib.exitCode).toBe(0)
    const stdlibModules = new Set(JSON.parse(stdlib.stdout.toString()) as string[])
    const shadowed = collectPythonScripts(getBuiltinSkillsDirectory())
      .map((scriptPath) => ({ scriptPath, moduleName: basename(scriptPath, '.py') }))
      .filter(({ moduleName }) => stdlibModules.has(moduleName))
      .map(({ scriptPath, moduleName }) => `${scriptPath} (${moduleName})`)

    expect(shadowed).toEqual([])
  })

  test('SKILL.md documents Firebase services and hard guardrails', () => {
    const content = readFileSync(skillDoc, 'utf8')

    expect(content).toContain('firebase-inspect.py')
    expect(content).not.toContain('scripts/inspect.py')
    expect(content).toContain('firebase-api.py')
    expect(content).toContain('firebasehosting.googleapis.com')
    expect(content).toContain('firestore.googleapis.com')
    expect(content).toContain('identitytoolkit.googleapis.com')
    expect(content).toContain('firebaseremoteconfig.googleapis.com')
    expect(content).toContain('Never print or request private keys')
    expect(content).toContain('Never change IAM or auto-enable APIs')
    expect(content).toContain('--confirm')
  })
})
