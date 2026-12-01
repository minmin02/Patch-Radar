# R3. 도구별 버전 비교 규칙

조사일: 2026-12-01. 대상: gitlab, gitea, jenkins, sonarqube, harbor, argocd, dependency-track, k3s, kubernetes.
목적: 브라우저 분석 엔진이 "사용자 버전 ∈ 영향 범위?"를 판정할 때 쓸 정규화 버전 모델, 비교 알고리즘, 범위 모델, 도구별 예외, 판정 불가 조건, 테스트 벡터.

## 결론

1. **9개 도구 모두 "숫자 점 구분 + 선택적 프리릴리스" 하나의 모델로 비교할 수 있다.** 단, 문자열 정규화(접두어 `v`·`jenkins-`, GitLab `-ee`/`-ce`, Go `+incompatible`, NVD `\+`)를 먼저 해야 하고, 순수 semver 라이브러리를 그대로 쓰면 틀린다(GitLab `-ee`를 프리릴리스로 보고, SonarQube 4자리와 Jenkins 2자리를 거부함).
2. **범위는 "구간들의 OR"로 통일한다.** GHSA `">= a, < b"`(엔트리 여러 개 = OR), NVD `versionStart/End*`(cpeMatch 여러 개 = OR), OSV `introduced/fixed/last_affected` 이벤트가 모두 이 모델로 바뀐다. 구간마다 **한정자**(Jenkins `lts`/`weekly` 트랙, Go 모듈 메이저 `/v2`·`/v3`, GitLab 에디션)를 붙여야 오탐이 안 난다.
3. **판정 결과는 3값(`AFFECTED`/`NOT_AFFECTED`/`UNKNOWN`)이어야 한다.** 부분 버전 입력(`19.6`), 파싱 불가, NVD 미분석(`Deferred`), GHSA 범위와 `first_patched_version`의 불일치, SonarQube Server(연도) 트랙 같은 경우는 추측하지 말고 `UNKNOWN`으로 표시한다. 아래 참조 구현으로 테스트 벡터 56개를 돌려 모두 통과했다.

## 근거(실제 호출)

| 소스 | URL | 확인 내용 | 품질 |
|---|---|---|---|
| Patch Radar 공개 API | `https://patchradar-web.onrender.com/api/releases?tool=<id>&limit=50` | 도구별 `version` 표본. **`limit=50`을 줘도 `size`=20으로 잘림**(gitea: `"page":0,"size":20,"total":27`) | 높음(실측) |
| GitHub 태그 | `git ls-remote --tags https://github.com/<repo>.git` | 프리릴리스·빌드 접미사 등 수집기가 거른 태그까지 확인 | 높음(실측) |
| GitLab 태그 | `https://gitlab.com/api/v4/projects/gitlab-org%2Fgitlab/repository/tags` | `v19.6.1-ee`, `v19.6.0-rc43-ee` | 높음(실측) |
| GHSA REST | `https://api.github.com/advisories?ghsa_id=...`, `?ecosystem=maven&affects=org.jenkins-ci.main:jenkins-core` | `vulnerable_version_range` 문자열 형식, `first_patched_version` | 높음(실측, 무인증) |
| GHSA 웹 | `https://github.com/advisories/<GHSA>` | REST 한도 소진 중 같은 범위를 HTML에서 확인 | 높음 |
| NVD CVE API 2.0 | `https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=...` | `cpeMatch.versionStartIncluding/EndExcluding`, `vulnStatus` | 높음(실측) |
| OSV | `POST https://api.osv.dev/v1/query` (`ecosystem: Go`) | `introduced`/`fixed` 이벤트, Go 모듈 경로별 분리, `+incompatible` | 높음(실측) |

무인증 GitHub REST 한도(60/시간)는 같은 IP의 다른 작업과 공유돼 조사 중 한 번 소진됐다(`"remaining": 0`). 태그는 `git ls-remote`(REST 한도와 무관)로, GHSA는 한도 리셋 뒤 REST로 다시 확인했다.

### 응답 샘플(발췌)

