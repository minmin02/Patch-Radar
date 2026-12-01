# G1 결정 (2026-12-01)

W0 조사(R1~R3)를 근거로 사용자가 승인한 범위. A1(architect)은 이 결정을 계약과 ADR에 반영한다.

1. **CVE 소스 조합** (R1 권장안)
   - GitHub 호스팅 도구·Go 구성요소(argocd, harbor, gitea, k3s, dependency-track, runc, containerd, etcd, helm 등): OSV GHSA 레코드 1차, GitHub 저장소 보안공지 보조(엄격 파서 통과분만)
   - GitLab: `gitlab-org/cves` (CVE JSON 5, `product == "GitLab"` 필터)
   - Jenkins core: OSV Maven `org.jenkins-ci.main:jenkins-core` (트랙 lts/weekly 한정자)
   - Kubernetes: 공식 CVE 피드 + CVE.org CVE Services
   - SonarQube, kustomize: 소스 없음 → 항상 `UNKNOWN`(판정 불가)로 표시
2. **GitHub 호출**: vuln-svc는 collector와 같은 `GITHUB_TOKEN`(Render 비밀값, `sync: false`)을 쓴다. 저장소에 값을 넣지 않는다.
3. **관계 범위**: 4종 전부
   - direct: vuln-svc
   - embeds: 태그 고정 저장소 파일 자동 추출(R2 1절, 8개 도구). k8s의 etcd·CoreDNS는 embeds가 아니라 supports
   - supports: ArgoCD↔k8s, k3s↔k8s 자동 / Java·DB 요구사항 수동 정의
   - integrates: 공식 문서 링크를 근거로 한 수동 정의 목록
   - 최소 업그레이드 조합 계산 포함
4. **판정**: `AFFECTED` / `NOT_AFFECTED` / `UNKNOWN` 3값, 버전 모델·구간 OR 범위 모델은 R3를 따른다.

## 함께 발견된 기존 이슈
- 공개 API `GET /api/releases?limit=50`이 20건으로 잘린다(R3). 계약상 최대값인지 확인하고, 계약과 다르면 release-svc 작업으로 분리.
