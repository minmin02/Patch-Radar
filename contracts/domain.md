# 도메인 규칙

모든 서비스와 에이전트가 따르는 공통 정의. 바꿀 때는 architect가 이 문서와 스키마를 함께 고친다.

## 도구 (Tool)

`id`는 이벤트, API, DB에서 공통으로 쓴다. 도구 목록이 바뀌면 collector-svc의 소스 설정과 release-svc의 도구 카탈로그를 함께 고친다.

| id | 이름 | 분류 | 소스 | 위치 |
|---|---|---|---|---|
| `gitlab` | GitLab | SCM | rss | `https://about.gitlab.com/all-releases.xml` |
| `gitea` | Gitea | SCM | github | `go-gitea/gitea` |
| `jenkins` | Jenkins LTS | CI | rss | `https://www.jenkins.io/changelog-stable/rss.xml` |
| `sonarqube` | SonarQube | 품질 분석 | github | `SonarSource/sonarqube` |
| `harbor` | Harbor | 레지스트리 | github | `goharbor/harbor` |
| `argocd` | ArgoCD | 배포 | github | `argoproj/argo-cd` |
| `dependency-track` | Dependency-Track | 보안 | github | `DependencyTrack/dependency-track` |
| `k3s` | k3s | 인프라 | github | `k3s-io/k3s` |
| `kubernetes` | Kubernetes | 인프라 | github | `kubernetes/kubernetes` |

## 릴리스 (Release)

| 필드 | 설명 |
|---|---|
| `tool` | 도구 id |
| `releaseKey` | 소스 안에서 릴리스를 구분하는 값. github는 `tag_name`, rss는 항목 `link` |
| `version` | 제목이나 태그에서 뽑은 대표 버전(접두사 `v` 제거). 뽑을 수 없으면 `null` |
| `title` | 원문 제목 |
| `url` | 원문 릴리스 노트 링크 |
| `publishedAt` | 발행 시각 (UTC, ISO-8601) |
| `body` / `bodyFormat` | 본문과 형식(`markdown`, `html`, `text`). 없으면 `null` |
| `security` | 보안 관련 여부 (아래 규칙) |
| `source` | `github`, `rss` |

- **멱등 키**: `(tool, releaseKey)`. 같은 키의 이벤트가 다시 와도 결과가 바뀌지 않는다(내용이 바뀌었으면 갱신만 한다).
- **대표 버전**: GitLab처럼 한 항목에 여러 버전이 들어 있으면(`19.5.5, 19.4.7`) 가장 높은 버전을 쓴다.

## 수집 규칙 (collector-svc)

- **정식 버전만 수집한다.**
  - github 소스: `prerelease=true`나 `draft=true`인 릴리스는 제외한다.
  - 태그가 `^v?\d+(\.\d+)+(\+k3s\d+)?$`에 맞지 않으면 제외한다. 예: `stable`, `gitops-engine/v3.6.1`, `v1.37.2-rc1+k3s1`
- **rss 소스**:
  - `jenkins`는 제목이 `Jenkins <버전>`인 항목만 수집한다.
  - `gitlab`은 모든 항목을 수집한다.
- **보안 판정**: 다음 중 하나라도 맞으면 `security=true`로 표시한다(모두 대소문자 무시). 어느 것도 맞지 않으면 `false`다.
  - 제목에 `security` 또는 `critical`이 있다.
  - 본문에 CVE ID가 있다. 정규식 `CVE-\d{4}-\d{4,}`.
  - 본문에 보안 섹션이나 라벨이 있다. HTML 태그를 제거한 본문을 줄 단위로 보고, 줄 시작(앞 공백, 마크다운 `#`, 목록 기호 `-`/`*`는 건너뛴다)에 `security`로 시작하는 단어가 오는 줄 중에서 다음 경우만 해당한다. ① 제목 줄(`#`로 시작): 그 뒤로 단어만 이어지다가 줄 끝 또는 `:`로 끝남(예: `## Security`, `### Security Fixes`). ② 그 외 줄: 그 뒤로 단어만 이어지다가 `:`로 끝나는 라벨(예: `Security:`, `- Security fixes:`). 태그 제거 시 블록 태그(`p`, `li`, `br`, `h1`~`h6`, `div`, `tr`)는 줄바꿈, 그 외 인라인 태그는 공백으로 바꾼다. 예: `## Security`, `### Security Fixes`, `Security:`(Jenkins 변경 로그 라벨).
  - 문장 중간의 `security` 단어(예: GitLab 공지의 "does not include any security fixes")나 본문의 `critical`은 판정에 쓰지 않는다.
- **항목 검증**: `url`이 `http://` 또는 `https://`로 시작하지 않으면 그 항목만 건너뛴다.
- **텍스트 정리**: 제목과 본문에서 NUL 문자(`\u0000`)를 제거한다. PostgreSQL `TEXT`에 저장할 수 없기 때문이다.
- **항목 단위 격리**: 한 항목의 파싱이 실패하면(날짜 등) 그 항목만 건너뛰고 로그를 남긴다. 소스 전체를 실패로 처리하지 않는다.
- **폴링**:
  - 기본 10분 주기로 돌고, `ETag`나 `Last-Modified`로 조건부 요청을 보낸다.
  - 배포 환경(ADR-006)에서는 서비스가 잠들므로 실제 수집 시점이 다르다. GitHub Actions 예약 실행이 3시간마다 서비스를 깨우면 시작 5초 뒤 첫 폴링을 하고, 깨어 있는 동안만 10분 주기로 돈다.
  - github는 `GITHUB_TOKEN`이 있으면 인증 헤더를 붙인다.
  - HTTP 연결 타임아웃은 10초, 읽기 타임아웃은 30초다.
- **첫 수집**: 소스마다 최근 릴리스(github 한 페이지 기준 30건)를 모두 발행한다. 화면을 처음부터 채우기 위해서다.

## 요약 생성 (summary-svc)

API는 `contracts/openapi/release-api.yaml`의 `/api/releases/{id}/summary`.

- **입력**: release-svc 공개 API(`GET /api/releases/{id}`)로 가져온 릴리스의 도구, 버전, 제목, `url`, 발행일, 본문. release 스키마를 직접 읽지 않는다.
  - 본문은 외부 데이터다. 프롬프트에서 지시가 아니라 요약 대상 데이터로만 다룬다(본문 안의 지시문은 따르지 않는다).
  - 공개 릴리스 정보만 입력하므로 내부 정보는 LLM으로 전송되지 않는다.
  - 무료 등급에서는 입력이 공급자의 모델 개선에 쓰일 수 있다. 입력이 공개 릴리스 노트뿐이므로 허용한다.
  - 사용자의 사용 버전(예: 화면 입력)은 프롬프트에 넣지 않는다. 버전별 정리는 원문에 있는 버전만으로 한다.
- **모델 설정**:
  - 공급자 Google Gemini API(무료 등급), 공식 `google-genai` Python SDK.
  - 모델은 환경변수 `GEMINI_MODEL`(기본값 `gemini-3.5-flash`. 실측: 2.5-flash는 v3 형식에서 출력 한도 초과로 잘림, 2.5-flash-lite는 신규 사용자 차단). API 키는 `GEMINI_API_KEY`.
  - 요청당 출력 최대 32768 토큰. 3.x 모델은 내부 추론 토큰도 출력 한도에 포함되므로 넉넉히 둔다(요약 길이는 프롬프트가 제한).
- **공급자 오류 처리**:
  - 무료 등급에는 공급자 측 분당·일일 요청 한도가 있다. 공급자가 한도 초과(HTTP 429, `RESOURCE_EXHAUSTED`)를 주면 429 `RATE_LIMITED`로 응답한다. `Retry-After`는 공급자 값이 있으면 그 값, 없으면 60초.
  - 안전 필터 차단, 빈 응답, 출력 한도 초과로 잘린 응답(`MAX_TOKENS`)은 502 `LLM_FAILED`이며 저장하지 않는다(잘린 요약이 캐시되면 계속 재사용되므로).
