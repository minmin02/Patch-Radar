/// <reference types="node" />
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { analyzeStack, type StackData, type StackEntry } from './stack.ts'

const fx = JSON.parse(readFileSync(new URL('./fixtures/contract-examples.json', import.meta.url), 'utf8'))
const contract: StackData = { advisories: fx.vulns.items, coverage: fx.coverage, relations: fx.relations.items }
const by = (rs: ReturnType<typeof analyzeStack>, tool: string) => rs.find((r) => r.tool === tool)!

const STACK: StackEntry[] = [
  { tool: 'jenkins', version: '2.555.2' },
  { tool: 'k3s', version: 'v1.37.2+k3s1' },
  { tool: 'argocd', version: '3.6.1' },
  { tool: 'kubernetes', version: '1.37.2' },
  { tool: 'sonarqube', version: '26.11.0.134175' },
]

test('계약 예시 그대로: coverage에 없거나 NO_SOURCE인 대상은 UNKNOWN(NO_SOURCE)', () => {
  const rs = analyzeStack(STACK, contract)
  // jenkins 공지는 있지만 coverage 목록에 없다 → NO_SOURCE (계약: 목록에 없는 대상은 UNKNOWN)
  assert.deepEqual(by(rs, 'jenkins').checks.map((c) => [c.verdict, c.reasons]), [['UNKNOWN', ['NO_SOURCE']]])
  assert.equal(by(rs, 'sonarqube').verdict, 'UNKNOWN')

  const k3s = by(rs, 'k3s')
  assert.equal(k3s.verdict, 'UNKNOWN')
  assert.deepEqual(k3s.checks.map((c) => [c.relation, c.subject, c.subjectVersion, c.isFork]), [
    ['direct', 'k3s', 'v1.37.2+k3s1', false],
    ['embeds', 'etcd', '3.7.1', true], // v 접두어가 있어도 같은 릴리스로 본다
    ['embeds', 'kubernetes', '1.37.2', false],
  ])

  const argo = by(rs, 'argocd')
  assert.equal(argo.verdict, 'NOT_AFFECTED') // COVERED + 공지 0건
  assert.deepEqual(argo.compat, [{ target: 'kubernetes', compatible: true }])
  assert.deepEqual(by(rs, 'kubernetes').spread, []) // argocd가 AFFECTED가 아니므로
  assert.ok(rs.every((r) => r.upgrade === null)) // releases 없음
})

test('supports: 범위 밖이면 호환 불가, 적용 행이 없으면 항목 없음', () => {
  const rs = analyzeStack([{ tool: 'argocd', version: '3.6.1' }, { tool: 'kubernetes', version: '1.38.0' }], contract)
  assert.deepEqual(by(rs, 'argocd').compat, [{ target: 'kubernetes', compatible: false }])
  const rs2 = analyzeStack([{ tool: 'argocd', version: '3.7.0' }, { tool: 'kubernetes', version: '1.38.0' }], contract)
  assert.deepEqual(by(rs2, 'argocd').compat, [])
})

// 계약 예시 + 판정이 나오도록 coverage·공지·관계를 덧붙인 시나리오
const covered = ['jenkins', 'k3s', 'etcd', 'containerd', 'kubernetes', 'argocd', 'gitlab']
const extended: StackData = {
  advisories: [
    ...contract.advisories,
    { subject: 'argocd', advisoryId: 'GHSA-test-argo', intervals: [{ conds: [{ op: '>=', version: '3.6.0' }, { op: '<', version: '3.6.2' }], qualifier: { goModuleMajor: 3 }, patched: '3.6.2' }] },
    { subject: 'kubernetes', advisoryId: 'GHSA-test-k8s', intervals: [{ conds: [{ op: '<', version: '1.38.1' }], qualifier: {}, patched: null }] },
    { subject: 'gitlab', advisoryId: 'CVE-test-gl', intervals: [{ conds: [{ op: '>=', version: '19.5.0' }, { op: '<', version: '19.5.8' }], qualifier: { edition: 'ee' }, patched: null }] },
  ],
  coverage: [...contract.coverage.filter((c) => c.subject !== 'argocd'), ...covered.map((subject) => ({ subject, status: 'COVERED' as const }))],
  relations: [
    ...contract.relations,
    { tool: 'k3s', version: '1.37.2+k3s1', relation: 'embeds', target: 'containerd', targetVersion: '2.3.7', isFork: true, mechanism: [], blastRadius: [], note: null },
    { tool: 'k3s', version: '1.37.2+k3s1', relation: 'embeds', target: 'runc', targetVersion: null, isFork: false, mechanism: [], blastRadius: [], note: '추출 실패' },
  ],
  releases: [
    { tool: 'jenkins', version: '2.555.1' }, { tool: 'jenkins', version: '2.568.1' }, { tool: 'jenkins', version: '2.555.3' },
    { tool: 'argocd', version: '3.6.2' }, { tool: 'argocd', version: '3.7.0' },
    { tool: 'kubernetes', version: '1.38.0' }, { tool: 'kubernetes', version: '1.38.1' }, { tool: 'kubernetes', version: null },
    { tool: 'k3s', version: '1.37.3+k3s1' },
    { tool: 'gitlab', version: '19.5.8' },
  ],
}