```text
# Patch Radar API (k3s)
{"id":414,"tool":"k3s","version":"1.37.2+k3s1","title":"v1.37.2+k3s1",...,"security":false}
# Patch Radar API (gitlab) — 한 항목에 여러 패치 계열, 대표 버전만 version
19.5.3 | GitLab Patch Release and Security Update: 19.5.3, 19.4.5, 19.3.7, 19.2.10, 19.1.10, 19.0.11, 18.11.14
19.6   | GitLab 19.6 release notes                       ← 3자리가 아님
19.4.1 | GitLab AI Gateway Critical Patch Release: 19.2.4, 19.3.2, and 19.4.1   ← GitLab 본체가 아닌 AI Gateway 버전

# GHSA REST (GHSA-j6cw-g6p4-7hch, argo-cd)
('github.com/argoproj/argo-cd/v2', '>= 2.11.0, <= 2.14.21', None)
('github.com/argoproj/argo-cd/v3', '>= 3.0.0, < 3.3.15', '3.3.15')
('github.com/argoproj/argo-cd/v3', '>= 3.4.0, < 3.4.10', '3.4.10')
('github.com/argoproj/argo-cd/v3', '>= 3.5.0, < 3.5.4', '3.5.4')
('github.com/argoproj/argo-cd/v3', '= 3.6.0-rc1', '3.6.0-rc2')

# GHSA REST (jenkins-core, GHSA-g28p-6mcc-v4rv / CVE-2026-53439) — LTS와 weekly를 하나의 선형 순서로 표현
('org.jenkins-ci.main:jenkins-core', '< 2.555.3', '2.555.3')
('org.jenkins-ci.main:jenkins-core', '>= 2.556, < 2.568', '2.568')

# GHSA REST (GHSA-4x4m-3c2p-qppc, kubernetes) — 범위 상한과 패치 버전이 어긋남
[('< 1.31.12', '1.31.12'), ('>= 1.32.0-alpha.0, < 1.32.7', '1.32.8'), ('>= 1.33.0-alpha.0, < 1.33.4', '1.33.4')]

# NVD (CVE-2024-23897, Jenkins) — CPE update 필드로 트랙 분리
cpe:2.3:a:jenkins:jenkins:*:*:*:*:lts:*:*:*  {'versionEndExcluding': '2.426.3'}
cpe:2.3:a:jenkins:jenkins:*:*:*:*:-:*:*:*    {'versionEndExcluding': '2.442'}
# NVD (CVE-2023-7028, GitLab) — 패치 계열별 구간 + 에디션별 CPE
cpe:2.3:a:gitlab:gitlab:*:*:*:*:community:*:*:*  {'versionStartIncluding': '16.1.0', 'versionEndExcluding': '16.1.6'}
cpe:2.3:a:gitlab:gitlab:*:*:*:*:enterprise:*:*:* {'versionStartIncluding': '16.1.0', 'versionEndExcluding': '16.1.6'}
# NVD (CVE-2023-32187, k3s) — 빌드 메타가 이스케이프되어 들어옴
cpe:2.3:a:k3s:k3s:*:*:*:*:*:*:*:* {'versionStartIncluding': '1.27.0', 'versionEndExcluding': '1.27.5\\+k3s1'}
# NVD (CVE-2025-4563, CVE-2025-30086) — 미분석
vulnStatus=Deferred, configurations=0개

# OSV (Go)
GO-2026-4876 github.com/goharbor/harbor [('introduced','2.13.0+incompatible'),('fixed','2.13.5+incompatible'),...]
GO-2026-6701 github.com/argoproj/argo-cd    [('introduced','0')]          ← 상한 없음(구 경로)
GO-2026-6433 code.gitea.io/gitea            [('introduced','1.17.0')]     ← 상한 없음
GO-2026-6433 gitea.dev                      [('introduced','0'),('fixed','1.27.1')]  ← 새 모듈 경로
```

## 도구별 표