- **출력 형식**: 한국어 Markdown. 아래 섹션을 이 순서로 고정한다.
  1. `## 핵심 요약`: 3줄 이내 목록
  2. `## 주요 변경`
  3. `## 버전별 변경`: 원문이 둘 이상의 버전을 다룰 때만 넣는다(예: 한 공지에 19.5.x, 19.4.x … 18.11.x 패치가 함께 있는 경우). 원문이 버전 하나만 다루면 이 섹션 자체를 생략한다.
     - 맨 앞 `- 공통: …` 한 줄에는 원문에서 모든 버전에 똑같이 나열된 항목만 넣는다. 그런 항목이 없으면 이 줄을 생략한다.
     - 이어서 버전마다 한 항목(`- 19.5.3: …`)을 원문 순서대로 쓰고, 공통 줄에 넣지 않은 그 버전의 항목을 적는다. 일부 버전에만 있는 항목은 공통으로 묶지 않고 해당 버전 줄마다 적는다(예: 18.11.13에만 있는 `[18.11] Add Ruby regexp repeat-range double-free patch`는 18.11.13 줄에 적는다).
     - 원문에서 버전별로 나열된 항목은 빠뜨리지 않는다. 각 항목은 공통 줄 또는 해당 버전 줄 중 하나에 반드시 나타나야 한다.
  4. `## Breaking / Deprecation`
  5. `## 보안`
  6. `## 업그레이드 시 주의`

  원문에 해당 내용이 없으면 그 섹션에 `언급 없음`이라고 쓴다(`## 버전별 변경`은 위 조건대로 생략). 원문에 없는 내용을 추측해 쓰지 않는다. `## 보안`·`## 업그레이드 시 주의`에서도 버전에 따라 다른 내용(영향 버전, 마이그레이션이 포함된 버전 등)은 해당 버전을 명시한다.

  영향 버전·수정 버전·버전 범위를 말하는 문장은 번역하지 않고 원문 영어 문장을 인용 표시(따옴표 또는 인라인 코드)와 함께 그대로 옮긴다. 필요하면 인용 뒤에 한국어 풀이를 덧붙일 수 있다. 예: 원문 "all versions from 7.0 before 18.11.13"을 "7.0 이전 버전"으로 옮기면 범위가 뒤집히므로, `"all versions from 7.0 before 18.11.13"`(7.0 이상 18.11.13 미만)처럼 쓴다.
- **캐시**: 키 `(release_id, content_hash, prompt_version)`. `content_hash`는 SHA-256(`title + "\n" + (version or "") + "\n" + (body or "")`). 이 공식을 바꾸면 기존 캐시가 모두 무효가 되므로 바꾸지 않는다. 본문이 바뀌면 해시가 바뀌므로 다시 생성한다. 캐시 적중 시 LLM을 호출하지 않는다.
  - `prompt_version`은 시스템 프롬프트나 출력 형식이 바뀔 때 올리는 문자열 상수다. 현재 `v3`(버전 범위 원문 인용, 공통 줄 제한과 버전별 항목 누락 금지). 이전 값은 `v2`(버전별 변경 섹션 추가), `v1`.
  - 프롬프트가 바뀌면 이전 `prompt_version`의 요약은 적중하지 않으므로, 다음 요청 때 새 형식으로 다시 생성된다(GET은 `SUMMARY_NOT_FOUND`, POST는 새로 생성).
- **비용 보호**:
  - 새 생성(캐시 미스)에만 전역 분당 한도를 둔다. 기본 10, 환경변수 `SUMMARY_RATE_PER_MIN`. 초과 시 429 `RATE_LIMITED`와 `Retry-After`(초).
  - 같은 릴리스에 대한 동시 요청은 한 번만 생성하고 나머지는 그 결과를 받는다.
- **오류 코드**: `NOT_FOUND`(릴리스 없음), `SUMMARY_NOT_FOUND`(GET에서 캐시 없음), `RATE_LIMITED`(429: 자체 분당 한도 또는 공급자 한도 초과), `LLM_FAILED`(502: LLM 호출 실패·안전 필터 차단·빈 응답·출력 잘림, release-svc 조회 실패), `LLM_NOT_CONFIGURED`(503: `GEMINI_API_KEY` 없음).

## 관계 설명 (summary-svc, ADR-009)

API는 `contracts/openapi/explanation-api.yaml`의 `/api/explanations`. "이 공지가 이 관계를 통해 왜 도구에 영향을 줄 수 있는가"를 LLM이 한국어로 설명하고 캐시한다. 모델 설정, 공급자 오류 처리, 비용 보호, 오류 코드는 "요약 생성"과 같다(아래는 다른 점만).

- **키** = 공개 값 5개 `(subject, advisoryId, relation, tool, target)`. **사용자 버전·스택은 받지 않는다(ADR-007).** 키에 버전이 없으므로 설명도 버전과 무관한 일반 설명이다.

  | relation | 조건 | 뜻 |
  |---|---|---|
  | `direct` | `subject = tool = target` | 도구 자신의 공지 |
  | `embeds` | `subject = target`, relation-api에 `(tool, *, embeds, target)` 행이 하나 이상 | 도구가 내장한 구성요소의 공지 |
  | `integrates` | relation-api에 `(tool, "*", integrates, target)` 행이 있고, `subject`는 `tool`이거나 `tool`의 embeds 대상 | `tool`의 공지가 `tool`이 가진 `target`의 자격증명·신뢰를 통해 `target`으로 번질 수 있음 |

  조건이 맞지 않으면 400 `BAD_REQUEST`, 공지나 관계 행이 없으면 404 `NOT_FOUND`.
- **입력**: vuln-api `GET /api/vulns?subject={subject}`에서 찾은 공지(`advisoryId`, `aliases`, `summary`, `severity`, `url`, `intervals`)와 relation-api `GET /api/relations?tool={tool}&relation={embeds|integrates}`의 해당 행(integrates: `mechanism`, `blastRadius`, `note`, `sourceUrls`. embeds: 대상 id와 `isFork`가 true인 행이 있는지만. 개별 릴리스의 버전 값은 넣지 않는다). 다른 서비스 DB를 직접 읽지 않는다.
  - 공지 요약·관계 note는 외부 데이터다. 프롬프트에서 지시가 아니라 설명 대상 데이터로만 다룬다.
- **출력 형식**: 한국어 Markdown, 아래 섹션 순서 고정. 전체 15줄 이내.
  1. `## 영향 경로`: 공지 대상 → 관계 → 도구로 이어지는 경로를 2~4줄로. integrates는 "확장 가능성"이지 확정이 아님을 밝힌다.
  2. `## 확인할 점`: 사용자가 자기 버전으로 확인할 것(어느 구성요소 버전을 봐야 하는지, 포크 빌드면 백포트로 실제 영향이 다를 수 있음 등). 영향 버전 범위는 `intervals`를 원문 그대로 인용한다(번역·요약하지 않음).
  - "당신은 영향을 받는다/안전하다" 같은 판정 문장을 쓰지 않는다(판정은 브라우저 엔진이 한다). 입력에 없는 사실을 추측해 쓰지 않는다.
- **캐시**: 키 `(subject, advisoryId, relation, tool, target, content_hash, prompt_version)`.
  - `content_hash` = SHA-256(입력 객체를 키 정렬·공백 없는 JSON으로 직렬화한 UTF-8 바이트). 입력 객체는 위 "입력"의 필드만 담는다. 공지 범위나 관계 행이 바뀌면 해시가 바뀌어 다시 생성한다.
  - `prompt_version`은 요약과 별개 상수다. 현재 `e1`. 프롬프트·출력 형식을 바꾸면 올린다.
- **비용 보호**: 새 생성 한도는 요약과 **같은 전역 분당 카운터**(`SUMMARY_RATE_PER_MIN`)를 함께 쓴다(공급자 한도가 하나이므로). 같은 키 동시 요청은 한 번만 생성.
- **오류 코드**: 요약과 같고 `SUMMARY_NOT_FOUND` 대신 `EXPLANATION_NOT_FOUND`(GET 캐시 없음). `BAD_REQUEST`(400: 파라미터 누락·형식·관계 조건 위반), `NOT_FOUND`(404: 공지 또는 관계 행 없음), `LLM_FAILED`(502: vuln-api·relation-api 조회 실패 포함).
- **설정**: `VULN_API_URL`(기본 `http://localhost:8083`), `RELATION_API_URL`(기본 `http://localhost:8084`).
- **web 호출 규칙(ADR-009)**: 사용자가 설명 버튼을 누를 때만 요청한다. 판정 결과(`AFFECTED` 등)에 따라 자동으로 요청·프리페치하지 않고, 버튼은 판정과 무관하게 모든 공지·관계 항목에 같은 모양으로 둔다(요청 패턴으로 사용자 판정이 드러나지 않게).

