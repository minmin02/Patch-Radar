package io.patchradar.vuln;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.data.domain.Range;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import io.patchradar.vuln.Advisory.Cond;
import io.patchradar.vuln.Advisory.Interval;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;
import tools.jackson.databind.node.ObjectNode;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = "patchradar.poll.enabled=false")
class VulnIntegrationTest {

    // 다른 워커 테스트와 같은 Redis·DB를 쓰므로 스트림 키와 subject를 테스트마다 고유하게
    static final String KEY = "test.vuln.detected." + UUID.randomUUID();
    static final String RUN = UUID.randomUUID().toString().substring(0, 8);
    static final String S1 = "t" + RUN + "-jenkins";
    static final String S2 = "t" + RUN + "-containerd";
    static final JsonMapper JSON = JsonMapper.builder().build();

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("patchradar.stream.key", () -> KEY);
    }

    @LocalServerPort int port;
    @Autowired AdvisoryStore store;
    @Autowired StringRedisTemplate redis;
    @Autowired JdbcClient db;

    @AfterEach
    void cleanup() {
        db.sql("delete from advisory where subject in (:s)").param("s", List.of(S1, S2)).update();
        redis.delete(KEY);
    }

    // vuln-api.yaml listAdvisories 예시 그대로(subject만 테스트용)
    static Advisory jenkinsExample(String severity, String patched) {
        return jenkinsExample(severity, patched, List.of("CWE-79"));
    }

    static Advisory jenkinsExample(String severity, String patched, List<String> cwes) {
        return new Advisory(S1, "GHSA-g28p-6mcc-v4rv", List.of("CVE-2026-53439"), "Example summary from the advisory title",
                cwes, severity, "https://github.com/advisories/GHSA-g28p-6mcc-v4rv", "2026-11-04T00:00:00Z",
                "2026-11-05T00:00:00Z", "OK", List.of(
                        new Interval(List.of(new Cond("<", "2.555.3")), Map.of(), patched, "osv"),
                        new Interval(List.of(new Cond(">=", "2.556"), new Cond("<", "2.568")), Map.of(), "2.568", "osv")));
    }

    static Advisory noRangeExample() {
        return new Advisory(S2, "GHSA-xxxx-xxxx-xxxx", List.of(), "Advisory whose range string failed strict parsing", List.of(),
                null,
                "https://github.com/containerd/containerd/security/advisories/GHSA-xxxx-xxxx-xxxx",
                "2026-10-01T00:00:00Z", "2026-10-01T00:00:00Z", "NO_RANGE", List.of());
    }

    JsonNode get(String path, int expectedStatus) throws Exception {
        HttpResponse<String> res = HttpClient.newHttpClient().send(
                HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).build(),
                HttpResponse.BodyHandlers.ofString());
        assertThat(res.statusCode()).isEqualTo(expectedStatus);
        return JSON.readTree(res.body());
    }

    @Test
    void saveIsIdempotentAndPublishesOnRangeOrSeverityChange() {
        assertThat(store.save(jenkinsExample("medium", "2.555.3"))).isEqualTo("new");
        assertThat(store.save(jenkinsExample("medium", "2.555.3"))).isNull();
        Advisory summaryOnly = jenkinsExample("medium", "2.555.3");
        summaryOnly = new Advisory(S1, summaryOnly.advisoryId(), summaryOnly.aliases(), "changed summary",
                summaryOnly.cwes(), summaryOnly.severity(), summaryOnly.url(), summaryOnly.publishedAt(), summaryOnly.modifiedAt(),
                summaryOnly.rangeStatus(), summaryOnly.intervals());
        assertThat(store.save(summaryOnly)).isNull(); // 갱신만, 이벤트 없음
        assertThat(store.save(jenkinsExample("high", "2.555.3"))).isEqualTo("updated");
        assertThat(store.save(jenkinsExample("high", "2.555.4"))).isEqualTo("updated");

        var records = redis.opsForStream().range(KEY, Range.unbounded());
        assertThat(records).hasSize(3);
        JsonNode e = JSON.readTree((String) records.get(2).getValue().get("payload"));
        assertThat(e.propertyNames()).containsExactlyInAnyOrder("eventId", "occurredAt", "change", "advisory");
        assertThat(e.get("change").asString()).isEqualTo("updated");
        assertThat(e.get("advisory").propertyNames()).containsExactlyInAnyOrder("subject", "advisoryId", "aliases",
                "summary", "cwes", "severity", "url", "publishedAt", "modifiedAt", "rangeStatus", "intervals");
        assertThat(e.get("advisory").get("intervals").get(0).get("patched").asString()).isEqualTo("2.555.4");
    }

    @Test
    void cwesOnlyChangeUpdatesWithoutEvent() {
        assertThat(store.save(jenkinsExample("medium", "2.555.3", List.of()))).isEqualTo("new");
        assertThat(store.save(jenkinsExample("medium", "2.555.3", List.of("CWE-79", "CWE-862")))).isNull();
        assertThat(redis.opsForStream().range(KEY, Range.unbounded())).hasSize(1);
        String data = db.sql("select data from advisory where subject = ?").param(S1).query(String.class).single();
        assertThat(JSON.readTree(data).get("cwes").toString()).isEqualTo("[\"CWE-79\",\"CWE-862\"]");
    }

    @Test
    void listMatchesContractExample() throws Exception {
        store.save(noRangeExample());
        store.save(jenkinsExample("medium", "2.555.3"));

        JsonNode res = get("/api/vulns?subject=" + S1 + "&subject=" + S2, 200);
        assertThat(res.propertyNames()).containsExactlyInAnyOrder("generatedAt", "items");
        assertThat(res.get("generatedAt").asString()).matches("\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\dZ");

        JsonNode expected = JSON.readTree("""
                [{"subject":"jenkins","advisoryId":"GHSA-g28p-6mcc-v4rv","aliases":["CVE-2026-53439"],
                  "summary":"Example summary from the advisory title","cwes":["CWE-79"],"severity":"medium",
                  "url":"https://github.com/advisories/GHSA-g28p-6mcc-v4rv","publishedAt":"2026-11-04T00:00:00Z",
                  "modifiedAt":"2026-11-05T00:00:00Z","rangeStatus":"OK","intervals":[
                   {"conds":[{"op":"<","version":"2.555.3"}],"qualifier":{},"patched":"2.555.3","source":"osv"},
                   {"conds":[{"op":">=","version":"2.556"},{"op":"<","version":"2.568"}],"qualifier":{},"patched":"2.568","source":"osv"}]},
                 {"subject":"containerd","advisoryId":"GHSA-xxxx-xxxx-xxxx","aliases":[],
                  "summary":"Advisory whose range string failed strict parsing","cwes":[],"severity":null,
                  "url":"https://github.com/containerd/containerd/security/advisories/GHSA-xxxx-xxxx-xxxx",
                  "publishedAt":"2026-10-01T00:00:00Z","modifiedAt":"2026-10-01T00:00:00Z","rangeStatus":"NO_RANGE","intervals":[]}]""");
        ((ObjectNode) expected.get(0)).put("subject", S1);
        ((ObjectNode) expected.get(1)).put("subject", S2);
        assertThat(res.get("items")).isEqualTo(expected); // 최신 발행순

        assertThat(get("/api/vulns?subject=" + S2, 200).get("items")).hasSize(1);
        assertThat(get("/api/vulns", 200).get("items").size()).isGreaterThanOrEqualTo(2);
    }

    @Test
    void invalidSubjectIs400() throws Exception {
        JsonNode err = get("/api/vulns?subject=Bad_Id", 400);
        assertThat(err.get("code").asString()).isEqualTo("BAD_REQUEST");
        assertThat(err.has("message")).isTrue();
    }

    @Test
    void coverageListsAllSubjects() throws Exception {
        JsonNode res = get("/api/vulns/coverage", 200);
        assertThat(res).hasSize(Subjects.ALL.size());
        for (JsonNode c : res) {
            assertThat(c.propertyNames()).containsExactlyInAnyOrder("subject", "status", "sources", "lastSyncedAt");
            if (c.get("subject").asString().equals("sonarqube") || c.get("subject").asString().equals("kustomize")) {
                assertThat(c.get("status").asString()).isEqualTo("NO_SOURCE");
                assertThat(c.get("sources")).isEmpty();
                assertThat(c.get("lastSyncedAt").isNull()).isTrue();
            }
            if (c.get("subject").asString().equals("argocd")) {
                assertThat(c.get("status").asString()).isEqualTo("COVERED");
                assertThat(c.get("sources").toString()).isEqualTo("[\"osv\",\"ghsa-repo\"]");
            }
        }
    }

    @Test
    void healthIsUp() throws Exception {
        assertThat(get("/actuator/health", 200).get("status").asString()).isEqualTo("UP");
    }
}