test('direct AFFECTED와 최소 업그레이드(patched, 가장 작은 NOT_AFFECTED 릴리스)', () => {
  const j = by(analyzeStack(STACK, extended), 'jenkins')
  assert.equal(j.verdict, 'AFFECTED')
  assert.deepEqual(j.upgrade, {
    fixes: [{ subject: 'jenkins', advisoryId: 'GHSA-g28p-6mcc-v4rv', minFixed: '2.555.3' }],
    candidate: '2.555.3', skipped: [],
  })
})

test('embeds: NO_RANGE 공지는 NO_RANGE_DATA, 구성요소 버전 null은 RELATION_UNKNOWN, 기록 없는 릴리스 후보는 고르지 않음', () => {
  const k3s = by(analyzeStack(STACK, extended), 'k3s')
  const pick = (s: string) => k3s.checks.find((c) => c.subject === s)!
  assert.deepEqual(pick('etcd').verdict, 'NOT_AFFECTED')
  assert.deepEqual([pick('containerd').verdict, pick('containerd').reasons], ['UNKNOWN', ['NO_RANGE_DATA']])
  assert.deepEqual([pick('runc').reasons, pick('runc').note], [['RELATION_UNKNOWN'], '추출 실패'])
  // 내장 kubernetes 1.37.2가 GHSA-test-k8s(< 1.38.1)에 걸린다 → k3s도 AFFECTED
  assert.deepEqual([pick('kubernetes').relation, pick('kubernetes').verdict], ['embeds', 'AFFECTED'])
  assert.equal(k3s.verdict, 'AFFECTED')
  assert.deepEqual(k3s.upgrade?.fixes, [{ subject: 'kubernetes', advisoryId: 'GHSA-test-k8s', minFixed: '1.38.1' }])
  // 1.37.3+k3s1은 embeds 기록이 없다 → 구성요소마다 RELATION_UNKNOWN, 후보 아님
  assert.deepEqual(k3s.upgrade?.candidate, null)
  assert.deepEqual(k3s.upgrade?.skipped, [{ version: '1.37.3+k3s1', reasons: ['RELATION_UNKNOWN'], incompatibleWith: [] }])
})

test('integrates: from이 AFFECTED면 to에 영향 확장 표시', () => {
  const rs = analyzeStack(STACK, extended)
  assert.equal(by(rs, 'argocd').verdict, 'AFFECTED')
  assert.deepEqual(by(rs, 'kubernetes').spread, [{ from: 'argocd', mechanism: ['cluster_credential'], blastRadius: ['credential_share'], note: '관리 대상 클러스터 자격증명 보유' }])
  assert.equal(by(rs, 'argocd').upgrade?.candidate, '3.6.2')
})

test('최소 업그레이드: supports 제약을 깨는 후보는 건너뛴다, 상한 없는 구간은 계열 수정 없음', () => {
  const k8s = by(analyzeStack(STACK, extended), 'kubernetes')
  assert.deepEqual(k8s.upgrade, {
    fixes: [{ subject: 'kubernetes', advisoryId: 'GHSA-test-k8s', minFixed: '1.38.1' }],
    candidate: null, // 1.38.0은 AFFECTED, 1.38.1은 argocd 3.6 지원 범위(< 1.38.0) 밖
    skipped: [{ version: '1.38.1', reasons: [], incompatibleWith: ['argocd'] }],
  })
})

test('gitlab 에디션: 미입력은 MISSING_EDITION, 후보 판정에 사용자 에디션을 이어 붙인다', () => {
  const unknown = by(analyzeStack([{ tool: 'gitlab', version: '19.5.7' }], extended), 'gitlab')
  assert.deepEqual(unknown.checks[0].reasons, ['MISSING_EDITION'])
  const ee = by(analyzeStack([{ tool: 'gitlab', version: '19.5.7-ee' }], extended), 'gitlab')
  assert.equal(ee.verdict, 'AFFECTED')
  assert.deepEqual(ee.upgrade?.fixes[0].minFixed, '19.5.8')
  assert.equal(ee.upgrade?.candidate, '19.5.8')
})
