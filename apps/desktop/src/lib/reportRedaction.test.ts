import assert from 'node:assert/strict'
import test from 'node:test'

import { redactedException, redactMessage } from './secretRedaction.ts'

test('bearer tokens and provider keys are redacted', () => {
  assert.equal(redactMessage('failed: Bearer eyJhbGciOi.J9.abc-_~+/='), 'failed: Bearer [redacted]')
  assert.equal(redactMessage('token ghp_ABCdef0123456789'), 'token [redacted_key]')
  assert.equal(redactMessage('token xoxb-ABCdef0123456789'), 'token [redacted_key]')
  assert.equal(redactMessage('token nus_ABCdef0123456789'), 'token [redacted_key]')
  assert.equal(redactMessage('token nup_ABCdef0123456789'), 'token [redacted_key]')
  assert.equal(redactMessage('token xai-ABCdef0123456789'), 'token [redacted_key]')
  assert.equal(redactMessage('token xai-token-ABCdef0123456789'), 'token [redacted_key]')
  assert.equal(redactMessage('token AIzaSyA1234567890abc'), 'token [redacted_key]')
  assert.equal(redactMessage('token AQ.Ab0123456789abcdef'), 'token [redacted_key]')
  assert.equal(redactMessage('see FAQ.Abstractions'), 'see FAQ.Abstractions')
  assert.equal(redactMessage('code xai_request_failed'), 'code xai_request_failed')
})

test('DevOps credentials are redacted', () => {
  assert.equal(
    redactMessage('AWS rejected AKIAIOSFODNN7EXAMPLE'),
    'AWS rejected [redacted_aws_access_key]',
  )
  assert.equal(
    redactMessage('Authorization: Basic dXNlcjpwYXNzd29yZA=='),
    'Authorization: [redacted]',
  )
  assert.equal(
    redactMessage('JWT eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123'),
    'JWT [redacted_jwt]',
  )
})

test('connection-string credentials are redacted', () => {
  assert.equal(
    redactMessage('mongodb://admin:p%40ssword@db.example.com/app'),
    'mongodb://[redacted_credentials]@db.example.com/app',
  )
  assert.equal(
    redactMessage('postgresql://user:secret@localhost:5432/db'),
    'postgresql://[redacted_credentials]@localhost:5432/db',
  )
})

test('secret assignments are redacted while retaining their field name', () => {
  const passwordField = ['pass', 'word'].join('')
  const passphraseField = ['pass', 'phrase'].join('')

  assert.equal(redactMessage('password=hunter2'), 'password=[redacted]')
  assert.equal(redactMessage('token: kube-token-value'), 'token: [redacted]')
  assert.equal(redactMessage('{"client_secret":"super-secret"}'), '{"client_secret":"[redacted]"}')
  assert.equal(
    redactMessage('aws_secret_access_key = abc/123+secret'),
    'aws_secret_access_key = [redacted]',
  )
  assert.equal(
    redactMessage(`${passwordField}="correct horse battery staple"`),
    `${passwordField}="[redacted]"`,
  )
  assert.equal(redactMessage(`${passphraseField}='two words'`), `${passphraseField}='[redacted]'`)
  assert.equal(
    redactMessage(String.raw`${passwordField}="correct\" horse battery staple"`),
    `${passwordField}="[redacted]"`,
  )
  assert.equal(
    redactMessage(`${passwordField}="unterminated secret\nrequest failed`),
    `${passwordField}="[redacted]\nrequest failed`,
  )
  assert.equal(redactMessage('status=failed'), 'status=failed')
})

test('resource and correlation identifiers remain useful for debugging', () => {
  assert.equal(
    redactMessage('Secret: default/my-tls-cert not found'),
    'Secret: default/my-tls-cert not found',
  )
  assert.equal(
    redactMessage('session_id=550e8400-e29b-41d4-a716'),
    'session_id=550e8400-e29b-41d4-a716',
  )
})

test('cloud account ids and ARNs are redacted from error text', () => {
  assert.equal(
    redactMessage('cloud account 123456789012 is not bound to this team'),
    'cloud account [redacted_id] is not bound to this team',
  )
  assert.equal(
    redactMessage('not authorized to assume arn:aws:iam::123456789012:role/Example-Role now'),
    'not authorized to assume [redacted_arn] now',
  )
  assert.equal(redactMessage('quota is 1234567890123'), 'quota is 1234567890123')
})

