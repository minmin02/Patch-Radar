package io.patchradar.relation;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import tools.jackson.databind.json.JsonMapper;

/** 도구별 추출기. 픽스처는 R2 1절 샘플 태그의 실제 파일. */
class ExtractorTest {
    static final String API = "http://release-api.test";
    final JsonMapper json = JsonMapper.builder().build();
    final FakeHttp http = FakeHttp.withR2Samples();
    final Extractor ex = new Extractor(http, json, API + "/");

    Extractor.Result run(String tool, String key, String version, String url) {
        return ex.extract(new Extractor.Release(tool, key, version, 414, url));
    }

    static Relation row(Extractor.Result r, String relation, String target) {
        return r.rows().stream().filter(x -> x.relation().equals(relation) && x.target().equals(target))
                .findFirst().orElseThrow(() -> new AssertionError("no " + relation + " " + target));
    }

    static void assertEmbed(Relation r, String version, String raw, boolean fork) {
        assertEquals(version, r.targetVersion(), r.target());
        assertEquals(raw, r.targetVersionRaw(), r.target());
        assertEquals(fork, r.isFork(), r.target());
        assertNull(r.note(), r.target());
        assertEquals("auto", r.method());
        assertFalse(r.sourceUrls().isEmpty());
    }

    @Test
    void k3sReleaseNoteTable() {
        String url = "https://github.com/k3s-io/k3s/releases/tag/v1.37.2%2Bk3s1";
        http.pages.put(API + "/api/releases/414",
                json.writeValueAsString(Map.of("id", 414, "body", FakeHttp.fixture("k3s-body.md"))));
        var r = run("k3s", "v1.37.2+k3s1", "1.37.2+k3s1", url);
        assertFalse(r.transientFailure());
        assertEquals(13, r.rows().size());
        assertEmbed(row(r, "embeds", "kubernetes"), "1.37.2", "v1.37.2", false);
        Relation etcd = row(r, "embeds", "etcd");
        assertEmbed(etcd, "3.7.1", "v3.7.1-k3s3", true);
        assertEquals("pkg:golang/go.etcd.io/etcd/server/v3@3.7.1", etcd.purl());
        assertEquals("1.37.2+k3s1", etcd.version());
        assertEquals(List.of(url), etcd.sourceUrls());
        assertEquals("pkg:golang/github.com/containerd/containerd/v2@2.3.7", row(r, "embeds", "containerd").purl());
        assertEmbed(row(r, "embeds", "containerd"), "2.3.7", "v2.3.7-k3s1", true);
        assertEmbed(row(r, "embeds", "runc"), "1.4.2", "v1.4.2", false);
        assertEmbed(row(r, "embeds", "flannel"), "0.28.10", "v0.28.10", false); // 행 끝 공백
        assertEmbed(row(r, "embeds", "traefik"), "3.7.15", "v3.7.15", false);
        assertEmbed(row(r, "embeds", "coredns"), "1.14.7", "v1.14.7", false);
        assertEmbed(row(r, "embeds", "sqlite"), "3.53.4", "3.53.4", false);
        assertEmbed(row(r, "embeds", "kubernetes-gateway-api-crd"), "1.6.301", "1.6.301", false); // 표기 흔들림
    }

    @Test
    void k3sWithoutTableFallsBackToTag() {
        http.pages.put(API + "/api/releases/414", json.writeValueAsString(Map.of("id", 414, "body", "no table")));
        var r = run("k3s", "v1.37.3+k3s1", "1.37.3+k3s1", "https://example.com/k3s");
        assertEquals(1, r.rows().size());
        Relation k = row(r, "embeds", "kubernetes");
        assertEquals("1.37.3", k.targetVersion());
        assertTrue(k.note().contains("태그에서 추론"));
    }

    @Test
    void argocdToolVersionsAndTestedKubernetes() {
        var r = run("argocd", "v3.6.3", "3.6.3", "https://github.com/argoproj/argo-cd/releases/tag/v3.6.3");
        assertEmbed(row(r, "embeds", "helm"), "4.3.2", "4.3.2", false);
        assertEquals("pkg:golang/helm.sh/helm/v4@4.3.2", row(r, "embeds", "helm").purl());
        assertEmbed(row(r, "embeds", "kustomize"), "5.8.3", "5.8.3", false);
        assertEmbed(row(r, "embeds", "git-lfs"), "3.8.1", "3.8.1", false);
        var sup = r.rows().stream().filter(x -> x.relation().equals("supports")).toList();
        assertEquals(3, sup.size());
        Relation s = sup.getFirst();
        assertEquals(">= 3.6.0, < 3.7.0", s.version());
        assertEquals("kubernetes", s.target());
        assertEquals(">= 1.34.0, < 1.38.0", s.targetVersion());
        assertEquals("tested", s.strength());
        assertEquals(List.of(Extractor.GH + "argoproj/argo-cd/v3.6.3/docs/operator-manual/tested-kubernetes-versions.md"),
                s.sourceUrls());
        assertEquals(">= 1.32.0, < 1.36.0", sup.get(2).targetVersion());
    }

