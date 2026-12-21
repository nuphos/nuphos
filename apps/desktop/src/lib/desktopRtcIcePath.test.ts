import assert from 'node:assert/strict'
import test from 'node:test'

import {
  classifyIcePath,
  formatDesktopRtcIcePath,
  sameDesktopRtcIcePath,
  selectedIcePathFromStats,
} from './desktopRtcIcePath.ts'

function statsReport(entries: Record<string, unknown>[]): Map<string, Record<string, unknown>> {
  const report = new Map<string, Record<string, unknown>>()

  for (const stat of entries) {
    if (typeof stat.id === 'string') report.set(stat.id, stat)
  }

  return report
}

test('classifyIcePath maps direct, STUN-assisted, and TURN relay candidate combinations', () => {
  assert.equal(classifyIcePath('host', 'host'), 'direct')
  assert.equal(classifyIcePath('prflx', 'host'), 'direct')
  assert.equal(classifyIcePath('host', 'prflx'), 'direct')
  assert.equal(classifyIcePath('srflx', 'host'), 'stun')
  assert.equal(classifyIcePath('host', 'srflx'), 'stun')
  assert.equal(classifyIcePath('srflx', 'prflx'), 'stun')
  assert.equal(classifyIcePath('relay', 'host'), 'relay')
  assert.equal(classifyIcePath('host', 'relay'), 'relay')
  assert.equal(classifyIcePath('relay', 'srflx'), 'relay')
})

test('selectedIcePathFromStats reads the transport selected pair, candidate types, and RTT', () => {
  const report = statsReport([
    { id: 't1', type: 'transport', selectedCandidatePairId: 'cp-active' },
    {
      id: 'cp-other',
      type: 'candidate-pair',
      localCandidateId: 'lc-relay',
      remoteCandidateId: 'rc-host',
      nominated: true,
      state: 'succeeded',
      currentRoundTripTime: 0.085,
    },
    {
      id: 'cp-active',
      type: 'candidate-pair',
      localCandidateId: 'lc-host',
      remoteCandidateId: 'rc-prflx',
      currentRoundTripTime: 0.00424,
    },
    { id: 'lc-host', type: 'local-candidate', candidateType: 'host', address: '192.0.2.15' },
    { id: 'lc-relay', type: 'local-candidate', candidateType: 'relay', relayProtocol: 'tls' },
    { id: 'rc-prflx', type: 'remote-candidate', candidateType: 'prflx', address: '198.51.100.9' },
    { id: 'rc-host', type: 'remote-candidate', candidateType: 'host' },
  ])

  assert.deepEqual(selectedIcePathFromStats(report), {
    path: 'direct',
    localType: 'host',
    remoteType: 'prflx',
    rttMs: 4.2,
  })
})