test('UUIDs and object ids are redacted from error text', () => {
  assert.equal(
    redactMessage('no team 550e8400-e29b-41d4-a716-446655440000 for you'),
    'no team [redacted_id] for you',
  )
  assert.equal(
    redactMessage('connector 69e989027ab63e8d6a0ffcb6 missing'),
    'connector [redacted_id] missing',
  )
})

test('file paths and request paths are redacted from error text', () => {
  assert.equal(
    redactMessage('ENOENT: no such file /home/alice/.kube/config'),
    'ENOENT: no such file [redacted_path]',
  )
  assert.equal(
    redactMessage(String.raw`cannot read C:\Users\alice\kubeconfig`),
    'cannot read [redacted_path]',
  )
  assert.equal(redactMessage('GET /teams/acme/cloud-accounts failed'), 'GET [redacted_path] failed')
  assert.equal(
    redactMessage('failed on and/or retry, see https://docs.example.com/guide/start'),
    'failed on and/or retry, see https://docs.example.com/guide/start',
  )
})

test('paths with spaces or non-ASCII names are redacted whole', () => {
  assert.equal(redactMessage("open '/Users/张三/.kube/config'"), "open '[redacted_path]'")
  assert.equal(
    redactMessage(String.raw`cannot read C:\Users\Jane Doe\kubeconfig`),
    'cannot read [redacted_path]',
  )
  assert.equal(redactMessage('open /Users/Jane Doe/.kube/config'), 'open [redacted_path]')
  assert.equal(redactMessage('open /Users/张三/.kube/config failed'), 'open [redacted_path] failed')
})

test('PEM private keys and their trailing content are redacted', () => {
  for (const label of ['PRIVATE KEY', 'PGP PRIVATE KEY BLOCK']) {
    const pem = [
      `unable to load -----BEGIN ${label}-----`,
      'c3VwZXItc2VjcmV0LWtleQ==',
      `-----END ${label}----- from disk`,
    ].join('\n')

    assert.equal(redactMessage(pem), 'unable to load [redacted_private_key]')
  }
})

test('an ordinary address is redacted whole', () => {
  assert.equal(redactMessage('no mailbox for a.b@example.com'), 'no mailbox for [redacted_email]')
})

// The bound on the label-count quantifier exists only to keep the pattern from
// backtracking super-linearly. If it is set below the real DNS maximum the
// address matches *partially* and the tail — the part that identifies the
// domain, and therefore the org — survives into the PostHog payload. A bound of
// 8 shipped once; these cases are what catches that.
test('deeply nested domains are redacted whole, not partially', () => {
  for (const labels of [8, 9, 12, 40, 127]) {
    const domain = Array.from({ length: labels }, (_, i) => `l${i}`).join('.')
    const address = `user@${domain}`
    const out = redactMessage(`connect failed for ${address}`)

    assert.equal(out, 'connect failed for [redacted_email]', `${labels} labels leaked: ${out}`)
    assert.ok(!out?.includes('l0'), `${labels} labels leaked a domain fragment: ${out}`)
  }
})

test('single-character labels at the DNS length limit are redacted whole', () => {
  // 127 one-octet labels is the longest legal name (253 octets).
  const domain = Array.from({ length: 127 }, () => 'a').join('.')

  assert.equal(redactMessage(`x@${domain}`), '[redacted_email]')
})

test('a maximum-length local part is redacted whole', () => {
  const local = 'a'.repeat(64)

  assert.equal(redactMessage(`${local}@example.com`), '[redacted_email]')
})

test('a maximum-length label is redacted whole', () => {
  const label = 'a'.repeat(63)

  assert.equal(redactMessage(`x@${label}.com`), '[redacted_email]')
})

test('local file URLs are redacted, web URLs are kept', () => {
  assert.equal(
    redactMessage('open failed from file:///Users/Jane Doe/app/main.js:1:2'),
    'open failed from [redacted_path]',
  )
  assert.equal(
    redactMessage('load file:///C:/Users/Jane/app/main.js failed'),
    'load [redacted_path] failed',
  )
  assert.equal(
    redactMessage('GET https://app.example.test/home failed'),
    'GET https://app.example.test/home failed',
  )
})

test('strings inside a thrown non-Error value are redacted before JSON escaping', () => {
  const { message } = redactedException({
    file: 'C:\\Users\\Jane Doe\\app\\main.js',
    log: 'open failed\n/Users/jane/secret/config.json',
    nested: [{ detail: 'read D:\\work\\secret.txt failed' }],
  })

  assert.equal(
    message,
    '{"file":"[redacted_path]","log":"open failed\\n[redacted_path]",' +
      '"nested":[{"detail":"read [redacted_path] failed"}]}',
  )
})

