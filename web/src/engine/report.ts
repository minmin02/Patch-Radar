// 스택 분석 보고서(contracts/domain.md "보고서", ADR-010). analyzeStack 결과를 규칙으로 정리하는 순수 함수만 둔다.
// 스택·보고서는 브라우저 밖으로 나가지 않는다(ADR-007). LLM 설명은 넣지 않는다.
import { compare as compareV, minFixed, parseVersion, type Interval, type Reason, type Verdict } from './version.ts'
import type { Check, Relation, StackData, StackResult } from './stack.ts'

export type Severity = 'critical' | 'high' | 'medium' | 'low' | null
export type ImpactType = 'rce' | 'credential_exposure' | 'authz_bypass' | 'file_read' | 'ssrf' | 'xss' | 'dos' | 'other'
export type UpgradeReason = 'UNPARSABLE' | 'NO_RELEASE_DATA' | 'NO_NEWER_RELEASE' | 'CANDIDATES_INCOMPATIBLE' | 'CANDIDATES_UNKNOWN' | 'CANDIDATES_AFFECTED'

// vuln-api Advisory(보고서에 쓰는 필드). cwes가 없는 응답(0.1.x)은 빈 배열로 본다.
export interface ReportAdvisory {
  subject: string; advisoryId: string; summary: string; severity: Severity; url: string; publishedAt: string
  intervals: Interval[]; cwes?: string[]
}
export type ReportRelation = Relation & { sourceUrls?: string[] }
export interface ReportInput {
  results: StackResult[]
  advisories: ReportAdvisory[]
  relations: ReportRelation[]
  releases: StackData['releases']
  generatedAt: string
  dataAsOf: string
}

export interface Action {
  tool: string; current: string; target: string | null
  basis: 'verified' | 'advisory_only'; series: 'same' | 'next'
  resolves: number; total: number; eolSuspected: boolean
  reason: UpgradeReason | null; reasonCodes: Reason[] // CANDIDATES_UNKNOWN일 때 사유 코드
  blockedBy: string[]
}
export interface Path {
  from: string; to: string; direction: 'holder' | 'provider'; mechanism: string; impact: ImpactType
  advisory: { subject: string; advisoryId: string; severity: Severity; url: string }
  more: number; steps: string[]; evidence: string[]
}
export interface Item {
  subject: string; relation: 'direct' | 'embeds'; advisoryId: string; summary: string; severity: Severity
  impact: ImpactType; verdict: Verdict; isFork: boolean; route: string; checks: string[]; minFixed: string | null; url: string
}
export interface ToolDetail { tool: string; version: string; verdict: Verdict; items: Item[]; notAffected: number; unknown: number }
export interface UnknownItem { tool: string; subject: string; reason: Reason; advisoryIds: string[] }
export interface ToolSnap { version: string; verdict: Verdict; affected: string[]; unknown: number }
export interface Snapshot { analyzedAt: string; dataAsOf: string; tools: Record<string, ToolSnap> }
export interface Diff {
  added: string[]; removed: string[]
  versionChanged: { tool: string; from: string; to: string }[]
  verdictChanged: { tool: string; from: Verdict; to: Verdict }[]
  newAffected: { tool: string; key: string }[]
  resolved: { tool: string; key: string }[]
  unknownChanged: { tool: string; from: number; to: number }[]
}
export interface Report {
  generatedAt: string; dataAsOf: string
  actions: Action[]; paths: Path[]; tools: ToolDetail[]; unknowns: UnknownItem[]; diff: Diff | null
}

// ---- 문구 ----

export const TOOL_NAME: Record<string, string> = {
  gitlab: 'GitLab', gitea: 'Gitea', jenkins: 'Jenkins LTS', sonarqube: 'SonarQube', harbor: 'Harbor',
  argocd: 'ArgoCD', 'dependency-track': 'Dependency-Track', k3s: 'k3s', kubernetes: 'Kubernetes',
}
export const toolName = (t: string) => TOOL_NAME[t] ?? t
// 조사 선택: 받침 있는 이름만 등록(GitLab=랩, Dependency-Track=트랙). 나머지는 받침 없음.
const BATCHIM = new Set(['gitlab', 'dependency-track'])
const iga = (t: string) => toolName(t) + (BATCHIM.has(t) ? '이' : '가')
const eulreul = (t: string) => toolName(t) + (BATCHIM.has(t) ? '을' : '를')

