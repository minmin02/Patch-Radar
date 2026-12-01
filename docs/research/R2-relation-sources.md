# R2. OSS 관계 데이터 출처 조사 (내장·호환·연동)

> 조사일 2026-12-01 · 조사 범위: 대상 9개 도구(gitlab, gitea, jenkins, sonarqube, harbor, argocd, dependency-track, k3s, kubernetes)
> 모든 버전은 **조사일 기준 공개 최신 릴리스**에서 가져온 예시이며, 특정 조직의 사용 버전과 무관하다.
> 표기: ✅ 확인(실제 호출·파일로 확인) · ⚠️ 부분 확인 · ❓ 미확인(추측 또는 미조회)

## 결론 (3줄)

1. **내장(embeds)은 9개 중 8개 도구에서 자동 추출 가능**하다. 다만 릴리스 노트에 표로 나오는 곳은 k3s 하나뿐이고, 나머지는 **릴리스 태그 시점의 저장소 파일**(ArgoCD `hack/tool-versions.sh`, Harbor `Makefile`, GitLab Omnibus `config/software/*.rb`, SonarQube `gradle.properties` 등)을 raw URL로 읽어야 한다.
2. **호환(supports)은 ArgoCD↔k8s(저장소 내 Markdown 표)와 k3s↔k8s(태그 문자열)만 자동 추출**이 가능하다. Java·DB 요구사항은 문서 HTML 문장이라 **수동 정의**가 맞다(바뀌는 빈도도 낮다).
3. **연동(integrates)은 기계로 뽑을 출처가 없다(불가)**. 공식 문서 링크를 근거로 붙인 **수동 정의 목록**으로 관리한다. 취약점 영향은 주로 "공유 자격증명"과 "IdP(SSO) 신뢰"를 타고 번진다.

---

## 1. 내장 (embeds): 도구 릴리스 X가 구성요소 Y의 버전 Z를 포함