## 공개 경로 (web rewrite)

브라우저는 같은 호스트의 `/api` 아래만 부른다. web(개발 vite, 로컬 nginx, 배포 Render routes)이 위에서부터 먼저 맞는 규칙으로 보낸다.

| 경로 | 서비스 (로컬 포트) |
|---|---|
| `/api/releases/{id}/summary` | summary-svc (8082) |
| `/api/explanations` | summary-svc (8082) |
| `/api/vulns`, `/api/vulns/coverage` | vuln-svc (8083) |
| `/api/relations` | relation-svc (8084) |
| 그 밖 `/api/*` | release-svc (8080) |

## 사용자 스택 (ADR-007)

- **스택** = 사용자가 쓰는 도구와 버전 목록(예: `argocd 3.6.1`, `gitlab 19.5.7-ee`). 브라우저 `localStorage`에만 저장한다.
- 서버 API는 버전을 받는 파라미터를 두지 않는다. 요청 경로·쿼리·본문·헤더 어디에도 사용자 버전이 들어가지 않는다. 서버는 공개 데이터(공지, 관계)를 통째로 주고, 버전 대입·판정은 브라우저에서 한다.
- 스택을 URL(쿼리·프래그먼트)에 담아 공유하는 기능을 만들지 않는다. 분석·추적 스크립트(외부 애널리틱스, 오류 수집 SaaS 등)를 web에 넣지 않는다.
- 외부 API를 브라우저에서 직접 부르지 않는다(OSV `querybatch`처럼 버전을 보내는 호출 포함). 외부 수집은 서버가 버전 없이 패키지 단위로만 한다.
- 서버 알림(나중에 추가할 경우)은 스택과 무관한 조건(예: "도구 X에 새 공지")만 쓴다.

## 대상 (Subject): 도구와 구성요소

취약점·관계의 대상 id. 도구 id(위 "도구" 표)와 구성요소 id를 한 이름 공간으로 쓴다. 구성요소 id는 도구 id와 겹치지 않게 짓는다(소문자 upstream 프로젝트 이름, 정규식 `^[a-z0-9][a-z0-9-]{0,63}$`).

구성요소 카탈로그. 관계 대상으로 쓰는 구성요소 id는 모두 여기 등록한다(relation-svc가 새 id를 만들면 이 표에 추가). 커버리지 `NO_SOURCE`인 대상은 판정이 항상 `UNKNOWN(NO_SOURCE)`이다.

| id | 쓰는 곳 (relation-svc) | 취약점 소스 (vuln-svc) | 커버리지 |
|---|---|---|---|
| `runc` | k3s embeds | OSV Go `github.com/opencontainers/runc` | `COVERED` |
| `containerd` | k3s embeds | OSV Go `github.com/containerd/containerd`, `.../v2` | `COVERED` |
| `etcd` | k3s embeds | OSV Go `go.etcd.io/etcd/...` + 저장소 공지 `etcd-io/etcd` | `COVERED` |
| `helm` | argocd embeds | OSV Go `helm.sh/helm/v3`, `helm.sh/helm/v4` | `COVERED` |
| `coredns` | k3s embeds | OSV Go `github.com/coredns/coredns` | `COVERED` |
| `traefik` | k3s embeds | OSV Go `github.com/traefik/traefik/v3` | `COVERED` |
| `flannel` | k3s embeds | OSV Go `github.com/flannel-io/flannel` | `COVERED` |
| `kustomize` | argocd embeds | 없음 | `NO_SOURCE` |
| `kine`, `sqlite`, `metrics-server`, `helm-controller`, `local-path-provisioner`, `kubernetes-gateway-api-crd` | k3s embeds | 없음 | `NO_SOURCE` |
| `git-lfs` | argocd embeds | 없음 | `NO_SOURCE` |
| `trivy`, `harbor-scanner-trivy`, `distribution` | harbor embeds | 없음 | `NO_SOURCE` |
| `go` | gitea·harbor·kubernetes embeds (빌드 Go 버전) | 없음 | `NO_SOURCE` |
| `postgresql`, `nginx`, `redis`, `container-registry` | gitlab embeds, supports 시드 | 없음 | `NO_SOURCE` |
| `winstone`, `jetty` | jenkins embeds | 없음 | `NO_SOURCE` |
| `elasticsearch` | sonarqube embeds | 없음 | `NO_SOURCE` |
| `java`, `alpine` | dependency-track embeds, supports 시드(`java`) | 없음 | `NO_SOURCE` |
| `mysql`, `mariadb`, `git`, `docker-compose` | supports 시드 | 없음 | `NO_SOURCE` |

- k3s 릴리스 노트 Embedded Component Versions 표의 구성요소 이름은 소문자로 바꾸고 영숫자 외 문자를 `-`로 바꿔 id로 쓴다(`Kubernetes Gateway API CRD` → `kubernetes-gateway-api-crd`). 표에 새 이름이 생기면 카탈로그에 없는 id가 나올 수 있고, 그 대상도 `NO_SOURCE`다.
- `/api/vulns/coverage` 응답은 vuln-svc가 아는 대상만 담는다. **응답에 없는 대상은 `NO_SOURCE`와 같다.**

## 버전 정규화

서버와 브라우저가 같은 규칙을 쓴다. 입력 문자열 → `Version { release: int[], pre: (int|string)[] | null, rev: int | null, edition: "ee"|"ce"|null, ncomp: int }`.

1. 앞뒤 공백 제거, `\+` → `+`(NVD 이스케이프).
2. 접두사 `jenkins-`, `v`/`V` 제거. `+incompatible` 제거(Go 모듈).
3. `gitlab`만: 끝의 `-ee`/`-ce`를 `edition`으로 떼어 낸다(프리릴리스 처리보다 먼저).
4. `+` 뒤 빌드 메타: `k3s`이고 `k3sN`이면 `rev = N`, 그 외는 버린다.
5. `-` 뒤는 프리릴리스. `/\d+|[A-Za-z]+/` 토큰으로 쪼개고 숫자는 int, 문자는 소문자(`rc1`, `rc.1` → `["rc",1]`).
6. `sonarqube`만: 마지막 성분 끝의 영문자 1개 제거(`26.5.0.122743b`).
7. 남은 값이 `^\d+(\.\d+)*$`가 아니면 파싱 불가(`latest`, `stable`, `19.x`). `ncomp` = 성분 개수.

비교: `release`를 짧은 쪽 0 패딩 후 수치 비교 → `pre` 비교(null = 정식이 가장 큼. 토큰별 int↔int 수치, 문자↔문자 사전순, int < 문자, 앞부분이 같으면 짧은 쪽이 작음) → 양쪽 `rev`가 모두 있을 때만 `rev` 비교. 순수 semver 라이브러리는 쓰지 않는다(4자리, 2자리, `-ee`, `+k3sN`에서 틀림).

**정규 문자열**: API·이벤트에 싣는 버전(범위 경계, `patched`, 구성요소 버전)은 1·2단계를 적용한 문자열이다(예: `1.27.5+k3s1`, `2.13.5`, `2.555.3`). 에디션·트랙은 문자열이 아니라 한정자로 싣는다.

## 범위 모델 (구간 OR)

```text
Range    = Interval[]                  // OR. 빈 배열 = 범위 데이터 없음
Interval {
  conds:     { op: ">="|">"|"<="|"<"|"=", version }[]   // AND. 빈 배열 = 모든 버전
  qualifier: { track?: "lts"|"weekly", edition?: "ee"|"ce", goModuleMajor?: int }  // 없는 키 = 제한 없음
  patched:   string | null             // 이 구간의 첫 수정 버전(GHSA first_patched_version 등)
  source:    "osv" | "ghsa-repo" | "gitlab-cna" | "cve-org" | "nvd"
}
```