// rce~ssrf는 계약 문구. xss·dos·other는 경로를 만들지 않아 계약에 이름이 없으므로 화면용으로 둔다.
export const IMPACT_KO: Record<ImpactType, string> = {
  rce: '원격 명령 실행', credential_exposure: '자격증명 노출', authz_bypass: '인가 우회', file_read: '파일 읽기',
  ssrf: 'SSRF', xss: 'XSS', dos: '서비스 거부', other: '기타',
}
export const VERDICT_KO: Record<Verdict, string> = { AFFECTED: '영향 있음', NOT_AFFECTED: '영향 없음', UNKNOWN: '판정 불가' }
// domain.md "판정 불가 (④)" 문구
export const REASON_KO: Record<Reason, string> = {
  NO_SOURCE: '이 대상의 취약점 소스가 없음',
  NO_RANGE_DATA: '공지에 영향 범위가 없거나 해석할 수 없음',
  UNPARSABLE: '버전을 해석할 수 없음',
  PARTIAL_VERSION: '버전이 부분 값이라 범위 경계에 걸침(전체 버전 입력 필요)',
  MISSING_EDITION: '에디션(ee/ce) 입력 필요',
  PATCH_GAP: '범위 상한과 수정 버전 사이',
  TRACK_MISMATCH: '지원하지 않는 트랙',
  RELATION_UNKNOWN: '이 버전의 내장 구성요소를 모름',
}
export const UPGRADE_REASON_KO: Record<UpgradeReason, string> = {
  UNPARSABLE: '버전을 해석할 수 없음',
  NO_RELEASE_DATA: '릴리스 목록을 불러오지 못함',
  NO_NEWER_RELEASE: '목록에 더 새 릴리스 없음',
  CANDIDATES_INCOMPATIBLE: '스택의 다른 도구와 호환되는 수정 버전 없음',
  CANDIDATES_UNKNOWN: '새 릴리스가 판정 불가',
  CANDIDATES_AFFECTED: '목록의 새 릴리스도 모두 영향',
}
const CHECK_KO: Record<ImpactType, string> = {
  rce: '공지에 적힌 기능·엔드포인트가 켜져 있는지, 외부에서 접근 가능한지',
  credential_exposure: '노출됐을 수 있는 자격증명 교체(rotate)',
  authz_bypass: '익명·저권한 계정 접근 허용 여부',
  file_read: '프로세스가 읽을 수 있는 경로에 자격증명 파일이 있는지',
  ssrf: '내부망으로 나가는 요청 제한 여부',
  xss: '관리자가 신뢰하지 않는 콘텐츠를 보는 화면이 있는지',
  dos: '외부 노출 여부와 재시작 감시',
  other: '공지 원문 확인',
}
export const UPGRADE_NOTE = {
  advisoryOnly: '공지 기준(릴리스 목록에서 확인 못 함)',
  eol: '이 계열에 수정판 없음(지원 종료 추정)',
  tentative: '확정 아님(연동 설정에 따라 다름)',
}

// ---- (a) 영향 유형 분류 ----

const PRIORITY: ImpactType[] = ['rce', 'credential_exposure', 'authz_bypass', 'file_read', 'ssrf', 'xss', 'dos']
const CWE: Record<string, ImpactType> = {}
const cweTable: [ImpactType, number[]][] = [
  ['rce', [77, 78, 88, 94, 95, 502, 917, 1336]],
  ['credential_exposure', [256, 312, 522, 532, 798]],
  ['authz_bypass', [269, 284, 285, 287, 288, 290, 306, 639, 862, 863, 1390]],
  ['file_read', [22, 23, 36, 59, 73, 552]],
  ['ssrf', [918]],
  ['xss', [79, 80, 87]],
  ['dos', [400, 674, 770, 789, 835, 1333]],
]
for (const [t, ns] of cweTable) for (const n of ns) CWE[`CWE-${n}`] = t

