/// <reference types="node" />
// contracts/domain.md "보고서" 예시 1~5(가상 스택·가상 공지)를 벡터로 둔다.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { analyzeStack, type StackData, type StackEntry } from './stack.ts'
import {
  buildReport, classify, diffSnapshots, esc, nextSnapshots, reportFileName, snapshotOf, toMarkdown,
  type ReportAdvisory, type ReportRelation,
} from './report.ts'

const STACK: StackEntry[] = [
  { tool: 'argocd', version: '3.6.0' }, { tool: 'gitlab', version: '19.5.0-ee' }, { tool: 'jenkins', version: '2.555.1' },
  { tool: 'k3s', version: '1.34.1+k3s1' }, { tool: 'harbor', version: '2.14.0' },
]
const iv = (conds: [string, string][], patched: string | null = null) =>
  ({ conds: conds.map(([op, version]) => ({ op: op as '<', version })), qualifier: {}, patched })
const adv = (subject: string, advisoryId: string, cwes: string[], summary: string, severity: ReportAdvisory['severity'], intervals: ReportAdvisory['intervals'], publishedAt = '2026-11-01T00:00:00Z'): ReportAdvisory =>
  ({ subject, advisoryId, cwes, summary, severity, intervals, publishedAt, url: `https://example.test/${advisoryId}` })

const ADVS: ReportAdvisory[] = [
  adv('argocd', 'GHSA-aaaa-aaaa-aaaa', ['CWE-78'], 'repo-server command injection via crafted plugin config', 'high', [iv([['>=', '3.6.0'], ['<', '3.6.2']], '3.6.2')]),
  adv('gitlab', 'CVE-2026-0001', [], 'Improper authorization allows a guest user to push to protected branches', 'medium', [iv([['>=', '19.5.0'], ['<', '19.5.2']])]),
  adv('jenkins', 'GHSA-bbbb-bbbb-bbbb', ['CWE-22'], 'Arbitrary file read through the CLI', 'critical', [iv([['>=', '2.555.0'], ['<=', '2.555.4']])]),
  adv('harbor', 'GHSA-cccc-cccc-cccc', ['CWE-863'], 'Robot account <b>scope</b> [check]\nmissing', 'high', [iv([['<', '2.15.0']])]),
  adv('containerd', 'GHSA-dddd-dddd-dddd', [], 'Denial of service via crafted image manifest', 'low', [iv([['<', '2.1.5']], '2.1.5')]),
]
const integ = (tool: string, target: string, mechanism: string[], blastRadius: string[], sourceUrls: string[]): ReportRelation =>
  ({ tool, version: '*', relation: 'integrates', target, targetVersion: null, isFork: false, mechanism, blastRadius, note: null, sourceUrls })
