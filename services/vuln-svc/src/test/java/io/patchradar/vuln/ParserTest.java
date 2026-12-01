package io.patchradar.vuln;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

import org.junit.jupiter.api.Test;

import io.patchradar.vuln.Advisory.Interval;
import tools.jackson.databind.json.JsonMapper;

/** 픽스처는 2026-12-01 실제 응답(R1 호출과 같은 URL)에서 발췌했다. */
class ParserTest {

    static final JsonMapper JSON = JsonMapper.builder().build();

    static String fixture(String name) throws Exception {
        return Files.readString(Path.of("src/test/resources/fixtures/" + name));
    }

    static Subjects subject(String id) {
        return Subjects.ALL.stream().filter(s -> s.id().equals(id)).findFirst().orElseThrow();
    }

    static Advisory find(List<Advisory> list, String id) {
        return list.stream().filter(a -> a.advisoryId().equals(id)).findFirst().orElseThrow();
    }

    static String json(Object o) {
        return JSON.writeValueAsString(o);
    }

    @Test
    void versionNormalization() {
        assertThat(Version.canonical(" v1.27.5\\+k3s1")).isEqualTo("1.27.5+k3s1");
        assertThat(Version.canonical("2.13.5+incompatible")).isEqualTo("2.13.5");
        assertThat(Version.canonical("jenkins-2.555.3")).isEqualTo("2.555.3");
        assertThat(Version.parse("k3s", "1.35.0+k3s1").compareTo(Version.parse("k3s", "1.35.0+k3s3"))).isNegative();
        assertThat(Version.parse("k3s", "1.34.13+k3s1").compareTo(Version.parse("k3s", "1.34.13"))).isZero();
        assertThat(Version.parse("gitlab", "v19.6.1-ee").pre()).isNull();
        assertThat(Version.parse("gitlab", "v19.6.1-ee").edition()).isEqualTo("ee");
        assertThat(Version.parse("jenkins", "2.555").compareTo(Version.parse("jenkins", "2.555.3"))).isNegative();
        assertThat(Version.parse("argocd", "3.4.0-rc10").compareTo(Version.parse("argocd", "3.4.0-rc9"))).isPositive();
        assertThat(Version.parse("gitea", "1.22.0-dev").compareTo(Version.parse("gitea", "1.22.0-rc0"))).isNegative();
        assertThat(Version.parse("kubernetes", "1.36.0-rc.1").compareTo(Version.parse("kubernetes", "1.36.0"))).isNegative();
        assertThat(Version.parse("sonarqube", "26.5.0.122743b").compareTo(Version.parse("sonarqube", "26.6.0"))).isNegative();
        assertThat(Version.parse("kubernetes", "latest")).isNull();
        assertThat(Version.parse("gitlab", "19.x")).isNull();
    }