// 키워드는 앞쪽 단어 경계(\b)에서 시작해야 맞는다(접두어 키워드 deserializ·expos 등이 있어 뒤쪽은 표에 적힌 곳만)
const KEYWORDS: [ImpactType, (s: string) => boolean][] = [
  ['rce', (s) => /\b(remote code execution|code execution|command (injection|execution)|arbitrary (code|command)|deserializ|template injection|rce\b)/.test(s)],
  ['credential_exposure', (s) => /\b(credential|secret|token|password|api key|private key)/.test(s) && /\b(leak|expos|disclos|plain ?text|logged|retriev)/.test(s)],
  ['authz_bypass', (s) => /\b(bypass|privilege escalation|unauthori[sz]ed|unauthenticated|improper (access control|authori[sz]ation)|missing authori[sz]ation|impersonat)/.test(s)],
  ['file_read', (s) => /\b(path traversal|directory traversal|(arbitrary|local) file (read|inclusion|disclosure)|read arbitrary files|symlink)/.test(s)],
  ['ssrf', (s) => /\b(ssrf|server-side request forgery)/.test(s)],
  ['xss', (s) => /\b(xss|cross-site scripting|html injection)/.test(s)],
  ['dos', (s) => /\b(denial of service|dos\b|redos|resource exhaustion|memory exhaustion|infinite loop|panic|crash)/.test(s)],
]

export function classify(cwes: string[] | undefined, summary: string): ImpactType {
  let found = new Set((cwes ?? []).map((c) => CWE[c]).filter(Boolean))
  if (found.size === 0) {
    const s = (summary ?? '').toLowerCase()
    found = new Set(KEYWORDS.filter(([, f]) => f(s)).map(([t]) => t))
  }
  return PRIORITY.find((t) => found.has(t)) ?? 'other'
}

// ---- 공통 ----

const SEV_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 }
const sevRank = (s: Severity) => (s ? SEV_RANK[s] ?? 0 : 0)
/** 심각도 높은 순 → publishedAt 최신순 */
const bySeverity = (a: { severity: Severity; publishedAt: string }, b: { severity: Severity; publishedAt: string }) =>
  sevRank(b.severity) - sevRank(a.severity) || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? '')

type Lookup = (subject: string, id: string) => ReportAdvisory | undefined
const affectedOf = (r: StackResult) => r.checks.filter((c) => c.verdict === 'AFFECTED' && c.advisoryId)

function seriesOf(tool: string, version: string): string | null {
  const v = parseVersion(tool, version)
  if (!v) return null
  if (tool === 'jenkins' && v.ncomp === 2) return `weekly:${v.release.join('.')}` // weekly는 버전 전체가 계열(항상 next)
  return v.release.slice(0, 2).join('.')
}
const sameSeries = (tool: string, a: string, b: string) => {
  const x = seriesOf(tool, a)
  return x !== null && !x.startsWith('weekly:') && x === seriesOf(tool, b)
}

// ---- (c) 우선 조치 ----

function actionFor(r: StackResult, adv: Lookup, releases: StackData['releases']): Action | null {
  const A = affectedOf(r)
  if (A.length === 0) return null
  const fixes = A.map((c) => {
    const a = adv(c.subject, c.advisoryId!)
    return a && c.subjectVersion ? minFixed(c.subject, c.subjectVersion, a.intervals) ?? null : null
  })
  const user = parseVersion(r.tool, r.version)
  const edition = user?.edition ? `-${user.edition}` : ''
  const eolSuspected = fixes.some((f) => f === null)
  const blockedBy = [...new Set((r.upgrade?.skipped ?? []).flatMap((s) => s.incompatibleWith))]
  const base = { tool: r.tool, current: r.version, total: A.length, eolSuspected, blockedBy, reasonCodes: [] as Reason[] }

  const cand = r.upgrade?.candidate ?? null
  const verified = cand && { ...base, target: cand + edition, basis: 'verified' as const, series: sameSeries(r.tool, r.version, cand) ? 'same' as const : 'next' as const, resolves: A.length, reason: null }
  if (verified && verified.series === 'same') return verified
  // 공지 기준 목표: 모든 공지의 minFixed가 현재 계열이면 그 최댓값
  if (!eolSuspected && fixes.every((f) => sameSeries(r.tool, r.version, f!))) {
    const max = fixes.map((f) => ({ f: f!, v: parseVersion(r.tool, f!)! }))
      .reduce((a, b) => (compareV(b.v, a.v) > 0 ? b : a)).f
    return { ...base, target: max + edition, basis: 'advisory_only', series: 'same', resolves: A.length, reason: null }
  }
  if (verified) return verified

  let reason: UpgradeReason
  let reasonCodes: Reason[] = []
  const skipped = r.upgrade?.skipped ?? []
  if (!user) reason = 'UNPARSABLE'
  else if (!releases) reason = 'NO_RELEASE_DATA'
  else if (!releases.some((x) => x.tool === r.tool && x.version && (() => { const v = parseVersion(r.tool, x.version); return !!v && compareV(v, user) > 0 })())) reason = 'NO_NEWER_RELEASE'
  else if (skipped.some((s) => s.incompatibleWith.length > 0)) reason = 'CANDIDATES_INCOMPATIBLE'
  else if (skipped.length > 0) { reason = 'CANDIDATES_UNKNOWN'; reasonCodes = [...new Set(skipped.flatMap((s) => s.reasons))] }
  else reason = 'CANDIDATES_AFFECTED'
  return { ...base, target: null, basis: 'verified', series: 'same', resolves: 0, reason, reasonCodes }
}