test('a Windows path inside a sentence is redacted in a key and in encoded JSON', () => {
  for (const path of ['C:\\Users\\Jane Doe\\app\\main.js', 'D:\\work\\jdoe\\secret.txt']) {
    const encoded = JSON.stringify({ detail: `read ${path} failed` })

    for (const value of [
      { [`read ${path} failed`]: 1 },
      { body: encoded },
      { body: JSON.stringify({ body: encoded }) },
      encoded,
    ]) {
      const { message } = redactedException(value)

      assert.match(message, /read \[redacted_path\]/)
      assert.doesNotMatch(message, /Doe|jdoe/)
    }
  }
})

test('a path at the start of a line or after a tab is redacted in encoded text', () => {
  const paths = [
    '/Users/jdoe/app/main.js',
    '/home/jdoe/app/main.js',
    '/var/lib/jdoe/data',
    'file:///Users/jdoe/app/main.js',
    'C:\\Users\\jdoe\\app\\main.js',
    'D:\\work\\jdoe\\main.js',
  ]

  for (const path of paths) {
    for (const lead of ['\n', '\t', '\r\n']) {
      let text = `failed:${lead}${path}`

      for (let depth = 0; depth < 3; depth += 1) {
        text = JSON.stringify(text)
        assert.doesNotMatch(redactedException(new Error(text)).message, /jdoe/)
      }
    }
  }
})

test('secrets and ids after an encoded line break, tab or color code are redacted', () => {
  // Made-up values; the second of each pair is what must not be sent.
  const cases = [
    ['password=fake-hunter22', 'hunter22'],
    ['token: fake-hunter22', 'hunter22'],
    ['Authorization: fake-credential', 'fake-credential'],
    ['Bearer fake.bearer.value', 'bearer.value'],
    ['Basic ZmFrZTpmYWtlZmFrZQ==', 'ZmFrZTpm'],
    ['AKIAFAKEFAKEFAKE1234', 'FAKEFAKE'],
    ['eyJmYWtlZmFrZQ.ZmFrZWZha2U.ZmFrZXNpZw', 'ZmFrZXNp'],
    ['sk-fakefakefake123', 'fakefake'],
    ['postgres://fake:hunter22@db.invalid/x', 'hunter22'],
    ['arn:aws:iam::123456789012:role/fake-role', 'fake-role'],
    ['01234567-89ab-cdef-0123-456789abcdef', '89ab-cdef'],
    ['0123456789abcdef01234567', '89abcdef'],
  ]

  for (const [text, secret] of cases) {
    for (const lead of [
      '\\n',
      '\\t',
      '\\r\\n',
      '\u001B[31m',
      '\u001B[0;1m',
      '\u001B[m',
      '\u001B[0;m',
      '\u001B[38:5:1m',
      '\u009B31m',
      '\u001B[K',
      '\u001B(B',
    ]) {
      let encoded = `failed:${lead}${text}`

      for (let depth = 0; depth < 3; depth += 1) {
        const { message } = redactedException(new Error(encoded))

        assert.ok(!message.includes(secret), message)
        encoded = JSON.stringify(encoded)
      }
    }
  }
})

test('a terminal code between a field and its value does not hide the value', () => {
  for (const text of ['password=\u001B[38;5;1mfake-hunter22', 'Bearer \u001B[31mfake-hunter22']) {
    assert.doesNotMatch(redactedException(new Error(text)).message, /hunter22/)
    assert.doesNotMatch(redactMessage(text), /hunter22/)
  }
})

test('a folder name that reads as a written escape stays part of its path', () => {
  const { message } = redactedException(new Error('open D:\\echo\\jdoe.txt'))

  assert.doesNotMatch(message, /jdoe/)
})

const shownMessage = (text: string) => redactedException(new Error(text)).message

test('text that only looks like a terminal code is shown as written', () => {
  for (const text of ['pattern ^[Pp]ath', 'a\\x0fb', 'list\\e[0]', 'tail \u000F x']) {
    assert.equal(shownMessage(text), text)
    assert.equal(shownMessage(`${text} token=fake-hunter22`), `${text} token=[redacted]`)
  }
})

test('color codes stay when there is nothing more to mask without them', () => {
  const text = '\u001B[31mfailed\u001B[0m to start'

  assert.equal(shownMessage(text), text)
})