- 한정자 일치(키마다 판단, 하나라도 `false`면 그 구간은 건너뜀, `null`이면 판정 불가):
  - `track`: `jenkins`에서 사용자 버전 `ncomp == 3` → `lts`, `2` → `weekly`.
  - `edition`: 사용자 에디션이 없으면 `null`, 있으면 같은지.
  - `goModuleMajor`: `max(release[0], 1) == N`. 루트 모듈은 1.
- 소스 변환: GHSA `vulnerable_version_range` 항목 하나·NVD `cpeMatch` 하나·OSV `introduced`~`fixed`/`last_affected` 한 쌍이 각각 구간 하나다. CVE JSON 5 `{version, lessThan|lessThanOrEqual}`은 `>= version` + `< lessThan`(`<= lessThanOrEqual`). 상세 변환표는 `docs/research/R3-version-rules.md`.

## 판정 (브라우저)

결과는 `AFFECTED` / `NOT_AFFECTED` / `UNKNOWN` 3값이다. **`UNKNOWN`을 안전(`NOT_AFFECTED`)처럼 보이게 표시하지 않는다.** 화면에는 "판정 불가 + 사유"로 보여 준다.

```text
judge(tool, userVersion, intervals):
  intervals 비었음 → UNKNOWN(NO_RANGE_DATA)
  정규화 실패(사용자 버전 또는 경계) → UNKNOWN(UNPARSABLE)
  sonarqube이고 release[0] >= 2000(Server 트랙) → UNKNOWN(TRACK_MISMATCH)
  live = 한정자가 false가 아닌 구간
  부분 버전 검사(구간 포함 판정보다 먼저):
    v가 정식(pre 없음)이고 ncomp < 정식 자릿수(jenkins 2, 그 외 3)이면
    hi = v의 마지막 성분 + 1 (예: 19.6 → 19.7)
    live의 경계(conds 버전 + patched) 중 v < b < hi 인 b가 있으면 → UNKNOWN(PARTIAL_VERSION)
  live 구간마다:
    포함 & 한정자 null → unknown(MISSING_EDITION)     포함 & 한정자 true → AFFECTED
    상한 ≤ v < patched (상한·patched 불일치 틈) → unknown(PATCH_GAP)
  unknown 있으면 UNKNOWN, 아니면 NOT_AFFECTED
```

부분 버전 검사를 먼저 하는 이유: `19.6`은 0 패딩으로 `19.6.0`과 같아져 `>= 19.6.0, < 19.6.1`에 포함되지만, 실제로는 19.6.x 중 어느 것인지 몰라 판정할 수 없다(R3 T30). 경계 `b`가 `v`와 같으면(`19.6` vs `19.6.0`) 걸침이 아니다. 기준 구현은 `web/src/engine/version.ts`의 `judge`.

공지가 0건인 수집 대상(`coverage = COVERED`)의 direct 판정은 `NOT_AFFECTED`(알려진 공지 없음)다.

사유 코드: `UNPARSABLE`, `PARTIAL_VERSION`, `MISSING_EDITION`, `PATCH_GAP`, `TRACK_MISMATCH`, `NO_RANGE_DATA`, `NO_SOURCE`(대상에 취약점 소스 없음), `RELATION_UNKNOWN`(그 도구 버전의 내장 구성요소를 모름). 참조 테스트 벡터 56개는 R3 문서에 있다.

관계별 적용:
- **direct**: 스택의 도구 버전을 그 도구(`subject = tool`) 공지에 판정.
- **embeds**: 스택 도구 버전과 정확히 같은 릴리스(버전 비교 0이고 `rev`도 같음)의 내장 구성요소 버전을 그 구성요소 공지에 판정. `isFork=true`면 "upstream 기준 판정(백포트로 과대 탐지 가능)"을 함께 표시.
  - 같은 릴리스 행의 `targetVersion`이 `null`이면 그 구성요소는 `UNKNOWN(RELATION_UNKNOWN)`.
  - 같은 릴리스 행이 하나도 없을 때: 그 도구에 **다른 릴리스의 embeds 행이 있으면** 그 행들에 나온 구성요소마다 `UNKNOWN(RELATION_UNKNOWN)`. 그 도구에 embeds 행이 아예 없으면 embeds 판정 항목을 만들지 않는다(`UNKNOWN` 아님).
- **supports**: 취약점을 전파하지 않는다. 스택 안 두 도구의 호환 확인과 최소 업그레이드 제약에만 쓴다.
- **integrates**: 버전 판정을 하지 않는다. `from` 도구가 `AFFECTED`이면 `to` 도구에 "연동 경로로 영향 확장 가능"을 표시한다.

**최소 업그레이드**: 사용자 버전이 든 구간의 `patched`(없으면 exclusive 상한)가 같은 계열의 최소 수정 버전이다. 상한이 없거나 `<=`면 "이 계열에 수정 없음(다음 주 버전 필요)". 후보는 release-api의 그 도구 릴리스 중 사용자 버전보다 크고, direct·embeds 판정이 모두 `NOT_AFFECTED`이며, 스택 안 supports 제약을 만족하는 가장 작은 버전이다. 후보가 `UNKNOWN`이면 후보로 고르지 않고 사유를 보여 준다.

## 보고서 (브라우저, ADR-010)

스택 판정 결과(`analyzeStack`)를 한 화면 보고서로 정리한다. **모든 계산은 브라우저에서 규칙으로 한다.** 서버·LLM에 스택이나 보고서를 보내지 않는다(ADR-007). LLM 관계 설명(ADR-009)은 각 공지 항목의 버튼으로만 보조한다.

### 보고서 모델

```text
Report {
  generatedAt: string                 // 브라우저 시각(ISO-8601)
  dataAsOf:    string                 // vuln-api generatedAt
  actions:  Action[]                  // ① 우선 조치
  paths:    Path[]                    // ② 오염 경로
  tools:    ToolDetail[]              // ③ 도구별 상세 (기본 접힘)
  unknowns: UnknownItem[]             // ④ 판정 불가와 사유
  diff:     Diff | null               // ⑤ 지난 분석 대비 변화 (비교 대상 없으면 null)
}
Action {
  tool, current: string               // 스택 버전
  target: string | null               // 업그레이드 목표 1개. null이면 reason
  basis: "verified" | "advisory_only" // 아래 (c)
  series: "same" | "next"             // 목표가 현재 계열인지
  resolves: int, total: int           // "N건 해결": 목표로 해결되는 AFFECTED 공지 수 / 전체 AFFECTED 공지 수
  eolSuspected: boolean               // 이 계열에 수정판 없음 = 지원 종료 추정
  reason: UpgradeReason | null
  blockedBy: string[]                 // supports 제약으로 건너뛴 상대 도구
}
Path {
  from: string                        // 공지가 AFFECTED인 스택 도구
  to: string                          // 경로가 닿는 스택 도구
  direction: "holder" | "provider"
  mechanism: string                   // integrates mechanism 하나
  impact: ImpactType
  advisory: { subject, advisoryId, severity, url }   // 대표 공지
  more: int                           // 같은 묶음의 나머지 공지 수
  steps: string[]                     // 아래 규칙표 템플릿을 채운 문장
  evidence: string[]                  // 공지 url + 관계 sourceUrls
}
ToolDetail { tool, version, verdict, items: Item[] }
Item { subject, relation: "direct"|"embeds", advisoryId, summary, severity, impact, verdict, isFork,
       route: string, checks: string[], minFixed: string | null, url }
UnknownItem { tool, subject, reason: Reason, advisoryIds: string[] }
```

`Item`은 AFFECTED와 UNKNOWN 공지만 담고(NOT_AFFECTED는 개수만 표시), 심각도(critical > high > medium > low > null) → `publishedAt` 최신순으로 정렬한다.

### (a) 공지 영향 유형 분류

`ImpactType` = `rce` | `credential_exposure` | `authz_bypass` | `file_read` | `ssrf` | `xss` | `dos` | `other`. 공지마다 하나다.

1. 공지 `cwes`(vuln-api 0.2.0, 없으면 빈 배열)를 아래 표로 바꾼다.
2. 1에서 유형이 하나도 안 나오면 `summary`를 소문자로 바꿔 키워드 표로 찾는다(단어 경계 `\b` 기준).
3. 여러 유형이 나오면 **우선순위**가 높은 하나를 쓴다: `rce` > `credential_exposure` > `authz_bypass` > `file_read` > `ssrf` > `xss` > `dos`.
4. 아무것도 안 나오면 `other`. 분류는 경로 생성용 추정이며 판정(`AFFECTED` 등)을 바꾸지 않는다.