| 도구 | 출처 URL (태그 고정) | 형식 | 자동 추출 | 실제 샘플 (공개 릴리스 1개) | 위험 |
|---|---|---|---|---|---|
| k3s | GitHub Release 본문 `## Embedded Component Versions` (`GET /repos/k3s-io/k3s/releases`) | Markdown 표 | ✅ 자동 (표 파싱) | `v1.37.2+k3s1`: Kubernetes v1.37.2, Etcd v3.7.1-k3s3, Containerd v2.3.7-k3s1, Runc v1.4.2, Flannel v0.28.10, Traefik v3.7.15, CoreDNS v1.14.7, Kine v0.17.1, SQLite 3.53.4, Metrics-server v0.9.0, Local-path-provisioner v0.0.37, Helm-controller v0.17.9 | 포크 접미사(`-k3s1`, `-k3s3`) 정규화 필요. 행 끝 공백·표기 흔들림(`Kubernetes Gateway API CRD| 1.6.301`). 보조 출처: `scripts/version.sh`(대부분 `go.mod`에서 읽음 → 2단계) |
| ArgoCD | `https://raw.githubusercontent.com/argoproj/argo-cd/<tag>/hack/tool-versions.sh` | 셸 `KEY=VALUE` | ✅ 자동 | `v3.6.3`: `HELM_VERSION=4.3.2`, `KUSTOMIZE_VERSION=5.8.3`, `GIT_LFS_VERSION=3.8.1` | 릴리스 노트에는 helm/kustomize 버전이 **없음** ✅. 파일은 빌드용이므로 이미지에 실제 들어간 바이너리와 일치한다는 보장은 문서로 확인 못함 ❓ |
| Harbor | `https://raw.githubusercontent.com/goharbor/harbor/<tag>/Makefile`, `.../make/photon/db/Dockerfile.base` | Makefile 변수, Dockerfile | ⚠️ 자동(정규식) | `v2.15.5`: `TRIVYVERSION=v0.76.2`, `TRIVYADAPTERVERSION=v0.40.1`, `REGISTRYVERSION=v2.8.3-patch-redis`, `GOBUILDIMAGE=golang:1.27.3`, DB 이미지 `postgresql18-server`(업그레이드용 `postgresql15-server` 동봉) | **릴리스 노트와 Makefile 불일치**: 노트는 "distribution v2.8.3-harbor.4-rc1"로 올렸다고 하나 Makefile은 `v2.8.3-patch-redis` ✅. PostgreSQL은 major만 나옴(패치 버전은 photon 패키지 저장소 시점에 따름) |
| GitLab (Omnibus) | `https://gitlab.com/gitlab-org/omnibus-gitlab/-/raw/<ver>+ce.0/config/software/<comp>.rb` + `https://gitlab.com/gitlab-org/gitlab/-/raw/v<ver>-ee/<COMP>_VERSION` | Ruby DSL, 평문 파일 | ⚠️ 자동(구성요소별 패턴 다름) | `19.4.11`: postgresql `17.12`, nginx `release-1.31.9`, redis `7.2.16`, registry `v4.41.0-gitlab`, `GITALY_SERVER_VERSION=19.4.11`, `GITLAB_SHELL_VERSION=14.57.3`, `GITLAB_PAGES_VERSION=19.4.11`, `GITLAB_KAS_VERSION=19.4.11` | 패턴이 두 가지(`default_version '17.12'` / `Gitlab::Version.new('redis','7.2.16')`). ruby·openssl·git은 간접 참조라 추가 해석 필요 ❓. 태그 목록은 무인증 `GET https://gitlab.com/api/v4/projects/gitlab-org%2Fomnibus-gitlab/repository/tags` 200 응답 ✅ |
| Jenkins | `https://raw.githubusercontent.com/jenkinsci/jenkins/jenkins-<ver>/pom.xml` | Maven XML 속성 | ✅ 자동 (winstone) | `2.580.2`: `<winstone.version>8.1053.v85e6c1a_3b_278</winstone.version>`, `<remoting.version>3386.v353e57a_1b_ea_0</remoting.version>` | 취약점이 자주 나는 **Jetty는 winstone pom을 한 번 더 읽어야** 나옴(2단계, 미조회 ❓). 번들 플러그인은 별도(미조회 ❓) |
| SonarQube | `https://raw.githubusercontent.com/SonarSource/sonarqube/<tag>/gradle.properties` | properties | ✅ 자동 | `26.11.0.134175`: `elasticSearchServerVersion=9.4.7` | 릴리스 본문은 링크 2개뿐(311자) → 노트로는 불가 ✅. Community Build 저장소 기준이며 상용 에디션은 별도 ❓ |
| Dependency-Track | `https://raw.githubusercontent.com/DependencyTrack/dependency-track/<tag>/pom.xml`, `.../apiserver/src/main/docker/Dockerfile` | Maven XML, Dockerfile `FROM` | ✅ 자동 | `5.2.2`: `<lib.jetty.version>12.1.15</lib.jetty.version>`, `FROM eclipse-temurin:25.0.5_8-jdk-alpine` (JRE 빌드 단계), `FROM alpine:3.24.4` | 경로가 v4→v5에서 바뀜(`apiserver/` 하위). 릴리스 노트는 dependabot bump 나열이라 노이즈 많음 |
| Gitea | `https://raw.githubusercontent.com/go-gitea/gitea/<tag>/go.mod` | go.mod | ✅ 자동 | `v28.4.0`: `go 1.27`, `toolchain go1.27.4` | Go 표준 라이브러리 CVE 매칭엔 유용하나 의존 모듈이 수백 개 → 전부 관계로 넣으면 과다. 상위 몇 개만 화이트리스트 권장 |
| Kubernetes | `https://raw.githubusercontent.com/kubernetes/kubernetes/<tag>/build/dependencies.yaml` | YAML (`name`, `version`) | ✅ 자동 | `v1.37.2`: etcd `3.7.0`, coredns-kube-up `1.14.6`, cni `1.9.1` | **k8s 바이너리는 etcd·CoreDNS를 내장하지 않음**. 이 값은 "기본/테스트 대상" 버전이라 embeds가 아니라 supports(권장 조합)로 분류해야 함. Go 버전만 진짜 내장 |