// ---- (b) 오염 경로 ----

const ACQUIRE: ImpactType[] = ['rce', 'file_read', 'credential_exposure']
const MANIPULATE: ImpactType[] = ['rce', 'authz_bypass']
type Rule = { on: ImpactType[]; steps: (f: string, t: string, br: string[]) => string[] }
const HOLDER: Record<string, Rule> = {
  repo_credential: { on: ACQUIRE, steps: (f, t, br) => [
    `${iga(f)} 보관한 ${toolName(t)} 저장소 자격증명이 노출될 수 있음`,
    `그 자격증명에 쓰기 권한이 있으면 ${toolName(t)} 저장소(매니페스트·차트) 변조 가능`,
    ...(br.includes('supply_chain') ? [`변조된 내용이 ${toolName(f)}의 GitOps 동기화로 클러스터에 배포될 수 있음`] : []),
  ] },
  api_token: { on: ACQUIRE, steps: (f, t) => [
    `${iga(f)} 보관한 ${toolName(t)} API 토큰이 노출될 수 있음`,
    `토큰 권한 범위에서 ${toolName(t)} API 호출 가능(저장소·프로젝트·설정 변경, 토큰 권한에 따라 다름)`,
  ] },
  oidc_idp: { on: ACQUIRE, steps: (f, t) => [
    `${toolName(f)}에 등록한 ${toolName(t)} OAuth 앱 시크릿이 노출될 수 있음`,
    `이 앱 이름으로 ${toolName(t)} 사용자 토큰을 받아 내는 피싱·토큰 오용 가능`,
  ] },
  registry_pull: { on: ACQUIRE, steps: (f, t) => [
    `${iga(f)} 보관한 ${toolName(t)} 레지스트리 인증정보가 노출될 수 있음`,
    'pull 권한이면 비공개 이미지·차트 유출, push 권한까지 있으면 이미지 교체 가능',
  ] },
  cluster_credential: { on: ACQUIRE, steps: (f, t) => [
    `${iga(f)} 가진 ${toolName(t)} 클러스터 자격증명이 노출될 수 있음`,
    '자격증명 권한 범위에서 워크로드 생성·Secret 조회 가능(클러스터 장악으로 이어질 수 있음)',
  ] },
}
const PROVIDER: Record<string, Rule> = {
  repo_credential: { on: MANIPULATE, steps: (f, t) => [
    `${toolName(f)} 저장소 내용(매니페스트·차트) 변조 가능`,
    `${iga(t)} 변조된 저장소를 동기화해 클러스터에 배포할 수 있음(GitOps 오염)`,
  ] },
  oidc_idp: { on: [...MANIPULATE, 'credential_exposure'], steps: (f, t) => [
    `${toolName(f)} 계정·세션 또는 IdP 서명 정보를 위조·탈취할 수 있음`,
    `${eulreul(f)} IdP로 쓰는 ${toolName(t)}에 위조된 신원으로 로그인 가능(SSO 신뢰)`,
  ] },
  registry_pull: { on: MANIPULATE, steps: (f, t) => [
    `${toolName(f)}의 이미지·차트를 교체할 수 있음`,
    `${iga(t)} 교체된 이미지·차트를 pull해 실행·배포할 수 있음`,
  ] },
  webhook: { on: MANIPULATE, steps: (f, t) => [
    `${toolName(f)}에서 저장소·웹훅 내용을 조작할 수 있음`,
    `${iga(t)} 웹훅으로 빌드를 실행해 조작된 코드가 ${toolName(t)} 빌드 환경(보관 자격증명 포함)에서 실행될 수 있음`,
  ] },
}
const ssrfSteps = (f: string, t: string) => [
  `${eulreul(f)} 거쳐 내부망의 ${toolName(t)}로 요청을 보낼 수 있음`,
  `인증 없이 열린 ${toolName(t)} 내부 엔드포인트가 있으면 노출됨`,
]