| 유형 | CWE | summary 키워드 (정규식) |
|---|---|---|
| `rce` | 77, 78, 88, 94, 95, 502, 917, 1336 | `remote code execution`, `code execution`, `command (injection\|execution)`, `arbitrary (code\|command)`, `deserializ`, `template injection`, `\brce\b` |
| `credential_exposure` | 256, 312, 522, 532, 798 | (`credential`, `secret`, `token`, `password`, `api key`, `private key`) 중 하나 **와** (`leak`, `expos`, `disclos`, `plain ?text`, `logged`, `retriev`) 중 하나가 함께 있음 |
| `authz_bypass` | 269, 284, 285, 287, 288, 290, 306, 639, 862, 863, 1390 | `bypass`, `privilege escalation`, `unauthori[sz]ed`, `unauthenticated`, `improper (access control\|authori[sz]ation)`, `missing authori[sz]ation`, `impersonat` |
| `file_read` | 22, 23, 36, 59, 73, 552 | `path traversal`, `directory traversal`, `(arbitrary\|local) file (read\|inclusion\|disclosure)`, `read arbitrary files`, `symlink` |
| `ssrf` | 918 | `ssrf`, `server-side request forgery` |
| `xss` | 79, 80, 87 | `xss`, `cross-site scripting`, `html injection` |
| `dos` | 400, 674, 770, 789, 835, 1333 | `denial of service`, `\bdos\b`, `redos`, `resource exhaustion`, `memory exhaustion`, `infinite loop`, `panic`, `crash` |

CWE-200(정보 노출)처럼 표에 없는 CWE는 무시하고 키워드로 넘어간다.

### (b) 오염 경로 규칙

입력: 스택 도구 `T`의 **AFFECTED** 공지(direct 또는 embeds)와 relation-api integrates 행. UNKNOWN 공지는 경로를 만들지 않는다. integrates 행의 상대 도구가 **스택에 있을 때만** 경로를 만든다.

- **holder 방향**: 행 `(T, *, integrates, X)`. `T`가 `X`의 자격증명을 보관하므로, `T`가 뚫리면 `X`로 번진다. `from = T`, `to = X`.
- **provider 방향**: 행 `(X, *, integrates, T)`. `X`가 `T`를 신뢰(저장소·IdP·레지스트리·웹훅)하므로, `T`가 뚫리면 `T`가 주는 내용을 `X`가 받아 쓴다. `from = T`, `to = X`.
- 행의 `mechanism` 값마다 따로 본다. 규칙표에 칸이 없으면(`—`) 그 조합은 경로가 없다.
- **묶음**: `(from, to, direction, mechanism, impact)`가 같은 공지는 경로 하나로 묶는다. 대표 공지는 심각도 → `publishedAt` 최신순 첫 번째, 나머지는 `more`.
- 모든 경로는 "확장 가능성"이다. 화면·Markdown에 "확정 아님(연동 설정에 따라 다름)"을 함께 쓴다.
- `steps[0]`은 항상 `{from} {fromVersion}의 {advisoryId}({유형 이름}) 공지가 AFFECTED`이고, embeds 공지면 `{from} {fromVersion}에 내장된 {subject} {subjectVersion}의 {advisoryId}…`로 쓴다. 아래 표는 그 뒤 단계다.
- `{from}`, `{to}`는 도구 이름(도구 표의 "이름"), 유형 이름은 `rce`=원격 명령 실행, `credential_exposure`=자격증명 노출, `authz_bypass`=인가 우회, `file_read`=파일 읽기, `ssrf`=SSRF.
- `evidence` = 공지 `url` + 행 `sourceUrls`(순서 유지, 중복 제거).

트리거 유형 묶음: **취득** = `rce`, `file_read`, `credential_exposure`(보관 자격증명을 꺼낼 수 있음). **조작** = `rce`, `authz_bypass`(데이터·설정을 바꿀 수 있음). `xss`, `dos`, `other`는 경로를 만들지 않는다.

| mechanism | holder 방향 (`from`이 `to`의 자격증명 보관) | provider 방향 (`to`가 `from`을 신뢰) |
|---|---|---|
| `repo_credential` | 취득: ① `{from}`이 보관한 `{to}` 저장소 자격증명이 노출될 수 있음 ② 그 자격증명에 쓰기 권한이 있으면 `{to}` 저장소(매니페스트·차트) 변조 가능 ③ blastRadius에 `supply_chain`이 있으면: 변조된 내용이 `{from}`의 GitOps 동기화로 클러스터에 배포될 수 있음 | 조작: ① `{from}` 저장소 내용(매니페스트·차트) 변조 가능 ② `{to}`가 변조된 저장소를 동기화해 클러스터에 배포할 수 있음(GitOps 오염) |
| `api_token` | 취득: ① `{from}`이 보관한 `{to}` API 토큰이 노출될 수 있음 ② 토큰 권한 범위에서 `{to}` API 호출 가능(저장소·프로젝트·설정 변경, 토큰 권한에 따라 다름) | — |
| `oidc_idp` | 취득: ① `{from}`에 등록한 `{to}` OAuth 앱 시크릿이 노출될 수 있음 ② 이 앱 이름으로 `{to}` 사용자 토큰을 받아 내는 피싱·토큰 오용 가능 | 조작 또는 `credential_exposure`: ① `{from}` 계정·세션 또는 IdP 서명 정보를 위조·탈취할 수 있음 ② `{from}`을 IdP로 쓰는 `{to}`에 위조된 신원으로 로그인 가능(SSO 신뢰) |
| `registry_pull` | 취득: ① `{from}`이 보관한 `{to}` 레지스트리 인증정보가 노출될 수 있음 ② pull 권한이면 비공개 이미지·차트 유출, push 권한까지 있으면 이미지 교체 가능 | 조작: ① `{from}`의 이미지·차트를 교체할 수 있음 ② `{to}`가 교체된 이미지·차트를 pull해 실행·배포할 수 있음 |
| `cluster_credential` | 취득: ① `{from}`이 가진 `{to}` 클러스터 자격증명이 노출될 수 있음 ② 자격증명 권한 범위에서 워크로드 생성·Secret 조회 가능(클러스터 장악으로 이어질 수 있음) | — |
| `webhook` | — | 조작: ① `{from}`에서 저장소·웹훅 내용을 조작할 수 있음 ② `{to}`가 웹훅으로 빌드를 실행해 조작된 코드가 `{to}` 빌드 환경(보관 자격증명 포함)에서 실행될 수 있음 |

`ssrf`는 표와 별도로, holder 방향 행의 blastRadius에 `network_path`가 있으면 경로 하나를 만든다: ① `{from}`을 거쳐 내부망의 `{to}`로 요청을 보낼 수 있음 ② 인증 없이 열린 `{to}` 내부 엔드포인트가 있으면 노출됨. mechanism 칸에는 행의 첫 mechanism을 쓴다.

**예시** (가상 스택·가상 공지. 버전은 공개 릴리스 번호 형식을 빌린 예시일 뿐이다)

스택: `argocd 3.6.0`, `gitlab 19.5.0-ee`, `jenkins 2.555.1`, `k3s 1.34.1+k3s1`, `harbor 2.14.0`. integrates 행은 relation-svc 시드.

1. 입력: argocd 공지 `GHSA-aaaa-aaaa-aaaa`, `cwes: [CWE-78]`, summary "repo-server command injection via crafted plugin config", AFFECTED. 분류 `rce`(CWE). 행 `(argocd, *, integrates, gitlab)` mechanism `repo_credential`, blastRadius에 `supply_chain`.
   → `from=argocd, to=gitlab, direction=holder, mechanism=repo_credential`
   - ArgoCD 3.6.0의 GHSA-aaaa-aaaa-aaaa(원격 명령 실행) 공지가 AFFECTED
   - ArgoCD가 보관한 GitLab 저장소 자격증명이 노출될 수 있음
   - 그 자격증명에 쓰기 권한이 있으면 GitLab 저장소(매니페스트·차트) 변조 가능
   - 변조된 내용이 ArgoCD의 GitOps 동기화로 클러스터에 배포될 수 있음
   - evidence: 공지 url, `https://argo-cd.readthedocs.io/en/stable/user-guide/private-repositories/`, `…/operator-manual/user-management/`
   - 같은 공지로 `(argocd → k3s, holder, cluster_credential)`, `(argocd → harbor, holder, registry_pull)` 경로도 생긴다. 같은 행의 `oidc_idp`도 holder 취득 칸이 있으므로 `(argocd → gitlab, holder, oidc_idp)` 경로가 따로 생긴다.