    @Test
    void osvArgocdMatchesContractExample() throws Exception {
        List<Advisory> list = Parsers.merge(Parsers.osv(subject("argocd"), fixture("osv-argocd.json")));
        assertThat(list).extracting(Advisory::advisoryId)
                .containsExactlyInAnyOrder("GHSA-j6cw-g6p4-7hch", "GHSA-2hj5-g64g-fp6p"); // GO-2026-6701은 alias로 병합

        Advisory a = find(list, "GHSA-j6cw-g6p4-7hch");
        assertThat(a.aliases()).containsExactly("CVE-2026-55797", "GO-2026-6701");
        assertThat(a.cwes()).containsExactly("CWE-78"); // OSV database_specific.cwe_ids, cwe_ids 없는 GO 레코드와 병합
        assertThat(a.url()).isEqualTo("https://github.com/advisories/GHSA-j6cw-g6p4-7hch");
        assertThat(a.rangeStatus()).isEqualTo("OK");
        // vuln-detected.schema.json 예시의 세 구간을 포함한 전체 구간(GHSA 레코드 기준, GO 레코드의 introduced: 0은 쓰지 않음)
        assertThat(JSON.readTree(json(a.intervals()))).isEqualTo(JSON.readTree("""
                [
                 {"conds":[{"op":">=","version":"2.11.0"},{"op":"<=","version":"2.14.21"}],"qualifier":{"goModuleMajor":2},"patched":null,"source":"osv"},
                 {"conds":[{"op":">=","version":"3.0.0"},{"op":"<","version":"3.3.15"}],"qualifier":{"goModuleMajor":3},"patched":"3.3.15","source":"osv"},
                 {"conds":[{"op":">=","version":"3.4.0"},{"op":"<","version":"3.4.10"}],"qualifier":{"goModuleMajor":3},"patched":"3.4.10","source":"osv"},
                 {"conds":[{"op":">=","version":"3.5.0"},{"op":"<","version":"3.5.4"}],"qualifier":{"goModuleMajor":3},"patched":"3.5.4","source":"osv"},
                 {"conds":[{"op":">=","version":"3.6.0-rc1"},{"op":"<","version":"3.6.0-rc2"}],"qualifier":{"goModuleMajor":3},"patched":"3.6.0-rc2","source":"osv"}
                ]"""));

        Advisory b = find(list, "GHSA-2hj5-g64g-fp6p");
        assertThat(b.severity()).isEqualTo("critical");
        assertThat(b.cwes()).containsExactly("CWE-79");
        assertThat(json(b.intervals().get(0))).isEqualTo(
                "{\"conds\":[{\"op\":\">=\",\"version\":\"1.2.0-rc1\"},{\"op\":\"<=\",\"version\":\"1.8.7\"}],"
                        + "\"qualifier\":{\"goModuleMajor\":1},\"patched\":null,\"source\":\"osv\"}");
        assertThat(json(b.intervals().get(3))).isEqualTo( // introduced 0 → 하한 없음
                "{\"conds\":[{\"op\":\"<\",\"version\":\"3.0.4\"}],\"qualifier\":{\"goModuleMajor\":3},"
                        + "\"patched\":\"3.0.4\",\"source\":\"osv\"}");
    }

    @Test
    void osvGiteaPrefersModulePathWithFix() throws Exception {
        List<Advisory> list = Parsers.merge(Parsers.osv(subject("gitea"), fixture("osv-gitea.json")));
        // GO-2026-6433: 구 경로 code.gitea.io/gitea는 introduced 1.17.0만(상한 없음) → 수정 버전이 있는 gitea.dev 경로만 쓴다
        Advisory go = find(list, "GHSA-rcr6-4jqh-j84m");
        assertThat(go.aliases()).containsExactly("CVE-2026-60004", "GO-2026-6433");
        assertThat(go.url()).isEqualTo("https://osv.dev/vulnerability/GO-2026-6433");
        assertThat(json(go.intervals())).isEqualTo(
                "[{\"conds\":[{\"op\":\"<\",\"version\":\"1.27.1\"}],\"qualifier\":{},\"patched\":\"1.27.1\",\"source\":\"osv\"}]");
        // GHSA-2wm4: 두 경로 범위가 같으면 하나로
        assertThat(find(list, "GHSA-2wm4-vwp6-v7xc").intervals()).hasSize(1);
    }

    @Test
    void osvJenkinsMatchesContractExample() throws Exception {
        Advisory a = Parsers.merge(Parsers.osv(subject("jenkins"), fixture("osv-jenkins.json"))).get(0);
        assertThat(a.advisoryId()).isEqualTo("GHSA-g28p-6mcc-v4rv");
        assertThat(a.aliases()).containsExactly("CVE-2026-53439");
        assertThat(a.severity()).isEqualTo("medium");
        assertThat(JSON.readTree(json(a.intervals()))).isEqualTo(JSON.readTree("""
                [{"conds":[{"op":"<","version":"2.555.3"}],"qualifier":{},"patched":"2.555.3","source":"osv"},
                 {"conds":[{"op":">=","version":"2.556"},{"op":"<","version":"2.568"}],"qualifier":{},"patched":"2.568","source":"osv"}]"""));
    }