test('selectedIcePathFromStats reports relay protocol for udp, tcp, and tls relays only', () => {
  for (const proto of ['udp', 'tcp', 'tls'] as const) {
    const report = statsReport([
      { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' },
      {
        id: 'cp1',
        type: 'candidate-pair',
        localCandidateId: 'lc1',
        remoteCandidateId: 'rc1',
        currentRoundTripTime: 0.0385,
      },
      {
        id: 'lc1',
        type: 'local-candidate',
        candidateType: 'relay',
        relayProtocol: proto.toUpperCase(),
      },
      { id: 'rc1', type: 'remote-candidate', candidateType: 'srflx' },
    ])

    assert.deepEqual(selectedIcePathFromStats(report), {
      path: 'relay',
      localType: 'relay',
      remoteType: 'srflx',
      relayProtocol: proto,
      rttMs: 38.5,
    })
  }

  // Non-relay paths ignore any stray relayProtocol field.
  const stun = statsReport([
    { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' },
    {
      id: 'cp1',
      type: 'candidate-pair',
      localCandidateId: 'lc1',
      remoteCandidateId: 'rc1',
      currentRoundTripTime: 0.018,
    },
    { id: 'lc1', type: 'local-candidate', candidateType: 'srflx', relayProtocol: 'udp' },
    { id: 'rc1', type: 'remote-candidate', candidateType: 'host' },
  ])

  assert.deepEqual(selectedIcePathFromStats(stun), {
    path: 'stun',
    localType: 'srflx',
    remoteType: 'host',
    rttMs: 18,
  })
})

test('selectedIcePathFromStats falls back to selected or nominated succeeded pair without transport', () => {
  const bySelected = statsReport([
    {
      id: 'cp1',
      type: 'candidate-pair',
      localCandidateId: 'lc1',
      remoteCandidateId: 'rc1',
      selected: true,
      currentRoundTripTime: 0.012,
    },
    { id: 'lc1', type: 'local-candidate', candidateType: 'host' },
    { id: 'rc1', type: 'remote-candidate', candidateType: 'srflx' },
  ])

  assert.deepEqual(selectedIcePathFromStats(bySelected), {
    path: 'stun',
    localType: 'host',
    remoteType: 'srflx',
    rttMs: 12,
  })

  const byNominated = statsReport([
    {
      id: 'cp-pending',
      type: 'candidate-pair',
      localCandidateId: 'lc1',
      remoteCandidateId: 'rc1',
      nominated: true,
      state: 'in-progress',
    },
    {
      id: 'cp-ok',
      type: 'candidate-pair',
      localCandidateId: 'lc1',
      remoteCandidateId: 'rc2',
      nominated: true,
      state: 'succeeded',
    },
    { id: 'lc1', type: 'local-candidate', candidateType: 'host' },
    { id: 'rc1', type: 'remote-candidate', candidateType: 'host' },
    { id: 'rc2', type: 'remote-candidate', candidateType: 'relay', relayProtocol: 'tcp' },
  ])

  assert.deepEqual(selectedIcePathFromStats(byNominated), {
    path: 'relay',
    localType: 'host',
    remoteType: 'relay',
    relayProtocol: 'tcp',
    rttMs: null,
  })
})

test('selectedIcePathFromStats strips private IP addresses, ports, and server URLs', () => {
  const report = statsReport([
    { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' },
    {
      id: 'cp1',
      type: 'candidate-pair',
      localCandidateId: 'lc1',
      remoteCandidateId: 'rc1',
      currentRoundTripTime: 0.021,
    },
    {
      id: 'lc1',
      type: 'local-candidate',
      candidateType: 'relay',
      relayProtocol: 'tls',
      address: '203.0.113.34',
      ip: '203.0.113.34',
      port: 54_321,
      relatedAddress: '198.51.100.7',
      url: 'turns:turn.internal.example:5349',
    },
    {
      id: 'rc1',
      type: 'remote-candidate',
      candidateType: 'host',
      address: '192.0.2.40',
      port: 41_000,
    },
  ])
  const info = selectedIcePathFromStats(report)

  assert.ok(info)
  const serialized = JSON.stringify(info)
  const formatted = formatDesktopRtcIcePath(info)

  for (const sensitive of [
    '203.0.113.34',
    '198.51.100.7',
    '192.0.2.40',
    '54321',
    'turn.internal',
  ]) {
    assert.equal(serialized.includes(sensitive), false)
    assert.equal(formatted.includes(sensitive), false)
  }
  assert.equal(formatted, 'relay/tls (relay -> host) rtt=21ms')
})

test('selectedIcePathFromStats returns null for incomplete stats and handles invalid RTTs', () => {
  assert.equal(selectedIcePathFromStats([]), null)
  assert.equal(
    selectedIcePathFromStats(
      statsReport([
        { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' },
        { id: 'cp1', type: 'candidate-pair', localCandidateId: 'lc1', remoteCandidateId: 'rc1' },
        { id: 'lc1', type: 'local-candidate', candidateType: 'unknown' },
        { id: 'rc1', type: 'remote-candidate', candidateType: 'host' },
      ]),
    ),
    null,
  )

  const negativeRtt = selectedIcePathFromStats(
    statsReport([
      { id: 't1', type: 'transport', selectedCandidatePairId: 'cp1' },
      {
        id: 'cp1',
        type: 'candidate-pair',
        localCandidateId: 'lc1',
        remoteCandidateId: 'rc1',
        currentRoundTripTime: -0.05,
      },
      { id: 'lc1', type: 'local-candidate', candidateType: 'host' },
      { id: 'rc1', type: 'remote-candidate', candidateType: 'host' },
    ]),
  )

  assert.deepEqual(negativeRtt, {
    path: 'direct',
    localType: 'host',
    remoteType: 'host',
    rttMs: null,
  })
  assert.equal(formatDesktopRtcIcePath(negativeRtt), 'direct (host -> host) rtt=n/a')
  assert.equal(sameDesktopRtcIcePath(undefined, negativeRtt), false)
  assert.equal(sameDesktopRtcIcePath(negativeRtt, { ...negativeRtt }), true)
  assert.equal(sameDesktopRtcIcePath(negativeRtt, { ...negativeRtt, rttMs: 5 }), false)
})