// relation-svc 시드의 integrates 행(스택 밖 대상 포함)
const RELS: ReportRelation[] = [
  { tool: 'k3s', version: '1.34.1+k3s1', relation: 'embeds', target: 'containerd', targetVersion: '2.1.4', isFork: true, mechanism: [], blastRadius: [], note: null },
  integ('jenkins', 'gitlab', ['api_token', 'webhook', 'oidc_idp'], ['credential_share', 'network_path', 'idp_trust'], ['https://docs.gitlab.com/integration/jenkins/']),
  integ('jenkins', 'kubernetes', ['cluster_credential'], ['credential_share'], []),
  integ('jenkins', 'k3s', ['cluster_credential'], ['credential_share'], ['https://plugins.jenkins.io/kubernetes/']),
  integ('argocd', 'gitlab', ['repo_credential', 'oidc_idp'], ['credential_share', 'supply_chain', 'idp_trust'],
    ['https://argo-cd.readthedocs.io/en/stable/user-guide/private-repositories/', 'https://argo-cd.readthedocs.io/en/stable/operator-manual/user-management/']),
  integ('argocd', 'gitea', ['repo_credential'], ['supply_chain'], []),
  integ('argocd', 'harbor', ['registry_pull'], ['supply_chain'], []),
  integ('argocd', 'k3s', ['cluster_credential'], ['credential_share'], []),
  integ('k3s', 'harbor', ['registry_pull'], ['credential_share', 'supply_chain'], []),
  integ('sonarqube', 'gitlab', ['api_token', 'oidc_idp'], ['credential_share', 'idp_trust'], []),
  integ('harbor', 'gitlab', ['oidc_idp'], ['idp_trust'], []),
]
const covered = ['argocd', 'gitlab', 'jenkins', 'k3s', 'harbor', 'containerd']
const DATA: StackData = {
  advisories: ADVS, relations: RELS,
  coverage: covered.map((subject) => ({ subject, status: 'COVERED' as const })),
  releases: [
    { tool: 'argocd', version: '3.6.2' }, { tool: 'jenkins', version: '2.555.4' }, { tool: 'jenkins', version: '2.568.1' },
    { tool: 'harbor', version: '2.14.1' }, { tool: 'gitlab', version: '19.4.0' },
  ],
}
const results = analyzeStack(STACK, DATA)
const report = buildReport({ results, advisories: ADVS, relations: RELS, releases: DATA.releases, generatedAt: '2026-12-01T03:20:00Z', dataAsOf: '2026-12-01T03:15:00Z' }, null)
const pathsFrom = (from: string) => report.paths.filter((p) => p.from === from).map((p) => `${p.to}|${p.direction}|${p.mechanism}`).sort()
const path = (from: string, to: string, mechanism: string) => report.paths.find((p) => p.from === from && p.to === to && p.mechanism === mechanism)!

test('분류: CWE 우선, 없으면 summary 키워드(단어 경계), 여러 개면 우선순위, 없으면 other', () => {
  assert.equal(classify(['CWE-78'], 'xss'), 'rce')
  assert.equal(classify(['CWE-200'], 'Improper authorization allows a guest'), 'authz_bypass') // 표에 없는 CWE는 무시
  assert.equal(classify(undefined, 'API token leaked in logs'), 'credential_exposure')
  assert.equal(classify([], 'token refresh race'), 'other') // 두 묶음이 함께 있어야 함
  assert.equal(classify(['CWE-79', 'CWE-918'], ''), 'ssrf')
  assert.equal(classify([], 'windows dos device names'), 'dos')
  assert.equal(classify([], 'undos the change'), 'other')
  assert.equal(classify([], 'Unsafe deserialization leads to crash'), 'rce')
})

test('예시 1: argocd rce → holder 경로 4개, repo_credential 문장과 근거', () => {
  assert.deepEqual(pathsFrom('argocd'), ['gitlab|holder|oidc_idp', 'gitlab|holder|repo_credential', 'harbor|holder|registry_pull', 'k3s|holder|cluster_credential'])
  const p = path('argocd', 'gitlab', 'repo_credential')
  assert.deepEqual(p.steps, [
    'ArgoCD 3.6.0의 GHSA-aaaa-aaaa-aaaa(원격 명령 실행) 공지가 AFFECTED',
    'ArgoCD가 보관한 GitLab 저장소 자격증명이 노출될 수 있음',
    '그 자격증명에 쓰기 권한이 있으면 GitLab 저장소(매니페스트·차트) 변조 가능',
    '변조된 내용이 ArgoCD의 GitOps 동기화로 클러스터에 배포될 수 있음',
  ])
  assert.deepEqual(p.evidence, ['https://example.test/GHSA-aaaa-aaaa-aaaa', 'https://argo-cd.readthedocs.io/en/stable/user-guide/private-repositories/', 'https://argo-cd.readthedocs.io/en/stable/operator-manual/user-management/'])
  assert.equal(p.more, 0)
})