    @Test
    void osvGoOnlyRecordWithoutUpperBoundIsNoRange() {
        String json = """
                {"vulns":[{"id":"GO-2026-0001","aliases":["CVE-2026-0001"],"summary":"s","published":"2026-01-01T00:00:00Z",
                 "modified":"2026-01-01T00:00:00Z","affected":[{"package":{"name":"github.com/goharbor/harbor","ecosystem":"Go"},
                 "ranges":[{"type":"SEMVER","events":[{"introduced":"0"}]}]}]}]}""";
        Advisory a = Parsers.merge(Parsers.osv(subject("harbor"), json)).get(0);
        assertThat(a.advisoryId()).isEqualTo("CVE-2026-0001");
        assertThat(a.rangeStatus()).isEqualTo("NO_RANGE");
        assertThat(a.intervals()).isEmpty();
    }

    @Test
    void repoHarborPicksPatchedPerInterval() throws Exception {
        List<Advisory> list = Parsers.merge(Parsers.repo(subject("harbor"), fixture("repo-harbor.json")));
        Advisory a = find(list, "GHSA-x955-mxjx-g5cj");
        assertThat(a.rangeStatus()).isEqualTo("OK");
        assertThat(a.url()).isEqualTo("https://github.com/goharbor/harbor/security/advisories/GHSA-x955-mxjx-g5cj");
        assertThat(a.intervals()).extracting(Interval::patched).containsExactly(null, null, "2.15.3");
        assertThat(a.intervals()).extracting(Interval::source).containsOnly("ghsa-repo");
        assertThat(a.cwes()).containsExactly("CWE-754"); // 저장소 공지 cwes[].cwe_id
        assertThat(find(list, "GHSA-jw3v-7jvc-pfmx").cwes()).containsExactly("CWE-400");
        assertThat(find(list, "GHSA-jw3v-7jvc-pfmx").intervals()).extracting(Interval::patched)
                .containsExactly("2.13.6", "2.14.5", "2.15.3");
    }

    @Test
    void repoEtcdAmbiguousRangesAreKeptAsNoRange() throws Exception {
        List<Advisory> list = Parsers.merge(Parsers.repo(subject("etcd"), fixture("repo-etcd.json")));
        assertThat(list).hasSize(3); // 버리지 않는다
        // [<=3.7.0 → 3.7.1] OR [<=3.6.13 → 3.6.14] ...: 3.6.14가 첫 구간 안에 든다(의미 모순)
        assertThat(find(list, "GHSA-6vch-q96h-7gc3").rangeStatus()).isEqualTo("NO_RANGE");
        assertThat(find(list, "GHSA-6vch-q96h-7gc3").intervals()).isEmpty();
        assertThat(list).allSatisfy(x -> assertThat(x.cwes()).isEmpty()); // cwes: [] → 빈 배열
        assertThat(find(list, "GHSA-3p4g-rcw5-8298").rangeStatus()).isEqualTo("NO_RANGE"); // "< v3.4.26 and < v3.5.9"
        Advisory ok = find(list, "GHSA-5x4g-q5rc-36jp");
        assertThat(json(ok.intervals())).isEqualTo(
                "[{\"conds\":[{\"op\":\"<=\",\"version\":\"3.4.9\"}],\"qualifier\":{},\"patched\":\"3.4.22\",\"source\":\"ghsa-repo\"}]");
    }