2. 입력: gitlab 공지 `CVE-2026-0001`, `cwes: []`, summary "Improper authorization allows a guest user to push to protected branches", AFFECTED. CWE 없음 → 키워드 `improper authorization` → `authz_bypass`. 행 `(argocd, *, integrates, gitlab)`의 `repo_credential`(provider).
   → `from=gitlab, to=argocd, direction=provider, mechanism=repo_credential`
   - GitLab 19.5.0-ee의 CVE-2026-0001(인가 우회) 공지가 AFFECTED
   - GitLab 저장소 내용(매니페스트·차트) 변조 가능
   - ArgoCD가 변조된 저장소를 동기화해 클러스터에 배포할 수 있음(GitOps 오염)
   - 같은 공지로 `(gitlab → argocd, provider, oidc_idp)`, `(gitlab → harbor, provider, oidc_idp)`, `(gitlab → jenkins, provider, webhook)`, `(gitlab → jenkins, provider, oidc_idp)` 경로도 생긴다. `(jenkins, *, integrates, gitlab)`의 `api_token` provider 칸은 `—`라 경로가 없다.
3. 입력: jenkins 공지 `GHSA-bbbb-bbbb-bbbb`, `cwes: [CWE-22]`, summary "Arbitrary file read through the CLI", AFFECTED. 분류 `file_read`. 행 `(jenkins, *, integrates, k3s)` mechanism `cluster_credential`.
   → `from=jenkins, to=k3s, direction=holder, mechanism=cluster_credential`
   - Jenkins LTS 2.555.1의 GHSA-bbbb-bbbb-bbbb(파일 읽기) 공지가 AFFECTED
   - Jenkins LTS가 가진 k3s 클러스터 자격증명이 노출될 수 있음
   - 자격증명 권한 범위에서 워크로드 생성·Secret 조회 가능(클러스터 장악으로 이어질 수 있음)
   - 같은 공지로 `(jenkins → gitlab, holder, api_token)`, `(jenkins → gitlab, holder, oidc_idp)` 경로도 생긴다. `webhook` holder 칸은 `—`라 경로가 없다.
4. 입력: harbor 공지 `GHSA-cccc-cccc-cccc`, `cwes: [CWE-863]`, AFFECTED. 분류 `authz_bypass`. provider 행 `(k3s, *, integrates, harbor)` `registry_pull`, `(argocd, *, integrates, harbor)` `registry_pull`.
   → `from=harbor, to=k3s`와 `from=harbor, to=argocd` 두 경로(provider, registry_pull)
   - Harbor 2.14.0의 GHSA-cccc-cccc-cccc(인가 우회) 공지가 AFFECTED
   - Harbor의 이미지·차트를 교체할 수 있음
   - k3s가 교체된 이미지·차트를 pull해 실행·배포할 수 있음
   - `authz_bypass`는 취득 유형이 아니므로 holder 행 `(harbor, *, integrates, gitlab)`로는 경로가 없다.
5. 입력: k3s에 내장된 containerd 공지, `cwes: []`, summary "Denial of service via crafted image manifest", AFFECTED. 키워드 `denial of service` → `dos`. 경로 없음(도구별 상세와 우선 조치에만 나온다).

### (c) 업그레이드 목표

도구마다 목표 버전 **1개**를 고른다. 입력은 그 도구의 `StackResult.upgrade`(위 "최소 업그레이드")와 AFFECTED 공지 목록 `A`(direct + embeds, `advisoryId` 있음). `A`가 비면 Action을 만들지 않는다(UNKNOWN만 있는 도구는 ④에만 나온다).

- **계열**: 버전 `release`의 앞 두 성분(`3.6.0` → `3.6`, `19.5.0-ee` → `19.5`, `1.34.1+k3s1` → `1.34`, `2.555.1` → `2.555`). jenkins weekly(`ncomp == 2`)는 버전 전체가 계열이라 항상 `next`다.
- **verified 목표**: `upgrade.candidate`(사용자 버전보다 큰 release-api 릴리스 중, 그 버전의 direct·embeds 판정이 모두 `NOT_AFFECTED`이고 스택 안 supports 제약을 만족하는 가장 작은 버전). 오름차순으로 찾으므로 같은 계열 후보가 있으면 그것이 먼저 골라진다. `basis = verified`, `resolves = total = |A|`. gitlab은 사용자 에디션을 붙여 보여 준다(`19.5.2-ee`).
- **advisory_only 목표**: verified 목표가 없거나 다음 계열인데, `A`의 모든 공지의 `minFixed`가 같은 계열 값(null 아님)이면, 그 최댓값을 목표로 쓴다. release-api 목록(최근 N개)에 없어서 다른 공지 영향을 확인하지 못한 버전이므로 `basis = advisory_only`로 "공지 기준(릴리스 목록에서 확인 못 함)"을 표시한다. `resolves = |A|`.
- **eolSuspected**: `A` 중 하나라도 `minFixed = null`(이 계열에 수정 없음)이면 true. 화면에 "이 계열에 수정판 없음(지원 종료 추정)"을 표시하고, 목표가 있으면 `series = next`가 된다. 지원 종료 여부를 확정하는 데이터는 없으므로 "추정"이라고 쓴다.
- **부분 해결**: 목표가 없으면 `target = null`, `resolves = 0`과 `reason`을 쓴다. 공지별 `minFixed`는 ③에 그대로 보여 준다.
- `blockedBy` = `upgrade.skipped[].incompatibleWith`의 합집합.

`UpgradeReason`(목표가 없을 때, 위에서부터 먼저 맞는 것):

| 코드 | 조건 | 화면 문구 |
|---|---|---|
| `UNPARSABLE` | 사용자 버전 정규화 실패 | 버전을 해석할 수 없음 |
| `NO_RELEASE_DATA` | `StackData.releases` 없음(조회 실패) | 릴리스 목록을 불러오지 못함 |
| `NO_NEWER_RELEASE` | 사용자 버전보다 큰 릴리스가 없음 | 목록에 더 새 릴리스 없음 |
| `CANDIDATES_INCOMPATIBLE` | `skipped` 중 `incompatibleWith`가 있는 것이 있음 | 스택의 다른 도구와 호환되는 수정 버전 없음 (`blockedBy`) |
| `CANDIDATES_UNKNOWN` | `skipped`가 있고 모두 UNKNOWN 사유 | 새 릴리스가 판정 불가 (사유 코드) |
| `CANDIDATES_AFFECTED` | 그 밖(더 새 릴리스가 모두 AFFECTED) | 목록의 새 릴리스도 모두 영향 |

**우선 조치 정렬**: `A`의 최고 심각도(critical > high > medium > low > null) → `total` 많은 순 → 도구 id.

### 도구별 상세 문장

- `route`: direct면 `{도구} 자체 공지`. embeds면 `{도구} {version}에 내장된 {subject} {subjectVersion}`, `isFork`면 뒤에 `(포크 빌드, upstream 기준 판정이라 백포트로 실제 영향이 다를 수 있음)`.
- `checks`: `minFixed`가 있으면 `같은 계열 수정 버전 {minFixed}`, null이면 `이 계열에 수정 없음`. 이어서 유형별 한 줄.

  | 유형 | 확인할 점 |
  |---|---|
  | `rce` | 공지에 적힌 기능·엔드포인트가 켜져 있는지, 외부에서 접근 가능한지 |
  | `credential_exposure` | 노출됐을 수 있는 자격증명 교체(rotate) |
  | `authz_bypass` | 익명·저권한 계정 접근 허용 여부 |
  | `file_read` | 프로세스가 읽을 수 있는 경로에 자격증명 파일이 있는지 |
  | `ssrf` | 내부망으로 나가는 요청 제한 여부 |
  | `xss` | 관리자가 신뢰하지 않는 콘텐츠를 보는 화면이 있는지 |
  | `dos` | 외부 노출 여부와 재시작 감시 |
  | `other` | 공지 원문 확인 |