test('예시 2: gitlab authz_bypass(키워드) → provider 경로 5개, api_token provider는 없음', () => {
  assert.deepEqual(pathsFrom('gitlab'), ['argocd|provider|oidc_idp', 'argocd|provider|repo_credential', 'harbor|provider|oidc_idp', 'jenkins|provider|oidc_idp', 'jenkins|provider|webhook'])
  assert.deepEqual(path('gitlab', 'argocd', 'repo_credential').steps, [
    'GitLab 19.5.0-ee의 CVE-2026-0001(인가 우회) 공지가 AFFECTED',
    'GitLab 저장소 내용(매니페스트·차트) 변조 가능',
    'ArgoCD가 변조된 저장소를 동기화해 클러스터에 배포할 수 있음(GitOps 오염)',
  ])
  assert.equal(path('gitlab', 'jenkins', 'oidc_idp').steps[2], 'GitLab을 IdP로 쓰는 Jenkins LTS에 위조된 신원으로 로그인 가능(SSO 신뢰)')
})

test('예시 3: jenkins file_read → holder 경로 3개(webhook holder 없음)', () => {
  assert.deepEqual(pathsFrom('jenkins'), ['gitlab|holder|api_token', 'gitlab|holder|oidc_idp', 'k3s|holder|cluster_credential'])
  assert.deepEqual(path('jenkins', 'k3s', 'cluster_credential').steps, [
    'Jenkins LTS 2.555.1의 GHSA-bbbb-bbbb-bbbb(파일 읽기) 공지가 AFFECTED',
    'Jenkins LTS가 가진 k3s 클러스터 자격증명이 노출될 수 있음',
    '자격증명 권한 범위에서 워크로드 생성·Secret 조회 가능(클러스터 장악으로 이어질 수 있음)',
  ])
})

test('예시 4: harbor authz_bypass → provider registry_pull 2개, holder oidc_idp는 취득 아님', () => {
  assert.deepEqual(pathsFrom('harbor'), ['argocd|provider|registry_pull', 'k3s|provider|registry_pull'])
  assert.deepEqual(path('harbor', 'k3s', 'registry_pull').steps, [
    'Harbor 2.14.0의 GHSA-cccc-cccc-cccc(인가 우회) 공지가 AFFECTED',
    'Harbor의 이미지·차트를 교체할 수 있음',
    'k3s가 교체된 이미지·차트를 pull해 실행·배포할 수 있음',
  ])
})

test('예시 5: k3s 내장 containerd dos → 경로 없음, 상세와 우선 조치에만', () => {
  assert.deepEqual(pathsFrom('k3s'), [])
  const k3s = report.tools.find((t) => t.tool === 'k3s')!
  assert.deepEqual(k3s.items.map((i) => [i.subject, i.relation, i.impact, i.route, i.checks]), [[
    'containerd', 'embeds', 'dos',
    'k3s 1.34.1+k3s1에 내장된 containerd 2.1.4 (포크 빌드, upstream 기준 판정이라 백포트로 실제 영향이 다를 수 있음)',
    ['같은 계열 수정 버전 2.1.5', '외부 노출 여부와 재시작 감시'],
  ]])
  assert.ok(report.actions.some((a) => a.tool === 'k3s'))
})

test('우선 조치: verified 같은 계열, 지원 종료 추정 다음 계열, 공지 기준, 목표 없음 사유, 정렬', () => {
  const by = (t: string) => report.actions.find((a) => a.tool === t)!
  assert.deepEqual(report.actions.map((a) => a.tool), ['jenkins', 'argocd', 'harbor', 'gitlab', 'k3s'])
  assert.deepEqual(by('argocd'), { tool: 'argocd', current: '3.6.0', target: '3.6.2', basis: 'verified', series: 'same', resolves: 1, total: 1, eolSuspected: false, reason: null, reasonCodes: [], blockedBy: [] })
  assert.deepEqual([by('jenkins').target, by('jenkins').series, by('jenkins').eolSuspected], ['2.568.1', 'next', true])
  assert.deepEqual([by('gitlab').target, by('gitlab').basis, by('gitlab').series], ['19.5.2-ee', 'advisory_only', 'same'])
  assert.deepEqual([by('harbor').target, by('harbor').reason, by('harbor').resolves], [null, 'CANDIDATES_AFFECTED', 0])
  assert.deepEqual([by('k3s').target, by('k3s').reason], [null, 'NO_NEWER_RELEASE'])
  const noRel = buildReport({ results: analyzeStack(STACK, { ...DATA, releases: undefined }), advisories: ADVS, relations: RELS, releases: undefined, generatedAt: '', dataAsOf: '' }, null)
  assert.equal(noRel.actions.find((a) => a.tool === 'harbor')!.reason, 'NO_RELEASE_DATA')
})