| 도구 | 형식 | 예시(실제 공개 버전) | semver? | 규칙 |
|---|---|---|---|---|
| gitlab | `MAJOR.MINOR.PATCH`, 태그 `vX.Y.Z-ee`, 프리릴리스 `-rcN-ee` | `19.6.1`, `19.5.8`, `18.11.15`, `v19.6.0-rc43-ee`, API의 `19.6` | 유사(에디션 접미사가 semver와 충돌) | `-ee`/`-ce`는 **에디션으로 분리**(프리릴리스 아님). 월간 릴리스 `19.6` = `19.6.0`. 보안 패치는 최근 3개 정도 minor 계열에 동시 배포 → 범위는 계열별 구간 OR. NVD는 `community`/`enterprise` CPE를 따로 줌 |
| gitea | `X.Y.Z`, 프리릴리스 `-rcN`, `-dev` | `1.27.3`, `28.4.0`, `1.25.0-rc0`, `v29.0.0-dev` | 예 | **1.27.x 다음이 28.0.0**(관측: `v1.28.0-dev` 태그 뒤 `v28.0.0`). 수치 비교는 그대로 맞음. `dev` < `rc0` < 정식(사전순으로도 맞음). Go 모듈 경로 `code.gitea.io/gitea` → `gitea.dev` 변경 흔적(OSV) |
| jenkins | weekly `2.N`, LTS `2.N.P`, 태그 `jenkins-2.N[.P]`, `-rc` | weekly `2.592`, `2.556`; LTS `2.580.2`, `2.568.3`, `2.555.1` | 아님(2자리 weekly) | 자릿수로 트랙 판별: 2자리 = weekly, 3자리 = LTS. 0 패딩 비교(`2.555` = `2.555.0` < `2.555.3` < `2.556`). GHSA는 두 트랙을 한 선형 순서로 표현(그대로 비교 가능). **NVD는 CPE update(`lts`/`-`)로 트랙을 나누므로 트랙 한정자가 필요**. 수집 대상은 LTS RSS뿐 |
| sonarqube | `YY.M.PATCH.BUILD` (Community Build), 구버전 `9.9.8.100196`, `10.7.0.96327` | `26.11.0.134175`, `25.12.0.117093`, `9.9.8.100196` | 아님(4자리) | 4자리 전체를 수치 비교. 같은 x.y.z에 빌드가 둘 있는 경우 관측(`25.8.0.111929`/`25.8.0.112029`, `26.10.0.132816`/`26.10.0.133078`). 빌드 끝 문자 관측(`26.5.0.122743b`, API에는 없음 — 수집 정규식에 걸림). 사용자가 `26.10`만 알면 부분 버전 |
| harbor | `vX.Y.Z`, `-rcN` | `2.16.0`, `2.15.5`, `2.14.6`, `v2.16.0-rc3` | 예 | Go 모듈에 `/v2` 경로가 없어 OSV는 `2.13.0+incompatible` 형식 → `+incompatible` 제거. 여러 minor 계열 병행 패치 |
| argocd | `vX.Y.Z`, `-rcN` | `3.6.2`, `3.5.8`, `3.4.14`, `v3.6.0-rc4` | 예 | Go 모듈 경로가 메이저별(`argo-cd`, `/v2`, `/v3`). **사용자 메이저와 경로 메이저가 같은 항목만 적용**. 3개 minor 계열 병행. rc 단독 영향(`= 3.6.0-rc1`) 존재 |
| dependency-track | `X.Y.Z`, `-rc.N` | `5.2.2`, `4.14.7`, `5.0.0-rc.5` | 예 | 4.14.x와 5.x 병행 패치. 프리릴리스 표기 `rc.N`(점 구분) |
| k3s | `vX.Y.Z+k3sN`, `vX.Y.Z-rcM+k3sN` | `1.37.2+k3s1`, `1.34.13+k3s1`, `1.35.0+k3s3`, `v1.37.2-rc1+k3s1` | 예(빌드 메타 포함) | `X.Y.Z`는 내장 Kubernetes 버전과 같다. `+k3sN`은 같은 upstream의 재릴리스 번호로 **실제 순서가 있다**(`+k3s2`, `+k3s3` 관측) → 양쪽에 다 있을 때만 리비전 비교, 한쪽에 없으면 무시. NVD는 `1.27.5\+k3s1`(이스케이프), GHSA는 `1.34.6`(리비전 없음) |
| kubernetes | `vX.Y.Z`, `-alpha.N`, `-beta.N`, `-rc.N` | `1.37.2`, `1.36.6`, `1.34.13`, `v1.38.0-alpha.3` | 예 | 4개 minor 계열 병행 패치. 범위 하한에 `-alpha.0`을 써서 프리릴리스까지 포함(`>= 1.33.0-alpha.0`) |

## 정규화 버전 모델

```text
Version {
  release: int[]        // 1개 이상. 비교 시 짧은 쪽을 0으로 패딩
  pre:     (int|string)[] | null   // null = 정식. "rc1"→["rc",1], "rc.1"→["rc",1], "alpha.0"→["alpha",0]
  rev:     int | null   // k3s "+k3sN"의 N. 그 외 빌드 메타데이터는 버림
  edition: "ee"|"ce"|null          // gitlab만
  ncomp:   int          // 입력 자릿수(부분 버전 판정용)
}

normalize(tool, s):
  s = trim(s); s = s.replace("\\+", "+")          // NVD 이스케이프
  s = removePrefix(s, "jenkins-"); s = removePrefix(s, "v" | "V")
  s = s.replace("+incompatible", "")              // Go 모듈
  if tool == gitlab and s ends with "-ee"|"-ce": edition = …, 잘라냄   // 프리릴리스보다 먼저!
  if "+" in s: s, build = split("+")
               rev = (tool == k3s and build ~ /^k3s(\d+)$/) ? N : null
  if "-" in s: s, p = split("-", 1); pre = tokens(p)  // /\d+|[A-Za-z]+/, 숫자는 int, 문자는 소문자
  if tool == sonarqube: 마지막 성분 끝의 문자 1개 제거(26.5.0.122743b → …122743, 경고 표시)
  if s !~ /^\d+(\.\d+)*$/: throw Unparsable     // "latest", "stable", "19.x" 등
  release = s.split(".").map(int)
```

## 비교 알고리즘