function firstStep(r: StackResult, c: Check, impact: ImpactType) {
  const tail = `${c.advisoryId}(${IMPACT_KO[impact]}) 공지가 AFFECTED`
  return c.relation === 'direct'
    ? `${toolName(r.tool)} ${r.version}의 ${tail}`
    : `${toolName(r.tool)} ${r.version}에 내장된 ${c.subject} ${c.subjectVersion}의 ${tail}`
}

function buildPaths(results: StackResult[], adv: Lookup, relations: ReportRelation[]): Path[] {
  const inStack = new Set(results.map((r) => r.tool))
  const rows = relations.filter((x) => x.relation === 'integrates' && x.tool !== x.target && inStack.has(x.tool) && inStack.has(x.target))
  const groups = new Map<string, { path: Omit<Path, 'more' | 'steps' | 'evidence' | 'advisory'>; members: { r: StackResult; c: Check; a: ReportAdvisory; steps: string[]; urls: string[] }[] }>()
  for (const r of results)
    for (const c of affectedOf(r)) {
      const a = adv(c.subject, c.advisoryId!)
      if (!a) continue
      const impact = classify(a.cwes, a.summary)
      const add = (to: string, direction: Path['direction'], mechanism: string, steps: string[], urls: string[] = []) => {
        const key = [r.tool, to, direction, mechanism, impact].join('|')
        const g = groups.get(key) ?? { path: { from: r.tool, to, direction, mechanism, impact }, members: [] }
        g.members.push({ r, c, a, steps, urls })
        groups.set(key, g)
      }
      for (const row of rows) {
        if (row.tool === r.tool) { // holder: r이 row.target의 자격증명 보관
          for (const m of row.mechanism) {
            const rule = HOLDER[m]
            if (rule?.on.includes(impact)) add(row.target, 'holder', m, rule.steps(r.tool, row.target, row.blastRadius), row.sourceUrls)
          }
          if (impact === 'ssrf' && row.blastRadius.includes('network_path') && row.mechanism.length > 0)
            add(row.target, 'holder', row.mechanism[0], ssrfSteps(r.tool, row.target), row.sourceUrls)
        }
        if (row.target === r.tool) // provider: row.tool이 r을 신뢰
          for (const m of row.mechanism) {
            const rule = PROVIDER[m]
            if (rule?.on.includes(impact)) add(row.tool, 'provider', m, rule.steps(r.tool, row.tool, row.blastRadius), row.sourceUrls)
          }
      }
    }
  const paths = [...groups.values()].map(({ path, members }) => {
    const [rep] = [...members].sort((x, y) => bySeverity(x.a, y.a))
    return {
      ...path,
      advisory: { subject: rep.a.subject, advisoryId: rep.a.advisoryId, severity: rep.a.severity, url: rep.a.url },
      more: new Set(members.map((m) => `${m.a.subject}|${m.a.advisoryId}`)).size - 1,
      steps: [firstStep(rep.r, rep.c, path.impact), ...rep.steps],
      evidence: [...new Set([rep.a.url, ...rep.urls].filter(Boolean))],
      publishedAt: rep.a.publishedAt,
    }
  })
  paths.sort((x, y) => bySeverity({ ...x.advisory, publishedAt: x.publishedAt }, { ...y.advisory, publishedAt: y.publishedAt }))
  return paths.map((p) => { const { publishedAt, ...rest } = p; void publishedAt; return rest })
}

// ---- 도구별 상세, 판정 불가 ----