    @Test
    void strictRangeStringRejectsR1Samples() {
        Map<String, Object> q = Map.of();
        for (String bad : List.of("<=1.3.5,<=1.4.2,<=1.5.0-rc.2", ">= 2.2.0, < 2.2.10, >= 2.3.0, < 2.3.7",
                ">= 2.0.0 < 2.0.13", "3.2.0 through 3.2.11, 3.3.9, and 3.4.1", "3.2.0 - 3.3.8", "<=3.20.1,<=4.1.3",
                "", ">= 2.0.0,", "< 1.0, = 0.9", ">= 2.0.0, < 1.0.0")) {
            assertThat(Parsers.rangeString("argocd", bad, "", q, "ghsa-repo")).as(bad).isNull();
        }
        List<Interval> ok = Parsers.rangeString("argocd", ">= 3.0.0, < 3.4.15 || >= 3.5.0, < 3.5.9 || >= 3.6.0, < 3.6.3",
                "3.6.3, 3.5.9, 3.4.15", Map.of("goModuleMajor", 3), "ghsa-repo");
        assertThat(ok).extracting(Interval::patched).containsExactly("3.4.15", "3.5.9", "3.6.3");
        assertThat(Parsers.rangeString("argocd", "= 3.6.0-rc1", "3.6.0-rc2", q, "ghsa-repo").get(0).patched())
                .isEqualTo("3.6.0-rc2");
        assertThat(Parsers.rangeString("k3s", "<=v1.33.9+k3s1", "", q, "ghsa-repo").get(0).conds().get(0).version())
                .isEqualTo("1.33.9+k3s1");
    }

    @Test
    void mergePrefersOsvRangesOverRepo() throws Exception {
        List<Parsers.Rec> recs = new ArrayList<>(Parsers.osv(subject("argocd"), fixture("osv-argocd.json")));
        recs.addAll(Parsers.repo(subject("argocd"), """
                [{"ghsa_id":"GHSA-j6cw-g6p4-7hch","cve_id":"CVE-2026-55797","html_url":"https://github.com/argoproj/argo-cd/security/advisories/GHSA-j6cw-g6p4-7hch",
                  "summary":"repo summary","severity":"high","cwes":[{"cwe_id":"CWE-918"},{"cwe_id":"CWE-78"},{"cwe_id":"CWE-22"},{"cwe_id":"cwe-1"},{"cwe_id":"CWE-123456"}],"published_at":"2026-11-18T00:00:00Z","updated_at":"2026-11-20T00:00:00Z",
                  "withdrawn_at":null,"vulnerabilities":[{"package":{"name":"github.com/argoproj/argo-cd/v3"},"vulnerable_version_range":"< 9.9.9","patched_versions":"9.9.9"}]},
                 {"ghsa_id":"GHSA-aaaa-bbbb-cccc","cve_id":null,"html_url":"https://github.com/argoproj/argo-cd/security/advisories/GHSA-aaaa-bbbb-cccc",
                  "summary":"repo only","severity":"unknown","published_at":"2026-11-25T00:00:00Z","updated_at":"2026-11-25T00:00:00Z",
                  "withdrawn_at":null,"vulnerabilities":[{"package":{"name":"github.com/argoproj/argo-cd/v3"},"vulnerable_version_range":">= 3.6.0, < 3.6.3","patched_versions":"3.6.3"}]}]"""));
        List<Advisory> list = Parsers.merge(recs);
        assertThat(list).hasSize(3);
        Advisory a = find(list, "GHSA-j6cw-g6p4-7hch");
        assertThat(a.cwes()).containsExactly("CWE-22", "CWE-78", "CWE-918"); // 병합 레코드의 합집합, 번호 오름차순
        assertThat(a.intervals()).hasSize(5).extracting(Interval::source).containsOnly("osv");
        Advisory repoOnly = find(list, "GHSA-aaaa-bbbb-cccc");
        assertThat(repoOnly.severity()).isNull();
        assertThat(json(repoOnly.intervals())).isEqualTo("[{\"conds\":[{\"op\":\">=\",\"version\":\"3.6.0\"},"
                + "{\"op\":\"<\",\"version\":\"3.6.3\"}],\"qualifier\":{\"goModuleMajor\":3},\"patched\":\"3.6.3\",\"source\":\"ghsa-repo\"}]");
    }