```text
compare(a, b):
  n = max(len(a.release), len(b.release))
  c = lexCompare(pad(a.release, n, 0), pad(b.release, n, 0)); if c ≠ 0 return c
  c = comparePre(a.pre, b.pre);                                 if c ≠ 0 return c
  if a.rev ≠ null and b.rev ≠ null: return sign(a.rev - b.rev)  // k3s만
  return 0

comparePre(x, y):            // semver 11절과 같되, 토큰을 문자/숫자 경계로 쪼갬
  null == null → 0; null > 무엇이든; 무엇이든 < null
  토큰별로: int vs int 수치, string vs string 사전순, int < string
  공통 앞부분이 같으면 짧은 쪽이 작다
  // 예: alpha < beta < rc,  gitea 1.22.0-dev < 1.22.0-rc0 < 1.22.0,  argocd rc9 < rc10(수치)
  // 한계: 사전순이라 "dev" > "beta". dev와 alpha/beta를 같이 쓰는 도구는 관측 안 됨
```

## 범위 모델

```text
Range    = Interval[]                     // OR
Interval {
  conds:     (op, Version)[]              // AND. op ∈ {>=, >, <=, <, =}. 빈 하한 = -∞, 빈 상한 = +∞
  qualifier: null | "lts" | "weekly" | "ee" | "ce" | "v<N>"(Go 모듈 메이저) | "server" | "community"
  patched:   Version | null               // GHSA first_patched_version (틈 검사용)
  source:    "ghsa" | "nvd" | "osv" | "vendor"
}
```

입력별 변환:

| 입력 | 변환 |
|---|---|
| GHSA `vulnerable_version_range` | REST 응답의 `vulnerabilities[]` 하나 = Interval 하나(전체는 OR). 문자열은 `,`로 AND 분리, `\|\|`가 있으면 먼저 OR 분리. `= v`는 정확 일치. 패키지 이름이 `…/vN`이면 qualifier `vN`, 아니면 `v1`(메이저 0/1). `first_patched_version`을 `patched`로 |
| NVD `cpeMatch` | `vulnerable=true`인 항목 하나 = Interval 하나. `versionStartIncluding`→`>=`, `versionStartExcluding`→`>`, `versionEndIncluding`→`<=`, `versionEndExcluding`→`<`. 넷 다 없고 CPE 버전 필드가 `*`가 아니면 `= 그 버전`. CPE update 필드 `lts`→qualifier `lts`, `-`→`weekly`(jenkins만). CPE sw_edition `community`/`enterprise`→`ce`/`ee`(gitlab) |
| OSV `ranges[].events` | 이벤트를 순서대로 읽어 `introduced` x → 새 구간 `>= x`(x=`"0"`이면 하한 없음), `fixed` y → `< y`로 닫음, `last_affected` z → `<= z`로 닫음. 마지막 `introduced`가 닫히지 않으면 상한 없음(아래 "상한 불명" 규칙) |

판정:

```text
judge(tool, userStr, range):
  try v = normalize(tool, userStr); ivs = parse(range) catch → UNKNOWN("파싱 불가")
  if tool == sonarqube and track(v) == server and 한정자 없는 구간 존재 → UNKNOWN("Server 트랙")
  unknown = false
  for iv in ivs:
    ok = qualifierMatch(tool, v, iv.qualifier)   // true | false | null(입력 정보 부족)
    if ok == false: continue
    if contains(iv, v):
      if ok == null: unknown = true; continue    // 예: EE 전용인데 에디션 미입력
      return AFFECTED
    if ok and iv.patched and 상한 ≤ v < iv.patched and 하한 조건 만족: unknown = true   // 범위·패치 틈
  r = unknown ? UNKNOWN : NOT_AFFECTED
  if v.ncomp < CANON[tool] and v.pre == null:           // 부분 버전 [lo, hi)
    hi = v의 마지막 성분 + 1
    if 어떤 경계 b가 v < b < hi: return UNKNOWN("부분 버전이 경계를 걸침")
  return r

track(jenkins, v) = ncomp == 3 ? lts : weekly
track(sonarqube, v) = release[0] >= 2000 ? server : community
qualifierMatch(v<N>) = max(v.release[0], 1) == N
CANON = {jenkins: 2, 그 외: 3}       // sonarqube는 빌드 생략 허용(3)
```

"최소 업그레이드" 계산(참고): 사용자 버전이 들어간 구간의 상한(exclusive면 그 값, `patched`가 있으면 `patched`)이 같은 계열의 최소 수정 버전이다. 상한이 없거나 `<=`면 "이 계열에 수정 없음"으로 다음 계열의 하한 밖 버전을 찾는다.

## 도구별 예외 규칙(요약)