function detailFor(r: StackResult, adv: Lookup): ToolDetail {
  const items: (Item & { publishedAt: string })[] = []
  for (const c of r.checks) {
    if (c.verdict === 'NOT_AFFECTED' || !c.advisoryId) continue
    const a = adv(c.subject, c.advisoryId)
    const impact = classify(a?.cwes, a?.summary ?? '')
    const mf = c.verdict === 'AFFECTED' && a && c.subjectVersion ? minFixed(c.subject, c.subjectVersion, a.intervals) ?? null : null
    const route = c.relation === 'direct' ? `${toolName(r.tool)} 자체 공지`
      : `${toolName(r.tool)} ${r.version}에 내장된 ${c.subject} ${c.subjectVersion}` + (c.isFork ? ' (포크 빌드, upstream 기준 판정이라 백포트로 실제 영향이 다를 수 있음)' : '')
    items.push({
      subject: c.subject, relation: c.relation, advisoryId: c.advisoryId, summary: a?.summary ?? '', severity: a?.severity ?? null,
      impact, verdict: c.verdict, isFork: c.isFork, route, minFixed: mf, url: a?.url ?? '', publishedAt: a?.publishedAt ?? '',
      checks: c.verdict === 'UNKNOWN' ? c.reasons.map((x) => REASON_KO[x])
        : [mf ? `같은 계열 수정 버전 ${mf}` : '이 계열에 수정 없음', CHECK_KO[impact]],
    })
  }
  items.sort(bySeverity)
  return {
    tool: r.tool, version: r.version, verdict: r.verdict,
    items: items.map((i) => { const { publishedAt, ...rest } = i; void publishedAt; return rest }),
    notAffected: r.checks.filter((c) => c.verdict === 'NOT_AFFECTED').length,
    unknown: r.checks.filter((c) => c.verdict === 'UNKNOWN').length,
  }
}

function unknownsOf(results: StackResult[]): UnknownItem[] {
  const m = new Map<string, UnknownItem>()
  for (const r of results)
    for (const c of r.checks) {
      if (c.verdict !== 'UNKNOWN') continue
      for (const reason of c.reasons) {
        const k = `${r.tool}|${c.subject}|${reason}`
        const u = m.get(k) ?? { tool: r.tool, subject: c.subject, reason, advisoryIds: [] }
        if (c.advisoryId && !u.advisoryIds.includes(c.advisoryId)) u.advisoryIds.push(c.advisoryId)
        m.set(k, u)
      }
    }
  return [...m.values()]
}

// ---- ⑤ 스냅샷과 변화 ----

export function snapshotOf(results: StackResult[], analyzedAt: string, dataAsOf: string): Snapshot {
  return {
    analyzedAt, dataAsOf,
    tools: Object.fromEntries(results.map((r) => [r.tool, {
      version: r.version, verdict: r.verdict,
      affected: [...new Set(affectedOf(r).map((c) => `${c.subject}:${c.advisoryId}`))].sort(),
      unknown: r.checks.filter((c) => c.verdict === 'UNKNOWN').length,
    }])),
  }
}

export function diffSnapshots(prev: Snapshot, cur: Snapshot): Diff {
  const d: Diff = { added: [], removed: [], versionChanged: [], verdictChanged: [], newAffected: [], resolved: [], unknownChanged: [] }
  const tools = [...new Set([...Object.keys(prev.tools), ...Object.keys(cur.tools)])]
  for (const t of tools) {
    const p = prev.tools[t], c = cur.tools[t]
    if (!p) d.added.push(t)
    if (!c) d.removed.push(t)
    if (p && c && p.version !== c.version) d.versionChanged.push({ tool: t, from: p.version, to: c.version })
    if (p && c && p.verdict !== c.verdict) d.verdictChanged.push({ tool: t, from: p.verdict, to: c.verdict })
    const pa = new Set(p?.affected ?? []), ca = new Set(c?.affected ?? [])
    for (const k of ca) if (!pa.has(k)) d.newAffected.push({ tool: t, key: k })
    for (const k of pa) if (!ca.has(k)) d.resolved.push({ tool: t, key: k })
    if ((p?.unknown ?? 0) !== (c?.unknown ?? 0)) d.unknownChanged.push({ tool: t, from: p?.unknown ?? 0, to: c?.unknown ?? 0 })
  }
  return d
}

const sameSnap = (a: Snapshot, b: Snapshot) => JSON.stringify({ ...a, analyzedAt: '' }) === JSON.stringify({ ...b, analyzedAt: '' })

