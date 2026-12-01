import assert from 'node:assert/strict'
import test from 'node:test'
import type { StackResult } from './engine/stack.ts'
import { isWaking, monitor, parseSnapshot, parseStackRows, retryWaking, stackFile, toEngineStack } from './monitor.ts'

test('gitlab 에디션은 버전 끝에 붙이고, 이미 있으면 두 번 붙이지 않는다', () => {
  assert.deepEqual(toEngineStack([
    { subject: 'gitlab', version: ' 19.5.7 ', edition: 'ee' },
    { subject: 'gitlab', version: '19.5.7-ce', edition: 'ee' },
    { subject: 'argocd', version: '3.6.1', edition: 'ee' },
    { subject: 'k3s', version: '  ' },
  ]), [
    { tool: 'gitlab', version: '19.5.7-ee' },
    { tool: 'gitlab', version: '19.5.7-ce' },
    { tool: 'argocd', version: '3.6.1' },
  ])
})

test('스택 파일: 왕복하고, 형식이 틀린 항목은 버린다', () => {
  const rows = [{ subject: 'gitlab', version: '19.5.7', edition: 'ee' as const }, { subject: 'etcd', version: '3.7.1' }]
  assert.deepEqual(parseStackRows(JSON.parse(stackFile(rows))), rows)
  assert.deepEqual(parseStackRows([{ subject: 'Bad Id', version: '1' }, { subject: 'k3s', version: 1 }, null, { subject: 'k3s', version: '1.0', edition: 'x' }]),
    [{ subject: 'k3s', version: '1.0' }])
  assert.equal(parseStackRows({}), null)
  assert.equal(parseStackRows(null), null)
})

const res = (tool: string, verdict: StackResult['verdict'], ids: string[]): StackResult => ({
  tool, version: '1.0.0', verdict, compat: [], spread: [], upgrade: null,
  checks: ids.map((id) => ({ relation: 'direct', subject: tool, subjectVersion: '1.0.0', advisoryId: id, verdict: 'AFFECTED', reasons: [], isFork: false, note: null })),
})

test('모니터링: 새로 영향받는 항목, 경과 일수, 요약', () => {
  const sev = (_s: string, id: string) => (id === 'GHSA-a' ? 'critical' : id === 'GHSA-b' ? 'high' : null)
  const first = monitor([res('argocd', 'AFFECTED', ['GHSA-a']), res('k3s', 'NOT_AFFECTED', [])], sev, null, new Date('2026-11-01T00:00:00Z'))
  assert.deepEqual(first.newlyAffected, [])
  assert.equal(first.prevAt, null)

  const snap = parseSnapshot(JSON.parse(JSON.stringify(first.next)))!
  const second = monitor([res('argocd', 'AFFECTED', ['GHSA-a', 'GHSA-b']), res('k3s', 'AFFECTED', ['GHSA-c'])], sev, snap, new Date('2026-11-11T12:00:00Z'))
  assert.equal(second.prevAt, '2026-11-01T00:00:00.000Z')
  assert.deepEqual(second.newlyAffected.map((i) => i.advisoryId), ['GHSA-b', 'GHSA-c'])
  assert.deepEqual(second.newlyAffectedTools, ['k3s'])
  assert.deepEqual(second.openSevere.map((i) => [i.advisoryId, i.days]), [['GHSA-a', 10], ['GHSA-b', 0]])
  assert.deepEqual(second.summary.tools, { AFFECTED: 2, NOT_AFFECTED: 0, UNKNOWN: 0 })
  assert.deepEqual(second.summary.advisories, { critical: 1, high: 1, medium: 0, low: 0, unknown: 1 })
  // 해결된 공지는 다음 스냅샷에서 빠진다
  const third = monitor([res('argocd', 'NOT_AFFECTED', [])], sev, second.next, new Date('2026-11-12T00:00:00Z'))
  assert.deepEqual(third.next.items, [])
  assert.equal(parseSnapshot({ at: 1 }), null)
})

test('깨우기 판정: 네트워크 오류와 본문 없는 프록시 오류만', () => {
  assert.equal(isWaking(new TypeError('Failed to fetch')), true)
  assert.equal(isWaking({ status: 502 }), true)
  assert.equal(isWaking({ status: 503, code: 'LLM_NOT_CONFIGURED' }), false)
  assert.equal(isWaking({ status: 502, code: 'LLM_FAILED' }), false)
  assert.equal(isWaking({ status: 404 }), false)
})

test('retryWaking: 깨어날 때까지 재시도, 다른 오류는 즉시, 횟수 초과면 던진다', async () => {
  const sleep = async () => {}
  let n = 0, waking = 0
  assert.equal(await retryWaking(async () => { if (++n < 3) throw { status: 503 }; return 'ok' }, () => waking++, { sleep }), 'ok')
  assert.equal(waking, 2)
  n = 0
  await assert.rejects(retryWaking(async () => { n++; throw { status: 400 } }, () => {}, { sleep }))
  assert.equal(n, 1)
  n = 0
  await assert.rejects(retryWaking(async () => { n++; throw new TypeError('x') }, () => {}, { sleep, tries: 4 }))
  assert.equal(n, 4)
})