1. **gitlab**: `-ee`/`-ce`를 프리릴리스보다 먼저 떼어 에디션으로. 에디션 미입력 + EE 전용 항목이면 `UNKNOWN`. Patch Radar 릴리스의 `version`은 한 공지의 최고 버전일 뿐이라(예: `19.5.3` 항목이 18.11.14까지 포함) 범위로 쓰면 안 된다. "AI Gateway" 공지의 버전(`19.4.1`)은 GitLab 본체 버전이 아니다.
2. **jenkins**: 2자리 = weekly, 3자리 = LTS. GHSA는 선형 비교. NVD는 `lts`/`-` 한정자 필수. 트랙을 무시하고 NVD 구간을 OR하면 LTS `2.426.3`이 weekly 구간 `< 2.442`에 걸려 오탐(T23).
3. **sonarqube**: 4자리 수치 비교, 빌드 끝 문자 제거. 연도 버전(Server 트랙)은 Community 범위와 비교하지 않는다.
4. **harbor**: OSV `+incompatible` 제거.
5. **argocd**: 사용자 메이저에 맞는 모듈 경로 항목만 적용. 구 경로(`argo-cd`, `/v2`)의 `introduced: 0`(상한 없음) 항목을 3.x에 적용하면 오탐.
6. **gitea**: 28.x 이후와 1.x는 수치 비교로 처리. 모듈 경로가 `code.gitea.io/gitea`와 `gitea.dev`로 갈라진 항목이 있어, 같은 GHSA 안에서 경로별 범위가 다르면 **수정 버전이 있는 쪽**을 우선한다(구 경로 `introduced: 1.17.0`만 있는 항목을 그대로 쓰면 28.x까지 영향으로 나옴).
7. **dependency-track**: 특이사항 없음(semver, `rc.N`).
8. **k3s**: `+k3sN`은 양쪽에 다 있을 때만 비교. upstream `X.Y.Z`는 Kubernetes 버전과 같으므로 Kubernetes 취약점은 관계 데이터(내장 구성요소)로 연결한다(R3 범위 밖, 관계 서비스 몫).
9. **kubernetes**: 프리릴리스 하한(`-alpha.0`) 그대로 지원.

## 엣지케이스 목록

| # | 상황 | 처리 | 벡터 |
|---|---|---|---|
| E1 | `v` 접두어, `jenkins-` 태그 접두어 | 제거 | T03, T13 |
| E2 | 자릿수가 다른 비교(`2.555` vs `2.555.3`, 4자리 vs 3자리) | 0 패딩 | T22, T33 |
| E3 | 프리릴리스 `rc1`/`rc.1`/`-rc0`/`-dev`/`alpha.0` | 문자/숫자 토큰화 후 semver식 비교 | T08, T09, T49, T50, T56 |
| E4 | 프리릴리스 하한 포함/제외 | 연산자대로 | T06, T07 |
| E5 | 빌드 메타(k3s `+k3sN`) | 양쪽에 있을 때만 리비전 비교 | T12, T14, T15 |
| E6 | NVD `\+` 이스케이프 | `\+` → `+` | T16 |
| E7 | GitLab `-ee`가 semver 프리릴리스로 오인 | 에디션 분리 | T28, T29 |
| E8 | 에디션 한정 항목 + 에디션 미입력 | `UNKNOWN` | T31, T32 |
| E9 | Jenkins LTS vs weekly (NVD) | 트랙 한정자 | T23–T25 |
| E10 | Jenkins LTS vs weekly (GHSA 선형) | 그대로 비교 | T18–T22 |
| E11 | 정확 일치 범위 `= 3.6.0-rc1` | `=` | T39, T40 |
| E12 | `<=` 상한(패치 없음) | 포함 | T41 |
| E13 | Go 모듈 메이저 경로 `/v2`, `/v3`, 루트 | 사용자 메이저와 일치하는 항목만 | T38, T42, T43 |
| E14 | Go `+incompatible` | 제거 | T44 |
| E15 | GHSA 상한과 `first_patched_version` 틈(`< 1.32.7` vs `1.32.8`) | 틈 안은 `UNKNOWN` | T05 |
| E16 | 부분 버전 입력(`19.6`, `1.36`, `26.10`) | 경계를 걸치면 `UNKNOWN`, 아니면 판정 | T10, T11, T30, T36 |
| E17 | SonarQube 같은 x.y.z 빌드 2개, 빌드 끝 문자 | 빌드 수치 비교, 문자 제거 | T34, T35 |
| E18 | SonarQube Server 연도 버전 | `UNKNOWN` | T37 |
| E19 | 메이저 점프(gitea 1.27 → 28.0) | 수치 비교 | T48 |
| E20 | 병행 계열(dependency-track 4.14/5.x 등) | 구간 OR | T51, T52 |
| E21 | 파싱 불가 버전/경계(`latest`, `stable`) | `UNKNOWN` | T53, T54 |
| E22 | OSV 상한 없는 구간(`introduced`만) | 계산상 `AFFECTED`이되 "상한 불명" 표시. 같은 공지의 다른 소스(GHSA/다른 모듈 경로)에 수정 버전이 있으면 그쪽 우선 | — |
| E23 | NVD 미분석(`Deferred`, configurations 없음) | 범위 없음 → `UNKNOWN`(GHSA/OSV로 대체) | — |

## 판정 불가(`UNKNOWN`) 조건