/** 저장된 [previous, last]와 현재 스냅샷으로 새로 저장할 목록과 보여 줄 diff를 정한다. */
export function nextSnapshots(stored: Snapshot[], cur: Snapshot): { store: Snapshot[]; diff: Diff | null } {
  const last = stored.at(-1)
  const prev = stored.length >= 2 ? stored.at(-2)! : null
  if (last && sameSnap(last, cur)) return { store: stored.slice(-2), diff: prev ? diffSnapshots(prev, last) : null }
  return { store: last ? [last, cur] : [cur], diff: last ? diffSnapshots(last, cur) : null }
}

export function parseSnapshots(data: unknown): Snapshot[] {
  if (!Array.isArray(data)) return []
  return data.filter((s): s is Snapshot => !!s && typeof s.analyzedAt === 'string' && typeof s.dataAsOf === 'string' && !!s.tools && typeof s.tools === 'object').slice(-2)
}

// ---- 보고서 ----

export function buildReport(inp: ReportInput, diff: Diff | null): Report {
  const byKey = new Map(inp.advisories.map((a) => [`${a.subject}|${a.advisoryId}`, a]))
  const adv: Lookup = (s, id) => byKey.get(`${s}|${id}`)
  const actions = inp.results.map((r) => ({ r, a: actionFor(r, adv, inp.releases) })).filter((x) => x.a)
    .map((x) => ({ a: x.a!, sev: Math.max(...affectedOf(x.r).map((c) => sevRank(adv(c.subject, c.advisoryId!)?.severity ?? null))) }))
    .sort((x, y) => y.sev - x.sev || y.a.total - x.a.total || x.a.tool.localeCompare(y.a.tool))
    .map((x) => x.a)
  return {
    generatedAt: inp.generatedAt, dataAsOf: inp.dataAsOf, actions,
    paths: buildPaths(inp.results, adv, inp.relations),
    tools: inp.results.map((r) => detailFor(r, adv)),
    unknowns: unknownsOf(inp.results),
    diff,
  }
}

// ---- (d) Markdown ----