    @Test
    void argocdOlderToolVersionsFormat() {
        http.fixture(Extractor.GH + "argoproj/argo-cd/v3.5.9/hack/tool-versions.sh", "argocd-v3.5.9-tool-versions.sh");
        var r = run("argocd", "v3.5.9", "3.5.9", "u");
        assertEmbed(row(r, "embeds", "helm"), "4.2.1", "4.2.1", false);
        assertEmbed(row(r, "embeds", "kustomize"), "5.8.1", "5.8.1", false);
        assertEmbed(row(r, "embeds", "git-lfs"), "3.8.1", "3.8.1", false);
        assertNull(row(r, "supports", "kubernetes").targetVersion()); // tested 표 파일 없음(404) → 판정 불가로 남김
    }

    @Test
    void harborMakefileAndDb() {
        var r = run("harbor", "v2.15.5", "2.15.5", "u");
        assertEmbed(row(r, "embeds", "trivy"), "0.76.2", "v0.76.2", false);
        assertEmbed(row(r, "embeds", "harbor-scanner-trivy"), "0.40.1", "v0.40.1", false);
        assertEmbed(row(r, "embeds", "distribution"), "2.8.3", "v2.8.3-patch-redis", true);
        assertEmbed(row(r, "embeds", "go"), "1.27.3", "1.27.3", false);
        Relation pg = row(r, "embeds", "postgresql");
        assertEquals("18", pg.targetVersion()); // pg_upgrade용 15가 아니라 18
        assertTrue(pg.note().contains("major"));
    }

    @Test
    void gitlabOmnibusSoftware() {
        var r = run("gitlab", "https://about.gitlab.com/releases/x", "19.4.11", "u");
        assertEmbed(row(r, "embeds", "postgresql"), "17.12", "17.12", false);
        assertEmbed(row(r, "embeds", "nginx"), "1.31.9", "release-1.31.9", false);
        assertEmbed(row(r, "embeds", "redis"), "7.2.16", "7.2.16", false);
        assertEmbed(row(r, "embeds", "container-registry"), "4.41.0", "v4.41.0-gitlab", true);
    }

    @Test
    void jenkinsWinstoneAndJetty() {
        var r = run("jenkins", "https://www.jenkins.io/changelog-stable/#v2.580.2", "2.580.2", "u");
        assertEmbed(row(r, "embeds", "winstone"), "8.1053.v85e6c1a_3b_278", "8.1053.v85e6c1a_3b_278", false);
        Relation jetty = row(r, "embeds", "jetty");
        assertEmbed(jetty, "12.1.14", "12.1.14", false);
        assertEquals(2, jetty.sourceUrls().size());
    }

    @Test
    void sonarqubeGiteaKubernetesDependencyTrack() {
        assertEmbed(row(run("sonarqube", "26.11.0.134175", "26.11.0.134175", "u"), "embeds", "elasticsearch"),
                "9.4.7", "9.4.7", false);
        assertEmbed(row(run("gitea", "v28.4.0", "28.4.0", "u"), "embeds", "go"), "1.27.4", "1.27.4", false);
        var k8s = run("kubernetes", "v1.37.2", "1.37.2", "u");
        assertEquals(1, k8s.rows().size()); // etcd·CoreDNS(dependencies.yaml)는 embeds가 아니다
        assertEmbed(row(k8s, "embeds", "go"), "1.26.10", "1.26.10", false);
        var dt = run("dependency-track", "5.2.2", "5.2.2", "u");
        assertEmbed(row(dt, "embeds", "jetty"), "12.1.15", "12.1.15", false);
        assertEmbed(row(dt, "embeds", "java"), "25.0.5", "25.0.5_8-jdk-alpine", false);
        assertEmbed(row(dt, "embeds", "alpine"), "3.24.4", "3.24.4", false);
    }

    @Test
    void failuresAreKeptAsUnknown() {
        var missing = run("harbor", "v9.9.9", "9.9.9", "u"); // 404
        assertFalse(missing.transientFailure());
        Relation trivy = row(missing, "embeds", "trivy");
        assertNull(trivy.targetVersion());
        assertTrue(trivy.note().contains("404"), trivy.note());

        http.fail.add(Extractor.GH + "go-gitea/gitea/v1.0.0/go.mod");
        var down = run("gitea", "v1.0.0", "1.0.0", "u");
        assertTrue(down.transientFailure());
        assertTrue(row(down, "embeds", "go").note().contains("503"));

        assertTrue(run("argocd", "stable", null, "u").rows().isEmpty()); // version null → embeds 없음
    }

    @Test
    void normalizeAndRanges() {
        assertEquals(new Extractor.Norm("3.7.1", true), Extractor.normalize("v3.7.1-k3s3"));
        assertEquals(new Extractor.Norm("1.0.0-rc1", false), Extractor.normalize("v1.0.0-rc1"));
        assertEquals(new Extractor.Norm("1.27.4", false), Extractor.normalize("go1.27.4"));
        assertNull(Extractor.normalize("latest"));
        assertEquals(">= 1.36.0, < 1.38.0 || >= 1.33.0, < 1.35.0", Extractor.minorsRange("v1.37, v1.36, v1.34, v1.33"));
        assertNull(Extractor.minorsRange("none"));
    }
}