## 2. 호환 (supports): 도구 X가 런타임/플랫폼 Y의 버전 범위에서 동작

| 관계 | 출처 URL | 형식 | 자동 추출 | 실제 샘플 | 위험 |
|---|---|---|---|---|---|
| ArgoCD ↔ k8s | `https://raw.githubusercontent.com/argoproj/argo-cd/<tag>/docs/operator-manual/tested-kubernetes-versions.md` (installation.md가 include) | Markdown 표 | ✅ 자동 | `3.6 → v1.37, v1.36, v1.35, v1.34` / `3.5 → v1.36…v1.33` / `3.4 → v1.35…v1.32` | "tested" 목록이지 하드 제약은 아님. minor 단위만 |
| k3s ↔ k8s | 태그명 `v1.37.2+k3s1` + 위 Embedded 표 | 문자열 | ✅ 자동 | `v1.37.2+k3s1` → Kubernetes `v1.37.2` (1:1) | 없음 (가장 신뢰도 높음) |
| k8s 구성요소 간 skew | `https://kubernetes.io/releases/version-skew-policy/` | 문서 문장 | ❌ 수동 정의 | 정책 규칙(kubelet은 apiserver보다 최대 N minor 낮을 수 있음 등) | 이번 조사에서 수치 재확인 안 함 ❓. 규칙이 드물게 바뀌므로 수동 정의 |
| Jenkins ↔ Java | `https://www.jenkins.io/doc/book/platform-information/support-policy-java/` | HTML 표 | ⚠️ 반자동(HTML 스크랩) → 수동 권장 | Java 25: LTS 2.541.1부터 / Java 21: LTS 2.479.1부터 / Java 17: 마지막 LTS 2.541.3 | 표 구조가 바뀌면 깨짐. 연 1~2회 변경 |
| SonarQube ↔ Java | `https://docs.sonarsource.com/sonarqube-community-build/server-installation/server-host-requirements` (`.md` 붙이면 Markdown) | 문서 문장 | ❌ 수동 | "JDK Java version 21 or 25" (ZIP 설치 한정) | Docker 이미지는 JRE 동봉 → 사용자 입력이 "설치 방식"에 의존 |
| SonarQube ↔ DB | `https://docs.sonarsource.com/sonarqube-community-build/server-installation/installing-the-database.md` | Markdown 안의 HTML 표 | ⚠️ 반자동 → 수동 권장 | PostgreSQL "15 to 18 (starting in 26.8)", MSSQL 2017~2025, Oracle 19C/21C/26ai | "starting in 26.8" 같은 조건이 문장으로 섞임 |
| Dependency-Track ↔ DB | `https://dependencytrack.github.io/docs/next/guides/upgrading/` | 문서 문장 | ❌ 수동 | "v5 (PostgreSQL only)", v4는 PostgreSQL 또는 MSSQL | **PostgreSQL 지원 버전 범위는 미확인** ❓ (v5 문서에서 요구사항 페이지를 찾지 못함) |
| Dependency-Track ↔ Java | 위 Dockerfile | Dockerfile | ✅ 자동(이미지 기준) | 이미지 JRE = Temurin 25.0.5 | 이미지 외 설치(JAR 직접 실행)의 최소 Java는 미확인 ❓ |
| Harbor ↔ Docker/k8s | `https://goharbor.io/docs/main/install-config/installation-prereqs/` | 문서 표 | ❌ 수동 | "Docker compose > 2.3" | Helm 차트 `Chart.yaml`(main)에 `kubeVersion` 없음 ✅ → k8s 범위 출처 없음. 외부 PostgreSQL 지원 범위 미확인 ❓ |
| Gitea ↔ DB/Git | `https://docs.gitea.com/installation/database-prep`, `.../install-from-binary` | 문서 문장 | ❌ 수동 | PostgreSQL ≥ 12, MySQL ≥ 8.0, MariaDB ≥ 10.4, MSSQL ≥ 2012 SP4, SQLite 내장, Git ≥ 2.0 | 문서는 버전별(28.4.0 등) 사이트가 있으나 `main` 기준으로 읽었음 |
| GitLab ↔ PostgreSQL | Omnibus 내장값(위 1절) + `https://docs.gitlab.com/administration/package_information/postgresql_versions/` | Ruby DSL / 문서 표 | ⚠️ 내장값은 자동, 외부 DB 범위는 수동 | Omnibus 19.4.11 내장 PostgreSQL 17.12 | 문서 표는 HTML 구조가 복잡해 이번에 파싱 실패 ❓ |