    @Test
    void gitlabCna() throws Exception {
        Advisory a = Parsers.cve5("gitlab", fixture("cve-gitlab.json"), Parsers::gitlabProduct, "gitlab-cna", null, "");
        assertThat(a.advisoryId()).isEqualTo("CVE-2026-0595");
        assertThat(a.severity()).isEqualTo("high");
        assertThat(a.cwes()).containsExactly("CWE-79"); // CVE JSON 5 problemTypes[].descriptions[].cweId
        assertThat(a.publishedAt()).isEqualTo("2026-02-11T11:33:56Z"); // 오프셋 없는 값은 UTC
        assertThat(a.url()).isEqualTo("https://www.cve.org/CVERecord?id=CVE-2026-0595");
        assertThat(JSON.readTree(json(a.intervals()))).isEqualTo(JSON.readTree("""
                [{"conds":[{"op":">=","version":"13.9"},{"op":"<","version":"18.6.6"}],"qualifier":{},"patched":null,"source":"gitlab-cna"},
                 {"conds":[{"op":">=","version":"18.7"},{"op":"<","version":"18.7.4"}],"qualifier":{},"patched":null,"source":"gitlab-cna"},
                 {"conds":[{"op":">=","version":"18.8"},{"op":"<","version":"18.8.4"}],"qualifier":{},"patched":null,"source":"gitlab-cna"}]"""));
        String otherProduct = fixture("cve-gitlab.json").replace("\"product\": \"GitLab\"", "\"product\": \"GitLab Runner\"");
        assertThat(Parsers.cve5("gitlab", otherProduct, Parsers::gitlabProduct, "gitlab-cna", null, "")).isNull();
    }

    @Test
    void kubernetesFeedAndCveOrg() throws Exception {
        List<String[]> feed = Parsers.kubernetesFeed(fixture("k8s-feed.json"));
        assertThat(feed).extracting(i -> i[0]).containsExactlyInAnyOrder("CVE-2026-2270", "CVE-2026-116472");

        Advisory a = Parsers.cve5("kubernetes", fixture("cve-k8s-core.json"), Parsers::kubernetesCore, "cve-org",
                "https://github.com/kubernetes/kubernetes/issues/1", "feed summary");
        assertThat(a.summary()).isEqualTo("StatefulSet and ControllerRevision write permissions allow cross-namespace pod creation");
        assertThat(a.url()).isEqualTo("https://github.com/kubernetes/kubernetes/issues/1");
        assertThat(a.intervals()).hasSize(4);
        assertThat(a.cwes()).containsExactly("CWE-639");
        assertThat(json(a.intervals().get(0))).isEqualTo("{\"conds\":[{\"op\":\">=\",\"version\":\"1.34.0\"},"
                + "{\"op\":\"<=\",\"version\":\"1.34.11\"}],\"qualifier\":{},\"patched\":null,\"source\":\"cve-org\"}");
        // ingress-nginx는 core가 아니다
        assertThat(Parsers.cve5("kubernetes", fixture("cve-k8s-ingress.json"), Parsers::kubernetesCore, "cve-org", "", ""))
                .isNull();
        // 경계가 정규화되지 않으면 버리지 않고 NO_RANGE
        Advisory bad = Parsers.cve5("kubernetes", fixture("cve-k8s-core.json").replace("\"v1.35.8\"", "\"unspecified\""),
                Parsers::kubernetesCore, "cve-org", "", "");
        assertThat(bad.rangeStatus()).isEqualTo("NO_RANGE");
        assertThat(bad.intervals()).isEmpty();
    }

    @Test
    void cwesKeepOnlyValidIdsSortedByNumber() {
        assertThat(Parsers.cwes(List.of("CWE-79", "CWE-400", "CWE-79", "NVD-CWE-Other", "CWE-noinfo", "CWE-20", "")))
                .containsExactly("CWE-20", "CWE-79", "CWE-400");
    }
}
