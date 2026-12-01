# Patch Radar: DevOps OSS 패치 뉴스 통합 조회 서비스 (기획안)

> 최초 작성 2026-11-13 · 개정 2026-11-23 · 상태: 개발 중 (M0~M2와 핵심요약 완료, M3 진행 중)
> 가칭 "Patch Radar"

---

## 1. 목표와 범위

DevOpsit이 연동하는 외부 OSS(GitLab, Jenkins, ArgoCD 등)의 **공식 패치 뉴스(릴리스 노트)**를 수집해 **한 화면에서** 볼 수 있게 한다. 유지보수 담당자가 도구마다 릴리스 노트를 따로 찾아다니지 않아도 되게 하는 것이 목적이다.


| MVP 포함                       | 확장 과제 (나중에)                                    | 제외                |
| ---------------------------- | ---------------------------------------------- | ----------------- |
| 8개 OSS 릴리스 수집 (5~10분 폴링)     | LLM 분석 파이프라인 (8절). 이 중 온디맨드 핵심요약은 구현됨(ADR-004) | 팀즈 알림             |
| 한 화면 목록: 도구·기간 필터, 검색, 원문 링크 | 설치된 도구의 버전 비교 (내부 전용)                          | 로그인               |
| ~~새 릴리스 화면 자동 반영 (SSE)~~ 비활성화([ADR-006](#adr-006-무료-배포-인프라render--neon--upstash와-sse-비활성화)) |                                                | DevOpsit 내부 정보 노출 |


---

## 2. 지금까지의 진행 (세션 요약)

- **프로토타입**: `find_version.py`(Python 표준 라이브러리만 사용, 피드 폴링 → 새 항목 감지)와 `test_find_version.py`(통과). 수집 로직은 collector-svc로 옮길 예정.
- **피드 검증**: 8개 소스 모두 인증 없이 수집 가능. 단 gitlab.com API는 403 → GitLab 공식 RSS로 대체.
- **발견 사례**: 프로토타입 실행 중 운영 환경에 해당하는 보안 패치를 피드에서 바로 발견했다. 서비스가 필요한 이유를 보여준 첫 사례 (구체 버전은 내부 정보라 기록하지 않음).
- **방향 변화**: 팀즈 알림 스크립트 → LLM 분석 서비스 구상 → **LLM은 확장 과제로 미루고, 패치 뉴스 통합 조회를 MVP로 확정** → MSA는 확장 계획을 근거로 채택(ADR-001).
- **개발 방식**: Claude Code 멀티 에이전트 구조로 진행(6절).

---

## 3. 데이터 소스: 각 OSS의 공식 릴리스 채널

패치 뉴스는 설치된 도구의 API(예: GitLab `/api/v4/version`)로는 얻을 수 없다. 그 API가 알려주는 건 현재 설치된 버전뿐이다. 새 버전과 변경 내용은 **각 프로젝트가 공식적으로 공개하는 릴리스 채널**에만 있다. 대부분의 OSS는 소스 저장소가 있는 GitHub의 Releases에 릴리스 노트를 게시한다.


| 분류    | OSS              | 공식 릴리스 채널                                                             | 수집 방식           |
| ----- | ---------------- | --------------------------------------------------------------------- | --------------- |
| SCM   | GitLab           | `https://about.gitlab.com/all-releases.xml` (패치), `releases.xml` (월간) | RSS             |
| SCM   | Gitea            | GitHub `go-gitea/gitea` Releases                                      | GitHub REST API |
| CI    | Jenkins          | `https://www.jenkins.io/changelog-stable/rss.xml` (LTS)               | RSS             |
| 품질 분석 | SonarQube        | GitHub `SonarSource/sonarqube` Releases                               | GitHub REST API |
| 레지스트리 | Harbor           | GitHub `goharbor/harbor` Releases                                     | GitHub REST API |
| 배포    | ArgoCD           | GitHub `argoproj/argo-cd` Releases                                    | GitHub REST API |
| 보안    | Dependency-Track | GitHub `DependencyTrack/dependency-track` Releases                    | GitHub REST API |
| 인프라   | k3s / Kubernetes | GitHub `k3s-io/k3s`, `kubernetes/kubernetes` Releases                 | GitHub REST API |


**수집 규칙**

- GitHub REST API: `GET /repos/{owner}/{repo}/releases`로 본문(Markdown)까지 함께 받는다. 인증 없이 시간당 60회, 토큰을 쓰면 5000회. `ETag` 조건부 요청을 쓴다.
- 정식 버전만 수집한다. `rc`, `alpha`, `beta`는 제외하고, ArgoCD의 `stable`과 `gitops-engine/*` 태그도 제외한다. k3s의 `+k3s1` 접미사는 허용한다.
- 멱등 키는 `(tool, version)`. GitLab처럼 한 항목에 여러 버전이 들어 있는 경우는 항목 URL을 키로 쓴다.

---

## 4. 아키텍처 결정 기록

### ADR-001: MSA 채택 (확장 계획 기반)

- **상황**: MVP 범위(개발자 1명, 소스 8개, 낮은 트래픽)만 보면 모놀리스가 적합하다. 업계 기준도 같다(Martin Fowler, "MonolithFirst", "Microservice Premium"; Sam Newman, 『Monolith to Microservices』).
- **결정**: 그럼에도 **최소 단위의 MSA**를 채택한다.
- **근거**: 확장 과제인 **LLM 분석 서비스**는 기존 기능과 성격이 다르다.
  - 처리가 느리고 외부 API 비용이 들며 실패가 잦다 → 장애 격리가 필요하다.
  - Python AI 생태계를 써야 한다 → 기술 스택을 분리해야 한다.
  - 분석량에 따라 따로 확장해야 한다 → 독립 확장이 필요하다.

  이 서비스를 **기존 서비스를 고치지 않고 이벤트 구독만으로 추가**할 수 있게 지금부터 서비스 경계와 이벤트 계약을 만들어 둔다.
- **보조 근거**: 수집(스케줄에 따라 외부로 요청)과 조회(사용자 요청에 응답)는 실패 양상과 배포 주기가 다르다.
- **감수하는 비용**: 운영 복잡도(서비스 간 통신, 이벤트 정합성, 배포 단위 증가). 이를 줄이려고 서비스 수를 최소로 유지한다.
- **검증 시점**: LLM 분석 서비스를 붙일 때 기존 서비스의 코드 변경이 0에 가까우면 이 결정이 맞았다고 본다.

### ADR-002: 메시지 브로커는 Redis Streams

- Kafka는 1인 운영과 소형 인프라에 무겁다. Redis Streams로도 Consumer Group, 재처리, 영속성이 된다.
- 처리량이 커지면 Kafka로 바꾼다. 이벤트 계약(JSON Schema)이 브로커와 독립적이므로 교체 범위가 작다.

### ADR-003: API Gateway는 MVP에서 제외

- 외부 진입점이 release-svc 하나뿐이므로 Ingress로 충분하다. 서비스가 늘어나면 Spring Cloud Gateway를 도입한다.

### ADR-004: 요약 기능을 별도 summary-svc(Python)로 추가

- **상황**: 릴리스 노트가 길어 상세 화면에서 핵심만 먼저 보고 싶다는 요구가 생겼다. LLM으로 한국어 핵심요약을 만들어 보여 준다.
- **결정**: 새 서비스 **summary-svc**를 추가한다.
  - Python + 공식 `anthropic` SDK.
  - 릴리스는 release-svc의 **공개 API로만** 조회한다. release 스키마를 직접 읽지 않는다.
  - 결과는 자체 `summary` 스키마에 캐시한다.
  - 공개 경로 `/api/releases/{id}/summary`를 Ingress 경로 라우팅으로 summary-svc에 보낸다(ADR-003 유지, 게이트웨이 도입 없음).
- **근거**: ADR-001이 내세운 확장 근거를 실제로 검증한다.
  - 장애 격리: LLM 지연·실패가 summary-svc 안에서 끝난다. 목록·상세 조회 API와 SSE는 영향을 받지 않는다.
  - 기술 스택 분리: LLM 연동은 Python 생태계로, 기존 Spring Boot 서비스는 그대로 둔다.
  - 비용 보호를 한 곳에서: 캐시, 생성 횟수 제한, 동시 요청 합치기를 summary-svc 하나에서 관리한다.
- **감수하는 비용**: 운영할 서비스가 하나 늘어난다(이미지, 배포, 관측). LLM 호출 비용이 든다(캐시와 분당 한도로 상한을 둔다).
- **검증**: collector-svc·release-svc 코드 변경 0으로 붙으면 이 결정과 ADR-001이 맞았다고 본다.
- **변경**: `anthropic` SDK(Claude)는 당시 결정이다. LLM 공급자는 ADR-005로 대체됐다.

### ADR-005: 요약 LLM을 Gemini 무료 등급으로 교체

- **상황**: Claude API에는 무료 등급이 없어 개인 포트폴리오로 운영하기에 비용이 부담된다.
- **결정**: summary-svc의 LLM을 **Google Gemini API 무료 등급**으로 바꾸고 Claude 연동 코드는 제거한다.
  - 공식 `google-genai` Python SDK.
  - 모델은 환경변수 `GEMINI_MODEL`로 정한다(기본값 `gemini-3.5-flash`). 키는 `GEMINI_API_KEY`.
- **근거**:
  - 운영 비용 0.
  - 한국어 요약 품질이 용도에 충분하다.
  - ADR-004에서 요약을 별도 서비스로 분리해 두었으므로 summary-svc 내부만 바뀐다. 다른 서비스 변경은 web 문구 외 0이고 API 계약(경로·스키마)도 그대로다.
- **감수하는 비용**:
  - 공급자의 분당·일일 요청 한도 때문에 429가 날 수 있다(`contracts/domain.md` "요약 생성").
  - 무료 등급에서는 입력이 공급자의 모델 개선에 쓰일 수 있다. 공개 릴리스 노트만 보내므로 허용한다.
  - 특정 공급자의 무료 정책에 종속된다. 정책이 바뀌면 다시 교체해야 한다.
- **검증**: collector-svc·release-svc 코드 변경 0으로 교체되면 이 결정과 ADR-004가 맞았다고 본다.

### ADR-006: 무료 배포 인프라(Render + Neon + Upstash)와 SSE 비활성화

- **상황**: 개인 포트폴리오라 운영 비용 0으로 공개 배포해야 한다. 상시 가동 VM(클라우드 무료 VM, 집 PC)은 쓸 수 없다. 9절 기존 안(k3s + ArgoCD + Terraform)은 상시 가동 VM이 전제라 적용할 수 없다.
- **결정**:
  - collector-svc, release-svc, summary-svc는 **Render 무료 웹 서비스**로 배포한다. 요청이 15분 없으면 잠들고, 워크스페이스 전체에 월 750시간 한도가 있다.
  - web은 **Render 정적 사이트**로 배포한다. `/api/releases/{id}/summary`는 summary-svc로, 나머지 `/api/*`는 release-svc로 Render rewrite가 전달한다(ADR-003·ADR-004의 Ingress 경로 라우팅을 대신한다).
  - PostgreSQL은 **Neon 무료 등급**(1GB, 5분 쉬면 꺼짐, 만료 없음)을 쓴다. Render 무료 Postgres는 30일 뒤 만료되므로 쓰지 않는다.
  - Redis Streams는 **Upstash 무료 등급**(256MB, 월 50만 명령, 데이터 유지)을 쓴다. Render 무료 Key Value는 재시작하면 데이터가 사라지므로 쓰지 않는다.
  - 수집 트리거: GitHub Actions 예약 실행이 **3시간마다** collector-svc와 release-svc의 `/actuator/health`를 호출해 깨운다. collector는 시작 5초 뒤 첫 폴링을 하고, 깨어 있는 동안 10분 주기 폴링을 그대로 돈다. release-svc는 깨어나면 Upstash에 쌓인 이벤트를 소비한다.
  - **SSE(`/api/releases/stream`)를 비활성화한다**(코드 주석 처리. 경로는 `/api/releases/{id}`에 걸려 400). 무료 인프라 아키텍처를 설계하다 보니 SSE를 적용하지 못했다.
- **근거**:
  - 운영 비용 0. 데이터 저장소는 만료·유실이 없는 등급만 고른다.
  - SSE를 끈 이유: 서비스가 잠들고 수집이 3시간 주기라 실시간 push가 의미가 없다. 연결을 유지하면 인스턴스가 깨어 있어 시간 한도를 소모한다.
  - 서비스 경계와 이벤트 계약(ADR-001, ADR-002)은 그대로다. 브로커 위치만 바뀐다.
- **감수하는 비용**:
  - 새 릴리스 반영이 최대 약 3시간 늦어진다. GitHub 예약 실행 자체도 지연될 수 있다.
  - 첫 접속 때 Spring Boot 콜드 스타트로 1분 이상 기다린다.
  - 공개 저장소에 60일 동안 활동이 없으면 GitHub가 예약 실행을 자동으로 끈다.
  - Upstash 월 명령 한도: release-svc 소비자의 블로킹 읽기 주기가 짧으면 깨어 있는 동안 명령 수가 늘어난다.
  - k3s, ArgoCD, Terraform 경험은 보류한다.
- **재검토 조건**: 유료 VM이나 상시 가동 인프라를 쓸 수 있게 되면 9절 보류 안(k3s)을 다시 검토하고, SSE 주석을 풀어 다시 켠다.

### ADR-007: 사용자 스택은 브라우저에만 둔다

- **상황**: "내가 쓰는 도구·버전(스택)이 어떤 취약점에 걸리는가"를 보여 주려면 사용자 버전이 필요하다. 그런데 사용 버전과 미적용 패치는 공격자에게 표적을 알려 주는 정보다(10절).
- **결정**:
  - 스택(도구 + 버전)은 브라우저 `localStorage`에만 저장한다. 서버로 보내지 않는다.
  - 서버 API(vuln-svc, relation-svc 포함)는 버전 파라미터 없이 공개 데이터(공지, 정규화된 영향 범위, 관계)를 통째로 준다. 버전 대입과 판정은 브라우저가 한다.
  - 스택을 URL(쿼리·프래그먼트)로 공유하는 기능을 만들지 않는다. web에 분석·추적 스크립트를 넣지 않는다. 브라우저에서 외부 취약점 API를 직접 부르지 않는다.
  - 서버 알림을 만들게 되면 스택과 무관한 조건(예: "도구 X에 새 공지")만 쓴다.
- **근거**: 서버·로그·제3자 어디에도 사용자 버전이 남지 않는다. 공개 데이터는 대상별 수천 건 이하라 통째로 내려도 된다.
- **감수하는 비용**: 기기·브라우저 간 스택 동기화가 없다. 응답이 판정에 필요 없는 공지까지 포함해 커진다. 판정 로직이 브라우저(JS)에 있어 서버 테스트로 검증할 수 없다(web 단위 테스트로 대신, 벡터는 R3).
- **재검토 조건**: 로그인과 서버 저장이 필요해지면 이 ADR을 대체하는 새 ADR을 쓴다.

### ADR-008: 스택 취약점 관계 분석 모델

- **상황**: 도구 자신의 취약점만으로는 부족하다. k3s의 containerd·runc, ArgoCD의 helm처럼 내장 구성요소의 취약점이 도구 사용자에게 그대로 닿고, 연동된 도구로 영향이 번진다. W0 조사(`docs/research/R1~R3`)와 G1 결정(`docs/research/G1-decisions.md`)을 근거로 한다.
- **결정**:
  - **관계 4종**: `direct`(도구 자신의 공지), `embeds`(릴리스 X가 구성요소 Y 버전 Z를 포함), `supports`(호환 범위), `integrates`(자격증명·신뢰 공유). 취약점은 direct와 embeds로만 판정하고, integrates는 "영향 확장 가능" 표시만, supports는 호환 확인과 최소 업그레이드 제약에만 쓴다.
  - **서비스 분리**: **vuln-svc**가 공개 취약점 소스를 수집해 공지와 정규화된 영향 범위(구간 OR + 한정자 `track`/`edition`/`goModuleMajor`)를 제공하고 `vuln.detected`를 발행한다. **relation-svc**가 embeds/supports/integrates를 제공하고, embeds는 release-svc가 새로 저장할 때 발행하는 `release.stored`를 받아 태그 고정 저장소 파일에서 추출한다.
  - **판정 3값**: `AFFECTED` / `NOT_AFFECTED` / `UNKNOWN`(사유 코드 포함). 소스 없음(SonarQube, kustomize), 범위 파싱 실패, 부분 버전, 에디션 미입력, 범위·패치 틈은 `UNKNOWN`이다. **판정 불가를 안전으로 표시하지 않는다.**
  - **최소 업그레이드 조합**: 브라우저가 공지의 `patched`, release-api의 릴리스 목록, embeds, supports로 계산한다.
  - **G1 정정**: G1 문서는 k3s↔k8s를 supports로 분류했으나, k3s 바이너리는 Kubernetes를 실제로 내장하고(릴리스 노트 Embedded Component Versions 표, R2) R3도 내장 관계로 연결하라고 했으므로 `k3s → kubernetes`는 **embeds**(정확 버전)로 둔다. supports에는 넣지 않는다.
  - 규칙과 형식은 `contracts/domain.md`(버전 정규화, 범위 모델, 판정, 취약점 수집, 관계), `contracts/openapi/vuln-api.yaml`, `relation-api.yaml`, `contracts/events/release-stored`·`vuln-detected` 스키마.
- **근거**:
  - 수집 성격이 다르다: 취약점은 외부 DB 폴링(한도·지연 관리), 관계는 릴리스 이벤트 기반 파일 추출 + 수동 시드. 실패를 서로 격리한다(ADR-001).
  - 정규화를 서버에서 한 번 하면 브라우저 엔진이 소스별 분기 없이 판정한다(R3 권장안).
  - 기존 서비스 변경은 release-svc의 `release.stored` 발행 하나뿐이다. 기존 이벤트·API는 그대로다(하위 호환).
- **감수하는 비용**: 서비스가 둘 늘어난다(Render 무료 시간 한도 공유, rewrite 경로 추가). 저장소 빌드 파일 경로가 바뀌면 embeds 추출이 깨진다(`UNKNOWN`으로 남기고 고친다). 포크 구성요소는 upstream 버전 기준이라 과대 탐지가 가능하다(화면에 표시). 저장소 공지 품질 문제로 일부 공지는 `UNKNOWN`이 된다.
- **검증**: R3 테스트 벡터 56개가 브라우저 판정 엔진에서 통과하고, collector-svc·summary-svc 코드 변경 0으로 붙으면 이 결정이 맞았다고 본다.


### ADR-009: 관계 설명(LLM)은 공개 키 단위로만 생성한다

- **상황**: 스택 판정 화면(W3)에서 "이 공지가 내장·연동 관계를 통해 왜 내 도구에 닿는가"를 설명하면 판정 결과를 이해하기 쉽다. 사용자 버전을 넣으면 더 구체적이지만 ADR-007을 깬다.
- **결정**:
  - summary-svc에 `GET`·`POST /api/explanations`를 둔다. 키는 공개 값 `(subject, advisoryId, relation, tool, target)`뿐이고 버전·스택은 받지 않는다. 입력은 vuln-api 공지와 relation-api 관계 행(공개 데이터)이다.
  - 캐시 키에 `content_hash`와 `prompt_version`(요약과 별개, `e1`)을 넣는다. 생성 한도는 요약과 같은 전역 분당 카운터를 쓴다.
  - web은 사용자가 버튼을 누를 때만 요청하고, 판정 결과에 따라 자동 요청하지 않는다. 버튼은 판정과 무관하게 모든 항목에 둔다.
  - 규칙은 `contracts/domain.md` "관계 설명", 형식은 `contracts/openapi/explanation-api.yaml`.
- **근거**: 공개 키 단위라 사용자 사이에 캐시가 공유되어 LLM 호출이 적다. 새 서비스를 만들지 않고 기존 LLM 설정·한도·오류 규칙을 재사용한다.
- **감수하는 비용**: 설명이 버전 일반적이라 "내 버전이 범위에 드는가"는 판정 엔진 결과와 함께 봐야 한다. 클릭한 (도구, 공지) 조합은 서버 접근 로그에 남을 수 있다(버전은 남지 않음). 판정과 무관한 버튼 배치로 클릭이 곧 "영향 있음"을 뜻하지 않게 한다.
- **재검토 조건**: 버전을 넣은 개인화 설명이 필요해지면 브라우저 측 LLM 등 ADR-007을 지키는 방법을 새 ADR로 검토한다.

### ADR-010: 스택 분석 보고서와 오염 경로는 브라우저 규칙으로 만든다

- **상황**: 스택 판정 결과를 항목 나열이 아니라 한 화면 보고서(우선 조치, 오염 경로, 도구별 상세, 판정 불가, 지난 분석 대비 변화, Markdown 내보내기)로 보고 싶다. "ArgoCD 명령 실행 → 보관한 GitLab 자격증명 탈취 → 저장소 변조 → GitOps 배포 오염" 같은 경로는 사용자 버전으로 계산한 판정 결과를 입력으로 하므로, 서버나 LLM이 만들면 ADR-007을 깬다.
- **결정**:
  - 보고서와 오염 경로는 **브라우저에서 규칙으로** 만든다. 입력은 판정 결과, vuln-api 공지, relation-api integrates 행, release-api 릴리스 목록뿐이다. 스택·보고서를 서버·LLM에 보내지 않는다.
  - 공지 영향 유형(rce, credential_exposure, authz_bypass, file_read, ssrf, xss, dos, other)은 CWE → summary 키워드 순으로 분류한다. vuln-api에 선택 필드 `cwes`를 추가한다(0.2.0, 하위 호환).
  - 경로는 영향 유형 × integrates mechanism × 방향(holder: 자격증명 보관 쪽, provider: 신뢰를 주는 쪽) 규칙표의 문장 템플릿으로 만들고, 공지 url과 관계 `sourceUrls`를 근거로 붙인다. 모두 "확장 가능성(확정 아님)"으로 표시한다.
  - 업그레이드 목표는 도구마다 1개(같은 계열 우선, 계열 수정판 없음 = 지원 종료 추정)로 기존 최소 업그레이드 계산을 집계한다.
  - LLM 관계 설명(ADR-009)은 기존 버튼 방식 보조로만 두고 보고서·Markdown에 넣지 않는다.
  - Markdown 내보내기는 브라우저 다운로드만 하고 파일 머리에 "버전이 들어 있으니 공개하지 말 것" 경고를 넣는다.
  - 규칙과 형식은 `contracts/domain.md` "보고서".
- **근거**: ADR-007을 그대로 지킨다. 규칙 결과라 같은 입력이면 같은 보고서가 나오고 web 단위 테스트로 검증할 수 있다. LLM 호출·서버 변경이 없다(vuln-svc의 `cwes` 추가뿐).
- **감수하는 비용**: 키워드 분류는 거칠어 오분류가 있다(경로가 빠지거나 과하게 생김, 판정은 바뀌지 않음). 규칙표에 없는 연동은 경로로 나오지 않는다. 지원 종료는 데이터가 없어 "추정"이다. 내려받은 Markdown 파일은 사용자가 관리해야 한다.
- **재검토 조건**: 오분류가 잦으면 공지별 수동 분류표를 relation-svc 시드처럼 저장소에 두는 안을 검토한다. 개인화된 서술형 보고서가 필요하면 ADR-009 재검토 조건(브라우저 측 LLM)과 함께 본다.

---

## 5. 시스템 아키텍처

```
 각 OSS 공식 릴리스 채널 (GitHub Releases · 공식 RSS)
                 │ 5~10분 폴링 (ETag)
        ┌────────▼─────────┐   release.detected   ┌──────────────────────────┐
        │ collector-svc    ├─────────────────────►│ release-svc              │
        │ (Spring Boot)    │   Redis Streams      │ (Spring Boot)            │
        │ 폴링·파싱·중복제거 │                      │ 저장·조회·검색 API, SSE    │
        └────────┬─────────┘                      └──────────┬───────────────┘
           [collector 스키마]                        [release 스키마]   │ REST / SSE
                       PostgreSQL (서비스별 스키마 분리)                 ▼
                                                              web (한 화면)
                                                                   │ 요약 요청 (/api/releases/{id}/summary)
                                                        ┌──────────▼───────────────┐
         release-svc 공개 API ◄── GET /api/releases/{id} ┤ summary-svc :8082        ├──► Gemini API
                                                        │ (Python) 요약·캐시·한도    │
                                                        └──────────────────────────┘
                                                              [summary 스키마]
                 ┆ 확장: analysis-svc(Python, LLM)가 release.detected를 구독
                 ┆       → 분석 결과를 release.analyzed로 발행 → release-svc가 화면에 반영
```


| 서비스                   | 책임                                                                        | 데이터                                                          |
| --------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| collector-svc         | 소스별 스케줄 폴링, 버전 파싱·필터, 중복 제거, 본문 수집, `release.detected` 발행                 | `collector.source`, `collector.fetch_state`(ETag, 마지막 확인 시각) |
| release-svc           | 이벤트 소비 → 멱등 저장, 목록·필터·검색·상세 REST, 새 릴리스 SSE                               | `release.release`                                            |
| summary-svc (포트 8082) | 온디맨드 핵심요약: release-svc 공개 API로 릴리스 조회 → Gemini API로 한국어 요약 → 캐시, 생성 횟수 제한 | `summary` 스키마                                                |
| web                   | 한 화면: 도구 탭·필터, 타임라인 목록, 상세(본문 Markdown 렌더링, 핵심요약), 실시간 반영                 | 없음                                                           |


**규칙**

- 다른 서비스의 DB 스키마를 직접 읽지 않는다. 서비스 간 소통은 이벤트와 API로만 한다.
- 이벤트를 받는 쪽은 멱등하게 처리한다. 같은 이벤트가 두 번 와도 결과가 같다.
- collector가 실패해도 release-svc와 web은 이미 저장된 데이터로 정상 동작한다.

### 계약 (`contracts/`)

```json
// events/release-detected.json (예시 페이로드)
{
  "eventId": "uuid",
  "tool": "argocd",
  "version": "v3.6.1",
  "title": "v3.6.1",
  "url": "https://github.com/argoproj/argo-cd/releases/tag/v3.6.1",
  "publishedAt": "2026-11-10T12:00:00Z",
  "body": "## What's Changed ...",
  "source": "github"
}
```


| release-svc API                              | 설명                           |
| -------------------------------------------- | ---------------------------- |
| `GET /api/releases?tool=&from=&to=&q=&page=` | 목록, 필터, 검색                   |
| `GET /api/releases/{id}`                     | 상세 (본문 포함)                   |
| `GET /api/tools`                             | 도구 목록과 도구별 최신 버전             |
| `GET /api/releases/stream`                   | SSE: 새 릴리스 push (비활성화, ADR-006) |
| `GET`·`POST /api/releases/{id}/summary`      | 핵심요약 조회·생성 (summary-svc가 처리) |
| `GET`·`POST /api/explanations?subject=&advisoryId=&relation=&tool=&target=` | 관계 설명 조회·생성 (summary-svc, ADR-009) |


### 기술 스택


| 영역          | 선택                                                 |
| ----------- | -------------------------------------------------- |
| 백엔드         | Spring Boot (팀 스택과 같음), JDK 21                     |
| 프론트         | React + Vite (화면 하나, SSR 불필요)                      |
| 데이터         | PostgreSQL, Redis (Streams)                        |
| 로컬          | docker compose, Makefile                           |
| 배포          | Render + Neon + Upstash + GitHub Actions (9절, ADR-006) |


---

## 6. Claude Code 멀티 에이전트 개발 구조

### 원칙

- **계약 우선**: `contracts/`가 진실의 원천이다. 계약이 확정돼야 에이전트들이 충돌 없이 병렬로 작업할 수 있다.
- **에이전트 하나 = 디렉터리 하나**: 담당 범위가 겹치지 않게 나눈다.
- **병렬 작업은 git worktree로 격리**하고, 리뷰를 거쳐 병합한다.
- **뼈대는 단일 세션으로 만든다**: 처음부터 병렬로 시작하면 기준이 서로 어긋난다.
- **에이전트는 3~5개로 시작**한다. 늘릴수록 조율 비용과 토큰 사용이 커진다.

### 구조

```
          나 + 메인 Claude 세션 (오케스트레이터 = 메타 에이전트)
          계획(plan mode) · 작업 분해 · 결과 통합 · 최종 판단
               │
  ┌────────────┼───────────────┬───────────────┬──────────────┐
architect   collector-dev    release-dev      web-dev        reviewer
contracts/  services/        services/        web/           읽기 전용
docs/adr/   collector-svc/   release-svc/                    계약 준수·테스트 검증
```


| 에이전트          | 범위                                                               | 모델  | 도구                      |
| ------------- | ---------------------------------------------------------------- | --- | ----------------------- |
| architect     | `contracts/`, `docs/adr/`. 계약 변경은 이 에이전트만                        | 상위  | Read, Edit, Write       |
| collector-dev | `services/collector-svc/`                                        | 경량  | Read, Edit, Write, Bash |
| release-dev   | `services/release-svc/`                                          | 경량  | Read, Edit, Write, Bash |
| web-dev       | `web/` (계약 기반 목 API로 먼저 개발)                                      | 경량  | Read, Edit, Write, Bash |
| reviewer      | 전체 읽기 전용, 테스트 실행                                                 | 상위  | Read, Grep, Glob, Bash  |
| summary-dev   | `services/summary-svc/` (Python, Gemini API). 테스트에서 실제 API 호출 금지 | 경량  | Read, Edit, Write, Bash |


### 설정 파일

```
.claude/
├─ agents/            # 위 5개 에이전트 정의 (frontmatter: name, description, tools, model)
├─ skills/
│  └─ add-source/     # 새 OSS 소스 추가 절차: 파서 → 테스트용 피드 → 등록 → 테스트
└─ settings.json      # 허용 명령(make, ./gradlew, npm), hooks(수정 후 포맷·린트)
CLAUDE.md             # 공통 규칙: 계약 준수, 범위 제한, 완료 전 테스트, 커밋 형식, 공통 명령
services/*/CLAUDE.md  # 서비스별 책임, 패키지 구조, 테스트 방법
```

**에이전트 정의 예시** (`.claude/agents/collector-dev.md`)

```markdown
---
name: collector-dev
description: services/collector-svc 구현 담당. 소스 폴링, 파싱, 이벤트 발행 작업에 사용.
tools: Read, Edit, Write, Bash, Grep, Glob
model: sonnet
---
너는 collector-svc 담당 개발자다.
- contracts/events/release-detected.json 을 정확히 따른다. 계약 변경이 필요하면 수정하지 말고 보고한다.
- services/collector-svc/ 밖의 파일은 수정하지 않는다.
- 완료 전 make test SERVICE=collector-svc 통과. 변경 파일과 테스트 결과를 요약 보고.
```

### 작업 루프

1. 오케스트레이터가 plan mode로 작업을 "서비스 × 기능" 단위로 쪼갠다.
2. 구현 에이전트를 병렬로 실행한다(각각 worktree).
3. reviewer가 계약 준수와 테스트를 검증한다.
4. `make up`으로 전체 흐름을 테스트한다: 수집 → 이벤트 → 저장 → 화면.
5. 병합하고 회고한다. 반복된 실수는 `CLAUDE.md`나 에이전트 정의에 규칙으로 추가한다.

---

## 7. 준비 단계와 로드맵

### 준비 (개발 착수 전, 약 2~3일)


| 단계                | 산출물                                                                                                   |
| ----------------- | ----------------------------------------------------------------------------------------------------- |
| 1. 범위·스택 확정       | 이 문서 1·4·5절 확정                                                                                        |
| 2. 계약 설계          | `contracts/openapi/release-api.yaml`, `contracts/events/release-detected.json`, `contracts/domain.md` |
| 3. 저장소·로컬 환경      | 모노레포 구조, `docker-compose.yml`(postgres, redis), `Makefile`(up/test/lint)                              |
| 4. Claude Code 설정 | 루트·서비스별 `CLAUDE.md`, `settings.json`, hooks, `add-source` skill                                       |
| 5. 에이전트 정의        | `.claude/agents/` 5개                                                                                  |


### 개발


| 마일스톤          | 산출물                                    | 완료 기준                                   |
| ------------- | -------------------------------------- | --------------------------------------- |
| M0 뼈대 (단일 세션) | 서비스 빈 프로젝트, compose, 계약, CI 테스트        | `make up`으로 전체가 뜸                       |
| M1 수집         | collector-svc: 8개 소스, ETag, 필터, 이벤트 발행 | Redis Stream에 이벤트가 쌓임                   |
| M2 조회         | release-svc: 저장·API·SSE / web: 한 화면    | 브라우저에서 8개 도구 릴리스 조회·필터                  |
| M3 배포         | Render(백엔드 3개 + 정적 web), Neon, Upstash, GitHub Actions 3시간 깨우기, SSE 비활성화 (ADR-006) | 공개 URL에서 조회·요약 동작, 예약 실행 후 새 릴리스가 목록에 반영 |
| M4 확장         | analysis-svc (8절)                      | 기존 서비스 수정 없이 분석 결과가 화면에 표시 → ADR-001 검증 |


M1과 M2는 계약을 기준으로 병렬 진행한다(collector-dev, release-dev, web-dev).

---

## 8. 확장 과제: LLM 분석 파이프라인 (요약)

- **구현됨**: 온디맨드 한국어 핵심요약(summary-svc, ADR-004, LLM은 Gemini 무료 등급: ADR-005). 사용자가 요청할 때만 생성하고 캐시한다. 규칙은 `contracts/domain.md` "요약 생성".
- **나머지는 확장 과제**: 아래 파이프라인은 아직 구현하지 않았다.
- **analysis-svc** (Python): `release.detected` 구독 → 분석 → `release.analyzed` 발행 → release-svc가 화면에 반영.
- **파이프라인 후보**:
  - 섹션 단위 청킹과 임베딩(pgvector)
  - 분류 → 구조화 추출(breaking, deprecation, CVE) → 외부 도구 보강(OSV/NVD, endoflife.date) → 한국어 요약 → 근거 검증
  - 하이브리드 검색 RAG와 **업그레이드 경로 리포트**("v3.4.0 → v3.6.1" 사이의 변경 모음)
  - 평가 세트와 관측(Langfuse 등)
- **원칙**: LLM에는 공개 릴리스 노트만 보낸다. 요청 시 분석 기능에는 요청 횟수 제한을 둔다.

---

## 9. 인프라 (무료 배포, ADR-006)

```
GitHub Actions
  ├─ push: 서비스별 테스트
  └─ 예약 실행(3시간마다): collector-svc·release-svc /actuator/health 호출 → 깨우기
Render
  ├─ 정적 사이트: web
  │    └─ rewrite: /api/releases/{id}/summary → summary-svc, 나머지 /api/* → release-svc
  └─ 무료 웹 서비스(15분 무요청 시 잠듦, 월 750시간 공유): collector-svc · release-svc · summary-svc
Neon (PostgreSQL 무료 등급, 서비스별 스키마 분리)
Upstash (Redis Streams 무료 등급)
```

- 수집 시점: 예약 실행으로 깨어나면 collector가 5초 뒤 첫 폴링을 하고, 깨어 있는 동안 10분 주기로 돈다. release-svc는 깨어나면 쌓인 이벤트를 소비한다.
- SSE는 비활성화한다. web은 목록을 조회 시점 기준으로 보여 준다.
- 비밀값(GitHub 토큰, DB·Redis 접속 정보, Gemini 키)은 Render 환경변수로만 넣는다.

**보류(유료 VM 확보 시)**: 클라우드 VM 위 k3s + ArgoCD(GitOps) + Terraform, Traefik + cert-manager, Sealed Secrets, 경량 관측(Prometheus·Grafana·Loki). 상시 가동 VM을 쓸 수 있게 되면 다시 검토한다.

---

## 10. 보안과 노출 원칙

- 공개 서비스에는 **공개 릴리스 정보만** 넣는다. DevOpsit의 사용 버전, 미적용 패치, 클라이언트 구조, 호출 엔드포인트는 넣지 않는다. 사용 버전과 미적용 패치는 공격자에게 표적을 알려주는 정보다.
- ⚠️ 저장소를 공개하기 전에 `find_version.py`의 `SOURCES`에 적힌 **로컬 버전 값을 지운다.**
- GitHub 토큰은 Secret으로만 관리한다. 저장소나 이미지에 넣지 않는다.

---

## 11. 착수 전 결정할 것

- [ ] 서비스 이름
- [ ] 프론트엔드: React + Vite로 확정할지
- [ ] 공개 저장소 여부 (공개 시 10절 조치)
- [ ] 배포할 클라우드와 도메인 (M3 전까지)
- [ ] 사전 릴리스(rc) 표시 여부

## 부록: 모노레포 구조 (안)

```
patch-radar/
├─ CLAUDE.md
├─ .claude/{agents,skills}/, settings.json
├─ contracts/{openapi,events}/, domain.md
├─ services/
│  ├─ collector-svc/   (CLAUDE.md)
│  ├─ release-svc/     (CLAUDE.md)
│  └─ summary-svc/     (CLAUDE.md, Python)
├─ web/                (CLAUDE.md)
├─ deploy/{helm,argocd}/        # M3
├─ infra/terraform/             # M3
├─ docs/adr/
├─ docker-compose.yml
└─ Makefile
```