## 3. 연동 (integrates): 수동 정의 후보

자동 추출 출처 없음(불가). 아래는 공식 문서·플러그인 페이지(모두 HTTP 200 확인)를 근거로 한 후보다. "영향 확장"은 한쪽 취약점이 다른 쪽으로 번지는 경로다.

| # | 연동 | 메커니즘 | 영향 확장 방식 | 근거 |
|---|---|---|---|---|
| I1 | Jenkins ↔ GitLab | GitLab API 토큰을 Jenkins 자격증명에 저장, GitLab→Jenkins 웹훅 | **자격증명 공유**: Jenkins 침해 → GitLab 토큰 탈취 → 소스·CI 변수 접근. 웹훅 경로로 GitLab→Jenkins 네트워크 도달 | https://docs.gitlab.com/integration/jenkins/ , https://plugins.jenkins.io/gitlab-plugin/ |
| I2 | Jenkins ↔ Gitea | Gitea 토큰, 웹훅 | I1과 동일 | https://plugins.jenkins.io/gitea/ , https://docs.gitea.com/usage/webhooks |
| I3 | Jenkins ↔ SonarQube | SonarQube 분석 토큰 저장, 분석 결과 업로드 | 자격증명 공유(분석 토큰은 권한 좁음 → 영향 중간) | https://plugins.jenkins.io/sonar/ |
| I4 | Jenkins ↔ Dependency-Track | DT API 키로 SBOM 업로드 | 자격증명 공유(API 키 권한 범위에 따라 프로젝트 생성·수정 가능) | https://plugins.jenkins.io/dependency-track/ |
| I5 | Jenkins ↔ Harbor | 레지스트리 계정/로봇 계정으로 이미지 push | **공급망**: Jenkins 침해 → 악성 이미지 push → 이를 pull하는 모든 클러스터로 확장 | (일반 docker login 흐름, 전용 문서 미지정 ❓) |
| I6 | Jenkins ↔ k8s/k3s | kubeconfig·ServiceAccount로 에이전트 Pod 생성 | 클러스터 자격증명 보유 → 노드·시크릿 접근 | https://plugins.jenkins.io/kubernetes/ |
| I7 | ArgoCD ↔ GitLab/Gitea | 저장소 자격증명(HTTPS 토큰, SSH 키)을 ArgoCD Secret에 저장 | 자격증명 공유 + **GitOps 신뢰**: Git 침해 → ArgoCD가 악성 매니페스트를 클러스터에 배포 | https://argo-cd.readthedocs.io/en/stable/user-guide/private-repositories/ |
| I8 | ArgoCD ↔ Harbor | OCI Helm 차트 저장소 자격증명 / 워크로드의 `imagePullSecrets` | 공급망: Harbor 침해 → 배포 이미지·차트 변조 | https://argo-cd.readthedocs.io/en/stable/user-guide/private-repositories/ , https://kubernetes.io/docs/tasks/configure-pod-container/pull-image-private-registry/ |
| I9 | ArgoCD ↔ k8s/k3s | 관리 대상 클러스터 자격증명(보통 cluster-admin 수준) | **가장 넓음**: ArgoCD 침해 → 등록된 모든 클러스터 | https://argo-cd.readthedocs.io/en/stable/operator-manual/declarative-setup/ |
| I10 | k3s ↔ Harbor | `registries.yaml`에 레지스트리 인증정보 | 노드 파일시스템에 자격증명 평문 저장 → 노드 침해 시 노출 | https://docs.k3s.io/installation/private-registry |
| I11 | Harbor ↔ Trivy | Harbor가 스캐너로 Trivy(어댑터) 번들 | embeds와 겹침. Trivy 취약점 = Harbor 스캔 기능 취약점 | https://goharbor.io/docs/main/administration/vulnerability-scanning/ |
| I12 | SonarQube ↔ GitLab | DevOps 플랫폼 연동(GitLab 인증, 프로젝트 가져오기) | GitLab 토큰/OAuth 앱 시크릿을 SonarQube가 보관 | https://docs.sonarsource.com/sonarqube-community-build/devops-platform-integration/gitlab-integration/introduction |
| I13 | GitLab → Harbor/ArgoCD/Jenkins (SSO) | GitLab을 OIDC IdP로 사용 | **IdP 신뢰**: GitLab 인증 우회 취약점 → 연결된 모든 도구 로그인 | https://docs.gitlab.com/integration/openid_connect_provider/ , https://goharbor.io/docs/main/administration/configure-authentication/oidc-auth/ , https://argo-cd.readthedocs.io/en/stable/operator-manual/user-management/ |
| I14 | Dependency-Track ↔ SonarQube | **공식 연동 확인 못함** ❓ | DT 생태계 페이지(https://docs.dependencytrack.org/integrations/ecosystem/)에 SonarQube 항목 없음. 커뮤니티 플러그인 존재 여부 미확인 → 후보에서 제외 권장 | — |

---

## 4. 분류 요약

| 관계 유형 | 자동 추출 | 수동 정의 | 불가 |
|---|---|---|---|
| embeds | k3s(노트 표), ArgoCD, Harbor, GitLab Omnibus(주요 구성요소), Jenkins(winstone), SonarQube, Dependency-Track, Gitea(go.mod) | GitLab의 ruby/openssl/git(간접 참조), Jenkins Jetty(2단계) | — |
| supports | ArgoCD↔k8s, k3s↔k8s, DT↔Java(이미지) | Jenkins↔Java, SonarQube↔Java/DB, DT↔DB, Gitea↔DB/Git, Harbor↔Docker, k8s skew, k8s 기본 etcd/CoreDNS | Harbor↔k8s 범위(출처 없음) |
| integrates | — | I1~I13 | 자동 추출 전부 |

## 5. 미확인·위험

- **GitHub 무인증 API 한도**: 조사 중 `core` 60회/시간을 소진함 ✅(`GET /rate_limit` → `remaining: 0`). 수집기가 태그마다 raw 파일을 읽으면 `raw.githubusercontent.com`은 API 한도에 포함되지 않음(이번 조사에서 한도 소진 후에도 raw 조회는 계속 성공 ✅). 태그 목록·릴리스 본문 조회만 API를 쓰도록 설계 필요.
- **출처 파일 경로·변수명이 바뀔 수 있음**: 저장소 내부 빌드 파일이라 공식 계약이 아님. 추출 실패 시 해당 관계를 "unknown"으로 두고 경보하는 방식 필요.
- **노트와 빌드 파일 불일치**(Harbor distribution 사례) → 출처별 우선순위 규칙이 필요. 권장: 빌드 파일 > 릴리스 노트 문장.
- **포크 버전 정규화**: `v3.7.1-k3s3`, `v2.3.7-k3s1`, `v4.41.0-gitlab`, `v2.8.3-patch-redis` 등. 취약점 DB 매칭용 upstream 버전(`3.7.1`)과 원문을 둘 다 저장해야 함. 포크가 upstream 패치를 백포트했을 수 있으므로 "upstream 버전 기준 노출"은 **과대 탐지 가능성**이 있음을 UI에 표시해야 함.
- **k8s `dependencies.yaml`은 내장이 아님** — 잘못 embeds로 넣으면 오탐.
- 미확인 ❓: Jenkins Jetty 버전(2단계), Jenkins 번들 플러그인, DT v5의 PostgreSQL 버전 범위, Harbor 외부 DB 범위, GitLab 외부 PostgreSQL 요구 범위, ArgoCD tool-versions와 실제 이미지 바이너리 일치 여부, I5 전용 문서, I14 연동 존재 여부.

## 6. 권장안

1. **embeds 수집기**: 도구별 "추출 규칙"(URL 템플릿 + 파서 종류 + 키 목록)을 설정 데이터로 두고, 새 릴리스 이벤트(`(tool, releaseKey)`)를 받을 때마다 태그 고정 raw URL을 읽는다. 멱등 키는 `(tool, releaseKey, component)`.
2. **supports**: ArgoCD↔k8s, k3s↔k8s만 자동. 나머지는 저장소 안 YAML 시드 파일로 수동 정의하고 `source_url`·`verified_at`을 필수로 둔다.
3. **integrates**: 위 I1~I13을 시드 데이터로. 버전 무관(도구 쌍 단위)으로 시작하고, 버전 조건은 나중에.
4. 서버는 이 데이터를 버전 파라미터 없이 통째로 내려주고, 사용자 스택 대입은 브라우저에서 한다(보안 원칙 유지).

### 권장 데이터 모델 초안 (필드 목록)

**relation_embeds**

| 필드 | 예 | 설명 |
|---|---|---|
| tool | `k3s` | 대상 9개 도구 id |
| release_key | `v1.37.2+k3s1` | collector의 releaseKey와 동일 |
| component | `etcd` | 정규화된 구성요소 id |
| component_version_raw | `v3.7.1-k3s3` | 출처 원문 |
| component_version | `3.7.1` | upstream 기준 정규화 값 |
| is_fork | `true` | 포크/패치 빌드 여부(과대 탐지 표시용) |
| purl | `pkg:golang/go.etcd.io/etcd/server/v3@3.7.1` | 취약점 DB 매칭 키(가능할 때만, 없으면 null) |
| source_kind | `release_note_table` \| `repo_file` | |
| source_url | 태그 고정 URL | 근거 |
| extracted_at | ISO-8601 | |

**relation_supports**

| 필드 | 예 | 설명 |
|---|---|---|
| tool | `argocd` | |
| tool_version_range | `>=3.6.0 <3.7.0` | semver 범위 |
| target | `kubernetes` \| `java` \| `postgresql` … | |
| target_version_range | `>=1.34 <1.38` | |
| strength | `required` \| `tested` \| `recommended` | "tested"와 하드 제약 구분 |
| condition | `install=zip` | 설치 방식 등 조건(없으면 null) |
| method | `auto` \| `manual` | |
| source_url, verified_at | | |

**relation_integrates**

| 필드 | 예 | 설명 |
|---|---|---|
| from_tool / to_tool | `argocd` / `kubernetes` | 방향: from이 to의 자격증명/신뢰를 보유 |
| mechanism | `repo_credential` \| `api_token` \| `webhook` \| `oidc_idp` \| `registry_pull` \| `cluster_credential` | |
| blast_radius | `credential_share` \| `supply_chain` \| `idp_trust` \| `network_path` | 영향 확장 방식(복수 가능) |
| severity_hint | `high` | 수동 판단 |
| description | 한 줄 설명 | |
| doc_urls | [...] | 근거 |
| verified_at | | |