/** 외부 텍스트: 줄바꿈 → 공백, 마크다운·HTML 특수문자 이스케이프 */
export const esc = (s: string) => (s ?? '').replace(/\r\n|\r|\n/g, ' ').replace(/[\\<>[\]`|]/g, (c) => `\\${c}`)
const safeUrl = (u: string) => (/^https?:\/\//i.test(u ?? '') && !/[\s<>]/.test(u) ? u : null)
const nv = (t: string, v: string) => `${toolName(t)} ${esc(v)}`
const keyLabel = (tool: string, key: string) => {
  const [subject, id] = [key.slice(0, key.lastIndexOf(':')), key.slice(key.lastIndexOf(':') + 1)]
  return `${toolName(tool)}${subject !== tool ? ` ${subject}` : ''} ${esc(id)}`
}

export function actionText(a: Action): { head: string; tail: string } {
  const head = a.target ? `${toolName(a.tool)} ${a.current} → ${a.target}` : `${toolName(a.tool)} ${a.current}`
  if (a.target) {
    const parts = [a.series === 'same' ? '같은 계열' : '다음 계열', `${a.resolves}건 해결`]
    if (a.basis === 'advisory_only') parts.push(UPGRADE_NOTE.advisoryOnly)
    if (a.eolSuspected) parts.push('이 계열에 수정판 없음: 지원 종료 추정')
    return { head, tail: ` (${parts.join(', ')})` }
  }
  let r = UPGRADE_REASON_KO[a.reason!]
  if (a.reason === 'CANDIDATES_INCOMPATIBLE' && a.blockedBy.length) r += ` (${a.blockedBy.map(toolName).join(', ')})`
  if (a.reason === 'CANDIDATES_UNKNOWN' && a.reasonCodes.length) r += ` (${a.reasonCodes.join(', ')})`
  if (a.eolSuspected) r += ', 이 계열에 수정판 없음: 지원 종료 추정'
  return { head, tail: `: 목표 없음 — ${r}` }
}

export function diffLines(d: Diff): string[] {
  return [
    ...d.added.map((t) => `추가된 도구: ${toolName(t)}`),
    ...d.removed.map((t) => `제거된 도구: ${toolName(t)}`),
    ...d.versionChanged.map((x) => `버전 변경: ${toolName(x.tool)} ${esc(x.from)} → ${esc(x.to)}`),
    ...d.verdictChanged.map((x) => `판정 변경: ${toolName(x.tool)} ${VERDICT_KO[x.from]} → ${VERDICT_KO[x.to]}`),
    ...d.newAffected.map((x) => `새 영향 공지: ${keyLabel(x.tool, x.key)}`),
    ...d.resolved.map((x) => `해결: ${keyLabel(x.tool, x.key)}`),
    ...d.unknownChanged.map((x) => `판정 불가 수 변화: ${toolName(x.tool)} ${x.from} → ${x.to}`),
  ]
}

const none = (lines: string[]) => (lines.length ? lines : ['없음'])

export function toMarkdown(rep: Report): string {
  const out: string[] = [
    '# Patch Radar 스택 분석 보고서', '',
    '> ⚠️ 이 파일에는 사용 중인 도구와 버전, 미적용 취약점이 들어 있습니다. 공격 대상을 알려 주는 정보이므로 공개 저장소·공개 이슈·외부 채널에 올리지 마세요.', '',
    `- 생성: ${rep.generatedAt} · 데이터 기준: ${esc(rep.dataAsOf)}`,
    '- 판정은 공개 공지의 영향 범위로 계산한 결과입니다. 오염 경로는 연동 설정에 따라 달라지는 가능성이며 확정이 아닙니다.', '',
    '## 요약', '| 도구 | 버전 | 판정 | 영향 공지 | 판정 불가 |', '|---|---|---|---|---|',
    ...rep.tools.map((t) => `| ${toolName(t.tool)} | ${esc(t.version)} | ${VERDICT_KO[t.verdict]} | ${t.items.filter((i) => i.verdict === 'AFFECTED').length} | ${t.unknown} |`),
    '', '## 1. 우선 조치',
    ...none(rep.actions.map((a) => { const { head, tail } = actionText(a); return `- **${esc(head)}**${tail}` })),
    '', '## 2. 오염 경로',
  ]
  if (rep.paths.length === 0) out.push('없음')
  for (const p of rep.paths) {
    out.push(`### ${toolName(p.from)} → ${toolName(p.to)} (${p.mechanism}, 확정 아님)`)
    p.steps.forEach((s, i) => out.push(`${i + 1}. ${esc(s)}`))
    if (p.more > 0) out.push(`- 같은 묶음 공지 ${p.more}건 더`)
    const ev = p.evidence.map(safeUrl).filter(Boolean)
    if (ev.length) out.push(`- 근거: ${ev.join(', ')}`)
  }
  out.push('', '## 3. 도구별 상세')
  for (const t of rep.tools) {
    out.push(`### ${nv(t.tool, t.version)} (${VERDICT_KO[t.verdict]})`)
    for (const i of t.items) {
      out.push(`- [${i.severity ?? '-'}] ${esc(i.advisoryId)} — ${esc(i.summary)} (${IMPACT_KO[i.impact]})`)
      out.push(`  - 영향 경로: ${esc(i.route)}`)
      out.push(i.verdict === 'UNKNOWN' ? `  - 판정 불가: ${i.checks.join(' / ')}` : `  - 확인할 점: ${esc(i.checks.join(' / '))}`)
      const u = safeUrl(i.url)
      if (u) out.push(`  - 원문: ${u}`)
    }
    if (t.notAffected > 0) out.push(`- 영향 없음 ${t.notAffected}건`)
    if (t.items.length === 0 && t.notAffected === 0) out.push('없음')
  }
  out.push('', '## 4. 판정 불가',
    ...none(rep.unknowns.map((u) => `- ${toolName(u.tool)} / ${u.subject}: ${REASON_KO[u.reason]}${u.advisoryIds.length ? ` (${u.advisoryIds.map(esc).join(', ')})` : ''}`)),
    '', '## 5. 지난 분석 대비 변화',
    ...(rep.diff ? none(diffLines(rep.diff)).map((l) => (l === '없음' ? l : `- ${l}`)) : ['비교할 지난 분석 없음']), '')
  return out.join('\n')
}

/** patch-radar-report-YYYYMMDD.md (로컬 날짜만. 도구·버전 넣지 않음) */
export const reportFileName = (d: Date) =>
  `patch-radar-report-${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}.md`