1. 사용자 버전 또는 범위 경계를 정규화할 수 없다(E21).
2. 사용자 버전이 부분 버전이고 그 구간 안에 범위 경계가 있다(E16).
3. 범위가 요구하는 정보(에디션, 트랙)를 사용자 입력에서 알 수 없다(E8). 트랙은 자릿수로 정해지므로 Jenkins는 해당 없음.
4. 범위 상한과 패치 버전 사이의 틈에 들어간다(E15).
5. SonarQube Server(연도) 버전을 Community 범위와 비교해야 한다(E18).
6. 범위 데이터가 없다(NVD `Deferred`, 공지에 버전 미기재)(E23).

## 엔진 단위 테스트 벡터 (56개)

범위 표기: `||` = OR, `,` = AND, `[q]` = 구간 한정자(트랙/에디션/Go 모듈 메이저), `@v` = 그 구간의 `first_patched_version`. 모든 벡터는 위 의사코드를 그대로 옮긴 참조 구현(Python, 커밋하지 않음)으로 실행해 56/56 통과했다.

| ID | 도구 | 사용자 버전 | 범위 | 기대값 | 의도/근거 |
|---|---|---|---|---|---|
56 vectors 0 fail
| T01 | kubernetes | `1.34.13` | `< 1.34.13` | NOT_AFFECTED | 경계 exclusive |
| T02 | kubernetes | `1.34.12` | `< 1.34.13` | AFFECTED | 직전 패치 |
| T03 | kubernetes | `v1.33.3` | `< 1.31.12 \|\| >= 1.32.0-alpha.0, < 1.32.7 \|\| >= 1.33.0-alpha.0, < 1.33.4` | AFFECTED | v 접두어 + OR 구간(GHSA-4x4m) |
| T04 | kubernetes | `1.33.4` | `< 1.31.12 \|\| >= 1.32.0-alpha.0, < 1.32.7 \|\| >= 1.33.0-alpha.0, < 1.33.4` | NOT_AFFECTED | 패치 버전 |
| T05 | kubernetes | `1.32.7` | `< 1.31.12 \|\| >= 1.32.0-alpha.0, < 1.32.7 @1.32.8 \|\| >= 1.33.0-alpha.0, < 1.33.4` | UNKNOWN | 범위 상한(1.32.7)과 first_patched(1.32.8) 불일치 틈 |
| T06 | kubernetes | `1.33.0-beta.0` | `< 1.31.12 \|\| >= 1.32.0-alpha.0, < 1.32.7 \|\| >= 1.33.0-alpha.0, < 1.33.4` | AFFECTED | 프리릴리스 하한 포함 |
| T07 | kubernetes | `1.33.0-alpha.0` | `> 1.33.0-alpha.0, < 1.33.4` | NOT_AFFECTED | exclusive 하한 |
| T08 | kubernetes | `1.36.0-rc.1` | `< 1.36.0` | AFFECTED | rc < 정식 |
| T09 | kubernetes | `1.36.0-beta.0` | `< 1.36.0-rc.0` | AFFECTED | beta < rc |
| T10 | kubernetes | `1.36` | `< 1.36.3` | UNKNOWN | 부분 버전이 경계를 걸침 |
| T11 | kubernetes | `1.35` | `< 1.34.6` | NOT_AFFECTED | 부분 버전이지만 구간 전체가 밖 |
| T12 | k3s | `1.34.13+k3s1` | `< 1.34.13` | NOT_AFFECTED | 빌드 메타 무시(상한에 k3s 리비전 없음) |
| T13 | k3s | `v1.34.5+k3s1` | `>= 1.34.0-rc1, < 1.34.6` | AFFECTED | GHSA-jxr7 범위 |
| T14 | k3s | `1.35.0+k3s1` | `< 1.35.0+k3s3` | AFFECTED | k3s 리비전 비교(+k3s1 < +k3s3) |
| T15 | k3s | `1.35.0+k3s3` | `< 1.35.0+k3s3` | NOT_AFFECTED | 같은 리비전 |
| T16 | k3s | `1.27.4+k3s1` | `>= 1.27.0, < 1.27.5\+k3s1` | AFFECTED | NVD 이스케이프 \+ 처리(CVE-2023-32187) |
| T17 | k3s | `1.37.2-rc1+k3s1` | `< 1.37.2` | AFFECTED | rc+빌드메타 동시 |
| T18 | jenkins | `2.555.2` | `< 2.555.3 \|\| >= 2.556, < 2.568` | AFFECTED | LTS, GHSA-g28p |
| T19 | jenkins | `2.555.3` | `< 2.555.3 \|\| >= 2.556, < 2.568` | NOT_AFFECTED | LTS 패치 버전 |
| T20 | jenkins | `2.560` | `< 2.555.3 \|\| >= 2.556, < 2.568` | AFFECTED | weekly |
| T21 | jenkins | `2.568.1` | `< 2.555.3 \|\| >= 2.556, < 2.568` | NOT_AFFECTED | 다음 LTS 라인(2.568.1 > 2.568) |
| T22 | jenkins | `2.555` | `< 2.555.3 \|\| >= 2.556, < 2.568` | AFFECTED | weekly 2.555 (= 2.555.0 < 2.555.3) |
| T23 | jenkins | `2.426.3` | `[lts] < 2.426.3 \|\| [weekly] < 2.442` | NOT_AFFECTED | NVD lts/weekly 분리(CVE-2024-23897). 트랙 무시하면 오탐 |
| T24 | jenkins | `2.441` | `[lts] < 2.426.3 \|\| [weekly] < 2.442` | AFFECTED | weekly 트랙 |
| T25 | jenkins | `2.426.2` | `[lts] < 2.426.3 \|\| [weekly] < 2.442` | AFFECTED | lts 트랙 |
| T26 | gitlab | `19.5.7` | `< 19.4.10 \|\| >= 19.5.0, < 19.5.8 \|\| >= 19.6.0, < 19.6.1` | AFFECTED | 패치 계열별 구간 |
| T27 | gitlab | `19.4.10` | `< 19.4.10 \|\| >= 19.5.0, < 19.5.8 \|\| >= 19.6.0, < 19.6.1` | NOT_AFFECTED | 해당 계열 패치 |
| T28 | gitlab | `v19.6.1-ee` | `< 19.4.10 \|\| >= 19.5.0, < 19.5.8 \|\| >= 19.6.0, < 19.6.1` | NOT_AFFECTED | -ee는 에디션이지 프리릴리스가 아님 |
| T29 | gitlab | `19.6.0-rc43-ee` | `< 19.6.0` | AFFECTED | rc+에디션 |
| T30 | gitlab | `19.6` | `>= 19.6.0, < 19.6.1` | UNKNOWN | 부분 버전(19.6 = 19.6.x 어느 것?) |
| T31 | gitlab | `16.3.6` | `[ee] >= 16.3.0, < 16.3.7` | UNKNOWN | EE 전용 항목인데 에디션 미입력 |
| T32 | gitlab | `16.3.6-ce` | `[ee] >= 16.3.0, < 16.3.7` | NOT_AFFECTED | CE는 EE 전용 항목 비해당 |
| T33 | sonarqube | `26.11.0.134175` | `< 26.10.0` | NOT_AFFECTED | 4자리 vs 3자리 경계 |
| T34 | sonarqube | `25.8.0.111929` | `< 25.8.0.112029` | AFFECTED | 같은 x.y.z의 빌드 2개 |
| T35 | sonarqube | `26.5.0.122743b` | `< 26.6.0` | AFFECTED | 빌드번호 끝 문자 제거 |
| T36 | sonarqube | `26.10` | `< 26.10.0.133078` | UNKNOWN | 부분 버전 |
| T37 | sonarqube | `2025.1.0` | `< 26.1.0` | UNKNOWN | Server(연도) 트랙을 Community 범위와 비교 불가 |
| T38 | argocd | `3.3.14` | `[v2] >= 2.11.0, <= 2.14.21 \|\| [v3] >= 3.0.0, < 3.3.15 \|\| [v3] >= 3.4.0, < 3.4.10 \|\| [v3] >= 3.5.0, < 3.5.4 \|\| [v3] = 3.6.0-rc1` | AFFECTED | GHSA-j6cw, /v3 경로 |
| T39 | argocd | `3.6.0-rc1` | `[v2] >= 2.11.0, <= 2.14.21 \|\| [v3] >= 3.0.0, < 3.3.15 \|\| [v3] >= 3.4.0, < 3.4.10 \|\| [v3] >= 3.5.0, < 3.5.4 \|\| [v3] = 3.6.0-rc1` | AFFECTED | 정확 일치(=) |
| T40 | argocd | `3.6.0` | `[v2] >= 2.11.0, <= 2.14.21 \|\| [v3] >= 3.0.0, < 3.3.15 \|\| [v3] >= 3.4.0, < 3.4.10 \|\| [v3] >= 3.5.0, < 3.5.4 \|\| [v3] = 3.6.0-rc1` | NOT_AFFECTED | rc1만 영향 |
| T41 | argocd | `2.14.21` | `[v2] >= 2.11.0, <= 2.14.21 \|\| [v3] >= 3.0.0, < 3.3.15` | AFFECTED | <= (패치 없음) |
| T42 | argocd | `3.2.5` | `[v2] >= 0` | NOT_AFFECTED | /v2 항목은 3.x에 적용 안 함 |
| T43 | argocd | `1.8.7` | `[v1] <= 1.8.7` | AFFECTED | 루트 모듈 = v0/v1 |
| T44 | harbor | `2.13.4` | `>= 2.13.0+incompatible, < 2.13.5+incompatible` | AFFECTED | Go +incompatible 제거 후 비교(OSV GO-2026-4876) |
| T45 | harbor | `2.14.3` | `>= 2.13.0, < 2.13.5 \|\| >= 2.14.0, < 2.14.3` | NOT_AFFECTED | GHSA-prh4 |
| T46 | harbor | `2.15.0-rc4` | `< 2.15.0` | AFFECTED | rc |
| T47 | gitea | `1.25.4` | `< 1.25.5` | AFFECTED | GHSA-v8f2 |
| T48 | gitea | `28.0.0` | `< 1.27.1` | NOT_AFFECTED | 1.x → 28.x 메이저 점프(수치 비교로 처리) |
| T49 | gitea | `1.22.0-dev` | `< 1.22.0-rc0` | AFFECTED | dev < rc0 |
| T50 | dependency-track | `5.0.0-rc.5` | `< 5.0.0` | AFFECTED | rc.N |
| T51 | dependency-track | `4.14.7` | `>= 4.14.0, < 4.14.7 \|\| >= 5.0.0, < 5.2.2` | NOT_AFFECTED | 병행 라인 |
| T52 | dependency-track | `5.2.1` | `>= 4.14.0, < 4.14.7 \|\| >= 5.0.0, < 5.2.2` | AFFECTED | 병행 라인 |
| T53 | kubernetes | `latest` | `< 1.36.0` | UNKNOWN | 파싱 불가 입력 |
| T54 | kubernetes | `1.36.0` | `< stable` | UNKNOWN | 파싱 불가 경계 |
| T55 | kubernetes | `1.36.0-rc.1` | `< 1.36.0-rc.1` | NOT_AFFECTED | 프리릴리스끼리 같음 |
| T56 | argocd | `3.4.0-rc10` | `>= 3.4.0-rc2, < 3.4.0-rc9` | NOT_AFFECTED | rc 번호 수치 비교(rc10 > rc9) |

