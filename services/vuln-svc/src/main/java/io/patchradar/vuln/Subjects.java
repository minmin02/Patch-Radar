package io.patchradar.vuln;

import java.util.List;
import java.util.Map;

/**
 * contracts/domain.md "대상"·"취약점 수집" 소스 표.
 * packages: OSV 패키지 이름 → goModuleMajor 한정자(0 = 한정자 없음). +incompatible로 배포되는 모듈(harbor, etcd 3.4)은
 * 루트 경로가 실제 주 버전과 다르므로 0으로 둔다.
 * kind: osv(OSV + 선택적 저장소 공지 repo), gitlab, kubernetes, none(NO_SOURCE)
 */
public record Subjects(String id, String kind, String ecosystem, Map<String, Integer> packages, String repo) {

    public static final List<Subjects> ALL = List.of(
            // 도구
            new Subjects("gitlab", "gitlab", null, Map.of(), null),
            new Subjects("gitea", "osv", "Go", Map.of("code.gitea.io/gitea", 0, "gitea.dev", 0), "go-gitea/gitea"),
            new Subjects("jenkins", "osv", "Maven", Map.of("org.jenkins-ci.main:jenkins-core", 0), null),
            new Subjects("sonarqube", "none", null, Map.of(), null),
            new Subjects("harbor", "osv", "Go", Map.of("github.com/goharbor/harbor", 0), "goharbor/harbor"),
            new Subjects("argocd", "osv", "Go", Map.of("github.com/argoproj/argo-cd", 1,
                    "github.com/argoproj/argo-cd/v2", 2, "github.com/argoproj/argo-cd/v3", 3), "argoproj/argo-cd"),
            new Subjects("dependency-track", "osv", "Maven", Map.of("org.dependencytrack:apiserver", 0,
                    "org.dependencytrack:dependency-track", 0), "DependencyTrack/dependency-track"),
            new Subjects("k3s", "osv", "Go", Map.of("github.com/k3s-io/k3s", 0), "k3s-io/k3s"),
            new Subjects("kubernetes", "kubernetes", null, Map.of(), null),
            // 내장 구성요소
            new Subjects("runc", "osv", "Go", Map.of("github.com/opencontainers/runc", 0), null),
            new Subjects("containerd", "osv", "Go", Map.of("github.com/containerd/containerd", 1,
                    "github.com/containerd/containerd/v2", 2), null),
            new Subjects("etcd", "osv", "Go", Map.of("go.etcd.io/etcd", 0, "go.etcd.io/etcd/server/v3", 0,
                    "go.etcd.io/etcd/client/v3", 0, "go.etcd.io/etcd/api/v3", 0, "go.etcd.io/etcd/client/pkg/v3", 0),
                    "etcd-io/etcd"),
            new Subjects("helm", "osv", "Go", Map.of("helm.sh/helm/v3", 3, "helm.sh/helm/v4", 4), null),
            new Subjects("coredns", "osv", "Go", Map.of("github.com/coredns/coredns", 0), null),
            new Subjects("traefik", "osv", "Go", Map.of("github.com/traefik/traefik/v3", 3), null),
            new Subjects("flannel", "osv", "Go", Map.of("github.com/flannel-io/flannel", 0), null),
            new Subjects("kustomize", "none", null, Map.of(), null));

    /** coverage.sources 값. */
    public List<String> sources() {
        return switch (kind) {
            case "osv" -> repo == null ? List.of("osv") : List.of("osv", "ghsa-repo");
            case "gitlab" -> List.of("gitlab-cna");
            case "kubernetes" -> List.of("cve-org");
            default -> List.of();
        };
    }
}