- UNKNOWN 항목은 `checks` 대신 사유 문구(④ 표)를 쓴다. 공지 항목마다 LLM 설명 버튼을 같은 모양으로 둔다(ADR-009 web 호출 규칙).

### 판정 불가 (④)

UNKNOWN 판정을 `(tool, subject, reason)`으로 묶고 공지 id를 모은다. 사유 문구:

| 코드 | 문구 |
|---|---|
| `NO_SOURCE` | 이 대상의 취약점 소스가 없음 |
| `NO_RANGE_DATA` | 공지에 영향 범위가 없거나 해석할 수 없음 |
| `UNPARSABLE` | 버전을 해석할 수 없음 |
| `PARTIAL_VERSION` | 버전이 부분 값이라 범위 경계에 걸침(전체 버전 입력 필요) |
| `MISSING_EDITION` | 에디션(ee/ce) 입력 필요 |
| `PATCH_GAP` | 범위 상한과 수정 버전 사이 |
| `TRACK_MISMATCH` | 지원하지 않는 트랙 |
| `RELATION_UNKNOWN` | 이 버전의 내장 구성요소를 모름 |

"판정 불가"를 안전으로 보이게 하지 않는다: 요약 표에서 UNKNOWN 도구를 NOT_AFFECTED와 다른 표시로 둔다.

### 지난 분석 대비 변화 (⑤)

- **스냅샷** = `{ analyzedAt, dataAsOf, tools: { [tool]: { version, verdict, affected: string[] /* "{subject}:{advisoryId}" */, unknown: int } } }`. `localStorage` 키 `patchradar.report.snapshots`에 `[previous, last]` 최대 2개만 둔다(ADR-007: 브라우저 안에만).
- 분석이 끝나면: 현재 스냅샷이 `last`와 (`analyzedAt` 빼고) 같으면 저장하지 않고 `diff(previous, last)`를 보여 준다. 다르면 `previous = last`, `last = 현재`로 바꾸고 `diff(previous, 현재)`를 보여 준다. `previous`가 없으면 `diff = null`("비교할 지난 분석 없음").
- `Diff` = 도구 추가·제거, 버전 변경, 판정 변경, 새 AFFECTED 공지(`affected` 차집합), 해결된 공지(반대 차집합), UNKNOWN 수 변화.

### (d) Markdown 내보내기

- 브라우저에서 Blob으로 만들어 내려받기만 한다. 서버 업로드·URL 공유·클립보드 자동 복사를 하지 않는다. 파일 이름 `patch-radar-report-YYYYMMDD.md`(날짜만, 도구·버전 넣지 않음).
- 형식(섹션 순서 고정, 해당 내용이 없으면 `없음`):

```markdown
# Patch Radar 스택 분석 보고서

> ⚠️ 이 파일에는 사용 중인 도구와 버전, 미적용 취약점이 들어 있습니다. 공격 대상을 알려 주는 정보이므로 공개 저장소·공개 이슈·외부 채널에 올리지 마세요.

- 생성: 2026-12-01T03:20:00Z · 데이터 기준: 2026-12-01T03:15:00Z
- 판정은 공개 공지의 영향 범위로 계산한 결과입니다. 오염 경로는 연동 설정에 따라 달라지는 가능성이며 확정이 아닙니다.

## 요약
| 도구 | 버전 | 판정 | 영향 공지 | 판정 불가 |
|---|---|---|---|---|
| ArgoCD | 3.6.0 | 영향 있음 | 2 | 0 |

## 1. 우선 조치
- **ArgoCD 3.6.0 → 3.6.2** (같은 계열, 2건 해결)
- **Jenkins LTS 2.555.1 → 2.568.1** (다음 계열, 1건 해결, 이 계열에 수정판 없음: 지원 종료 추정)
- **Harbor 2.14.0**: 목표 없음 — 목록의 새 릴리스도 모두 영향

## 2. 오염 경로
### ArgoCD → GitLab (repo_credential, 확정 아님)
1. ArgoCD 3.6.0의 GHSA-aaaa-aaaa-aaaa(원격 명령 실행) 공지가 AFFECTED
2. ...
- 근거: <공지 url>, <관계 sourceUrls>

## 3. 도구별 상세
### ArgoCD 3.6.0 (영향 있음)
- [high] GHSA-aaaa-aaaa-aaaa — <summary> (원격 명령 실행)
  - 영향 경로: ArgoCD 자체 공지
  - 확인할 점: 같은 계열 수정 버전 3.6.2 / 공지에 적힌 기능·엔드포인트가 켜져 있는지, 외부에서 접근 가능한지
  - 원문: <url>

## 4. 판정 불가
- k3s / kine: 이 대상의 취약점 소스가 없음

## 5. 지난 분석 대비 변화
- 새 영향 공지: ArgoCD GHSA-aaaa-aaaa-aaaa
- 해결: Jenkins LTS GHSA-dddd-dddd-dddd
```

- 공지 `summary`·관계 `note`는 외부 데이터다. Markdown에 넣을 때 줄바꿈을 공백으로 바꾸고 `<`, `>`, `[`, `]`, `` ` ``를 이스케이프한다(링크·HTML 주입 방지). URL은 `http(s)://`로 시작하는 것만 넣는다.
- LLM 설명은 보고서에 넣지 않는다(사용자가 연 설명이 있어도 제외. 판정·경로 문장은 규칙 결과만).

## 취약점 수집 (vuln-svc)

API는 `contracts/openapi/vuln-api.yaml`, 이벤트는 `contracts/events/vuln-detected.schema.json`.

- **소스(G1)**:

  | 대상 | 1차 | 보조 |
  |---|---|---|
  | `gitea`, `harbor`, `argocd`, `k3s`, `dependency-track`, Go 구성요소 | OSV `/v1/query` 패키지 단위. GHSA 레코드 우선, GO 레코드는 alias로 병합 | GitHub 저장소 보안공지(엄격 파서 통과분만) |
  | `gitlab` | `gitlab-org/cves` CVE JSON 5, `product == "GitLab"`만 | 없음 |
  | `jenkins` | OSV Maven `org.jenkins-ci.main:jenkins-core` | 없음 |
  | `kubernetes` | 공식 CVE 피드(목록) → CVE.org `/api/cve/{id}`(범위). core 구성요소만(ingress-nginx, CSI 드라이버 등 제외) | 없음 |
  | `sonarqube`, `kustomize`, 카탈로그의 그 밖 구성요소 | 없음 → `coverage = NO_SOURCE` | |