test('스냅샷: [previous, last] 유지, 같으면 저장하지 않고 이전 diff, 차집합', () => {
  const s1 = snapshotOf(results, '2026-12-01T00:00:00Z', 'x')
  assert.deepEqual(nextSnapshots([], s1), { store: [s1], diff: null })
  assert.deepEqual(nextSnapshots([s1], { ...s1, analyzedAt: 'later' }), { store: [s1], diff: null })
  const s2 = snapshotOf(analyzeStack(STACK.filter((e) => e.tool !== 'harbor').map((e) => (e.tool === 'argocd' ? { ...e, version: '3.6.2' } : e)), DATA), 't2', 'x')
  const n = nextSnapshots([s1], s2)
  assert.deepEqual(n.store, [s1, s2])
  assert.deepEqual(n.diff, diffSnapshots(s1, s2))
  assert.deepEqual(n.diff!.removed, ['harbor'])
  assert.deepEqual(n.diff!.resolved, [{ tool: 'argocd', key: 'argocd:GHSA-aaaa-aaaa-aaaa' }, { tool: 'harbor', key: 'harbor:GHSA-cccc-cccc-cccc' }])
  assert.deepEqual(nextSnapshots([s1, s2], { ...s2, analyzedAt: 't3' }), { store: [s1, s2], diff: diffSnapshots(s1, s2) })
})

test('Markdown: 머리 경고, 섹션 순서, 외부 텍스트 이스케이프, LLM 설명 없음, 파일명에 버전 없음', () => {
  const md = toMarkdown(report)
  assert.ok(md.startsWith('# Patch Radar 스택 분석 보고서\n\n> ⚠️ 이 파일에는 사용 중인 도구와 버전'))
  const order = ['## 요약', '## 1. 우선 조치', '## 2. 오염 경로', '## 3. 도구별 상세', '## 4. 판정 불가', '## 5. 지난 분석 대비 변화']
  assert.deepEqual(order.map((h) => md.indexOf(h)), order.map((h) => md.indexOf(h)).sort((a, b) => a - b))
  assert.ok(md.includes('- **ArgoCD 3.6.0 → 3.6.2** (같은 계열, 1건 해결)'))
  assert.ok(md.includes('- **Jenkins LTS 2.555.1 → 2.568.1** (다음 계열, 1건 해결, 이 계열에 수정판 없음: 지원 종료 추정)'))
  assert.ok(md.includes('- **Harbor 2.14.0**: 목표 없음 — 목록의 새 릴리스도 모두 영향'))
  assert.ok(md.includes('### ArgoCD → GitLab (repo_credential, 확정 아님)'))
  assert.ok(md.includes('Robot account \\<b\\>scope\\</b\\> \\[check\\] missing'))
  assert.ok(!md.includes('<b>'))
  assert.ok(md.endsWith('## 5. 지난 분석 대비 변화\n비교할 지난 분석 없음\n'))
  assert.equal(esc('a`b\nc|d'), 'a\\`b c\\|d')
  assert.equal(reportFileName(new Date(2026, 11, 1)), 'patch-radar-report-20261201.md')
})

test('Markdown: javascript: URL은 넣지 않는다', () => {
  const bad = ADVS.map((a) => (a.subject === 'argocd' ? { ...a, url: 'javascript:alert(1)' } : a))
  const md = toMarkdown(buildReport({ results, advisories: bad, relations: RELS, releases: DATA.releases, generatedAt: '', dataAsOf: '' }, null))
  assert.ok(!md.includes('javascript:'))
})