test('a color sequence without its escape character does not hide a field', () => {
  for (const lead of ['[31m', '[m', '[0;1m', '[;m']) {
    assert.doesNotMatch(shownMessage(`${lead}token=fake-hunter22`), /hunter22/)
  }
})

test('a terminal code inside a value does not leave part of it readable', () => {
  for (const code of ['\u001B[31m', '\\u001b[0m', '[0m']) {
    assert.doesNotMatch(shownMessage(`token=fake${code}hunter22`), /hunter22/)
    assert.doesNotMatch(shownMessage(`postgres://u:fake${code}hunter22@db.invalid/x`), /hunter22/)
  }
})

test('a path after a terminal color code is redacted', () => {
  const paths = [
    '/Users/jdoe/app/main.js',
    '/var/lib/jdoe/data',
    'file:///Users/jdoe/app/main.js',
    'D:\\work\\jdoe\\main.js',
  ]

  for (const path of paths) {
    let text = `failed: \u001B[31m${path}`

    for (let depth = 0; depth < 3; depth += 1) {
      assert.doesNotMatch(redactedException(new Error(text)).message, /jdoe/)
      text = JSON.stringify(text)
    }
  }
})

test('a thrown non-Error value keeps the rest of its JSON, and its fallback', () => {
  const value = { password: 'hunter2', at: new Date(0), count: 2, account: 123456789012 }
  const cyclic: Record<string, unknown> = {}

  cyclic.self = cyclic

  assert.equal(
    redactedException(value).message,
    '{"password":"[redacted]","at":"1970-01-01T00:00:00.000Z","count":2,"account":[redacted_id]}',
  )
  assert.equal(redactedException(cyclic).message, '[object Object]')
})

test('a thrown value that is nothing but a path is still redacted whole, spaces included', () => {
  assert.equal(
    redactedException({ dir: '/opt/My App/config.json', dll: 'C:\\Program Files\\My App\\x.dll' })
      .message,
    '{"dir":"[redacted_path]","dll":"[redacted_path]"}',
  )
})

test('a named field is redacted in JSON at any depth of encoding', () => {
  // Fictional values.
  for (const name of ['SecretAccessKey', 'SessionToken', 'aws_session_token', 'password']) {
    for (let depth = 0; depth < 4; depth++) {
      const encoded = (value: string) => {
        let text = JSON.stringify({ [name]: value, next: 'kept' })

        for (let i = 0; i < depth; i++) text = JSON.stringify({ out: text })

        return text
      }

      for (const value of ['a1B2'.repeat(10), 'with "quotes" inside', 'ends with \\']) {
        assert.equal(redactMessage(encoded(value)), encoded('[redacted]'))
      }
    }
  }
})

test('an assignment inside an already hidden value is still followed to its end', () => {
  // Fictional values.
  for (const text of [
    `token: \\'}=token='\\'hidden99}`,
    String.raw`token\": "a password="hidden99"`,
    String.raw`secret_key=\"a token='b\"c hidden99'`,
  ]) {
    assert.doesNotMatch(redactMessage(text), /hidden99/)
  }
})

test('a cut off encoded value ends where the string around it ends', () => {
  // Fictional values.
  const cut = String.raw`{"error":"upstream said {\"token\":\"first-m...",`

  for (const rest of [String.raw`"token":"made\"up-tail","region":"kept"}`, `"status":401}`]) {
    assert.equal(
      redactMessage(cut + rest),
      String.raw`{"error":"upstream said {\"token\":\"[redacted]",` +
        rest.replace(String.raw`made\"up-tail`, '[redacted]'),
    )
  }
})

test('a long run of assignments is redacted in linear time', () => {
  const started = performance.now()

  assert.equal(redactMessage('token='.repeat(20_000)).startsWith('token=[redacted]'), true)
  assert.ok(performance.now() - started < 2_000)
})

test('an underscore does not hide where a key starts', () => {
  const key = 'sk-proj-' + 'a1'.repeat(10)

  assert.equal(redactMessage(`bad OPENAI_KEY_${key}`), 'bad OPENAI_KEY_[redacted_key]')
  assert.equal(redactMessage('risk-assessment disk_usage'), 'risk-assessment disk_usage')
  for (const field of ['__Host-access_token=', '_x-token=', '{"_x-api_key":"', '1_foo-token=']) {
    assert.ok(!redactMessage(`${field}madeupvalue1`).includes('madeupvalue1'), field)
  }
})