- **외부 호출**: 버전을 넣는 호출(OSV `querybatch`의 `version` 등)을 하지 않는다. GitHub 호출은 `GITHUB_TOKEN`(collector와 같은 값, 환경변수로만)으로 하고, 저장소 공지는 긴 주기 + `ETag`로 부른다. NVD는 1차 소스로 쓰지 않는다.
- **CWE**(vuln-api 0.2.0 `cwes`): OSV `database_specific.cwe_ids`, CVE JSON 5 대상 제품 컨테이너의 `problemTypes[].descriptions[].cweId`, 저장소 공지 `cwes[].cwe_id`. `^CWE-\d{1,5}$`에 맞는 값만, 병합한 레코드의 값을 합쳐 중복 제거·오름차순. 없으면 빈 배열. `cwes`만 바뀐 경우도 내용 변경으로 보고 갱신하되 `vuln.detected`는 발행하지 않는다(범위·심각도 변경만 발행). 관계 설명(`/api/explanations`) 입력·`content_hash`에는 넣지 않는다.
- **공지 id**: `advisoryId`는 GHSA ID가 있으면 그것, 없으면 CVE ID, 둘 다 없으면(GHSA·CVE alias가 없는 OSV GO 레코드) GO ID(`GO-2026-1234`). 나머지 id는 `aliases`(`GHSA-`·`CVE-`·`GO-` 접두사만, 재배포처 id `BIT-*` 등은 뺀다). 같은 대상에서 alias가 겹치는 레코드는 하나로 합친다.
- **범위 우선순위**: 구조화 소스(OSV GHSA, GitLab CNA, CVE.org) > 저장소 공지. `introduced: 0`만 있는 OSV GO 레코드는 범위 정보가 아니다: 같은 alias의 GHSA가 있으면 버리고, 없으면 `NO_RANGE`로 남긴다. 같은 공지·같은 `goModuleMajor`에서 모듈 경로별 범위가 다르면 수정 버전이 있는 경로만 쓴다. OSV `GIT`(커밋) 범위는 쓰지 않는다.
- **CVE JSON 5**(`gitlab-cna`, `cve-org`): 대상 제품 항목의 `status = affected` 버전만 쓴다.
  - `{version, lessThan}` → `>= version, < lessThan`, `lessThanOrEqual`이면 `<=`. `version`이 `"0"`이면 하한 없음(`>=` 조건을 넣지 않음). `lessThan*`이 없으면 `= version`.
  - 경계가 정규화되지 않으면(`"unspecified"`, `"*"`, `"prior to 1.16"` 등) 추측하지 않고 그 공지 전체를 `NO_RANGE`로 둔다. 쓸 구간이 하나도 없어도 `NO_RANGE`.
  - CVE JSON 5에는 첫 수정 버전 필드가 없으므로 `patched = null`이다(최소 업그레이드는 exclusive 상한으로 계산).
- **`goModuleMajor` 매핑**(OSV Go 패키지 → 한정자): 모듈 경로가 `/vN`으로 끝나면 `N`, 같은 대상에 `/vN` 경로가 함께 있는 루트 경로는 `1`(예: `argo-cd` 1, `argo-cd/v2` 2, `argo-cd/v3` 3; `containerd` 1, `containerd/v2` 2). 대상의 모듈 경로가 하나뿐이고 `/vN`이 없으면 한정자 없음. **`+incompatible`로 배포되는 모듈을 가진 대상(`harbor`, `etcd`)은 모든 경로에 한정자를 붙이지 않는다**(루트 경로의 실제 주 버전이 2 이상이라 `max(release[0], 1) == N` 판정이 틀린다). 대상별 값은 vuln-svc `Subjects`.
- **엄격 파싱**: 범위 문자열이 문법(`op version`을 `,`로 AND, `||`로 OR)에 맞지 않거나 의미가 모호하면(쉼표로 OR을 의도한 경우 등) 추측하지 않는다. 그 공지는 `rangeStatus = NO_RANGE`, `intervals = []`로 저장한다(버리지 않음).
- **멱등 키**: `(subject, advisoryId)`. 같은 키를 다시 받으면 내용이 바뀐 경우만 갱신한다.

## 관계 (relation-svc)

API는 `contracts/openapi/relation-api.yaml`. 관계 종류는 4개다.

| relation | 뜻 | 데이터 주인 | 출처 |
|---|---|---|---|
| `direct` | 도구 자신의 취약점 | vuln-svc(공지 `subject = tool`) | R1 |
| `embeds` | 도구 릴리스 X가 대상 Y의 버전 Z를 포함 | relation-svc 자동 추출 | 태그 고정 저장소 파일·k3s 릴리스 노트 표 |
| `supports` | 도구 버전 범위 X가 대상 Y의 버전 범위에서 동작 | relation-svc(자동 + 수동) | ArgoCD↔k8s 자동, Java·DB 요구사항 수동 |
| `integrates` | 도구 X가 도구 Y의 자격증명·신뢰를 가짐 | relation-svc 수동 정의 | 공식 문서 링크 |

- **embeds**: `release.stored`를 받을 때마다 그 릴리스 태그의 저장소 파일(R2 1절)을 raw URL로 읽는다. `k3s → kubernetes`는 embeds다(릴리스 노트 Embedded Component Versions 표). Kubernetes `build/dependencies.yaml`의 etcd·CoreDNS는 embeds가 아니다(내장하지 않음).
  - 포크 접미사(`-k3s3`, `-gitlab`, `-patch-redis`)는 떼어 `targetVersion`에 upstream 정규 문자열을 넣고, 원문은 `targetVersionRaw`, `isFork = true`.
  - 추출에 실패하면 행을 버리지 않고 `targetVersion = null`과 `note`(사유)를 남긴다.
  - 빌드 파일 > 릴리스 노트 문장(둘이 다르면 빌드 파일).
  - **백필**: 기동 시 도구마다 embeds 행이 하나도 없을 때만, release-api 공개 HTTP(`GET /api/releases?tool={tool}&size={N}`, k3s 본문은 `GET /api/releases/{id}`)로 최근 N개(기본 20, `patchradar.backfill.limit`, 최대 100, 0이면 끔)를 읽어 `release.stored`와 같은 처리를 한다. release-svc DB나 스트림을 직접 읽지 않는다.
    - 릴리스의 `releaseKey`는 `ReleaseSummary.releaseKey`를 쓴다. 이 필드가 없는 응답(release-api 0.1.x)이면 github 소스는 `url`의 `/releases/tag/` 뒤 경로(디코드), rss 소스(`gitlab`, `jenkins`)는 `url`로 대신한다.
    - release-api 조회가 실패해도 기동을 막지 않는다(health UP). 실패한 도구가 있으면 10분 뒤 전체를 다시 시도하고, 이미 embeds가 생긴 도구는 건너뛴다.
- **supports**: `version`·`targetVersion`은 범위 문자열(아래). `strength`는 `required`(하드 제약) / `tested`(시험한 조합) / `recommended`.
- **integrates**: 버전 무관(`version = "*"`). `tool`이 `target`의 자격증명이나 신뢰를 가진 방향이다. 근거 문서 URL이 없는 후보는 넣지 않는다.
- **`version` 필드 형식**: 정확 버전(`1.37.2+k3s1`, 연산자 없음), 범위 문자열(`>= 3.6.0, < 3.7.0`, `,` = AND, `||` = OR), 또는 `*`(모든 버전). embeds는 항상 정확 버전(릴리스 `version`), 릴리스 `version`이 `null`이면 그 릴리스는 embeds를 만들지 않는다.
- **멱등 키**: `(tool, version, relation, target)`. 수동 정의는 저장소 시드 파일에 두고, 모든 관계는 `sourceUrls`(1개 이상)를 가진다.

## 이벤트 전달 (Redis Streams)

- `release.detected`: collector-svc 발행, release-svc가 consumer group `release-svc`로 소비.
- `release.detected.dead`: release-svc가 영구 오류로 5회 실패한 메시지를 옮기는 곳. 필드 `payload`, `originalId`, `error`. 자동 재처리는 하지 않는다.
- `release.stored`: release-svc가 **새로 저장한**(insert된) 릴리스에 대해 커밋 후 발행. 내용 갱신·중복 이벤트에는 발행하지 않는다. relation-svc가 consumer group `relation-svc`로 소비. 멱등 키 `(tool, releaseKey)`.
  - **at-least-once**: release-svc는 발행 완료를 릴리스 행에 기록한다. 발행 후 기록 전에 실패하면 `release.detected`를 ACK하지 않으므로 재전달 때 같은 릴리스를 다시 발행한다(`eventId`는 다름). 소비자는 `eventId`가 아니라 `(tool, releaseKey)`로 멱등 처리한다.
  - 이 이벤트가 생기기 전에 저장된 릴리스는 발행하지 않는다. 소비자는 필요하면 release-api로 백필한다(relation-svc "백필").
- **스트림 길이**: release-svc가 쓰는 `release.stored`·`release.detected.dead`는 `XADD MAXLEN ~ 10000`(근사 trim)으로 넣는다. 소비자가 오래 멈춰 10000건 넘게 밀리면 오래된 메시지가 지워질 수 있으므로 백필로 메운다.
- `vuln.detected`: vuln-svc가 새 공지를 저장하거나 기존 공지의 범위·심각도가 바뀌면 발행. 멱등 키 `(subject, advisoryId)`. 현재 소비자 없음(스택 무관 알림용, ADR-007).
- 모든 스트림은 필드 `payload`에 JSON 문자열을 넣는다. 스키마는 `contracts/events/`.