## 미확인·위험

- **SonarQube Server(유료, 연도 버전 `2025.x` LTA 등)**: 이번에 확인한 `SonarSource/sonarqube` 태그는 Community Build와 구버전(9.9, 10.x)뿐이다. Server 버전 체계와 그 취약점 범위 표기는 **미확인**(외부 지식 기반 추측). 우선 `UNKNOWN` 처리를 권장.
- **gitea 28.0.0 점프의 의미**: 태그로 관측만 했고 공식 공지(버전 정책 변경 사유)는 **미확인**. 공지 범위가 1.x 표기로 28.x를 가리키는 경우가 생기면 규칙 6을 다시 봐야 한다.
- **GHSA `||` 표기**: 이번에 본 GHSA REST 응답은 모두 엔트리 분리(OR)였고, 한 문자열 안의 `||`는 관측하지 못했다(npm 계열 표기로 추정). 파서는 둘 다 지원하도록 했다.
- **GitLab 취약점 소스**: GitLab 본체는 GHSA 패키지가 아니라 NVD/GitLab 자체 공지 중심(이번엔 NVD CVE-2023-7028만 확인). GitLab 공지 본문의 영향 범위 표기 형식은 **미확인**.
- **NVD 지연**: 2025년 이후 CVE 일부가 `Deferred`(범위 없음)였다(CVE-2025-4563, CVE-2025-30086). NVD만으로는 판정 공백이 생긴다.
- **`prerelease` 비교의 사전순 한계**: `dev`와 `alpha`/`beta`가 한 도구에 섞이면 사전순이 실제 순서와 어긋난다(`dev` > `beta`). 9개 도구에서는 관측되지 않았다.
- **공개 API `limit` 상한**: `limit=50`이 20으로 잘린다. 버전 목록 전체가 필요하면 페이지를 넘겨야 한다(계약 확인은 architect 몫).

## 권장안

1. 엔진은 위 `Version`/`Interval` 모델과 3값 판정을 그대로 구현하고, 순수 semver 라이브러리는 쓰지 않는다(4자리·2자리·`-ee`·`+k3sN`에서 틀림). 비교 로직은 수십 줄이면 충분하다.
2. 서버(취약점 서비스)는 소스별 원문을 그대로 주지 말고 **`Interval` 목록 + 한정자 + `patched`**로 정규화해 내려준다. 그래야 브라우저 엔진이 소스별 분기 없이 판정한다. 이 형식의 계약화는 architect에 요청.
3. 위 56개 벡터를 엔진 단위 테스트의 기본 세트로 쓴다. `UNKNOWN`은 화면에서 "판정 불가 + 사유"로 보여준다(사유 코드: `UNPARSABLE`, `PARTIAL_VERSION`, `MISSING_EDITION`, `PATCH_GAP`, `TRACK_MISMATCH`, `NO_RANGE_DATA`).
4. 사용자 입력 UI는 도구별 정식 자릿수를 안내하고(GitLab은 에디션 선택 포함) 부분 버전을 허용하되 `UNKNOWN` 가능성을 표시한다.
