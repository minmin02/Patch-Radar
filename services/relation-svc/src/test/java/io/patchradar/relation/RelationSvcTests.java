package io.patchradar.relation;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BooleanSupplier;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class RelationSvcTests {
    static final String KEY = "test.release.stored." + UUID.randomUUID();
    static final String API = "http://release-api.test";
    static final FakeHttp HTTP = FakeHttp.withR2Samples();
    static final String K3S_URL = "https://github.com/k3s-io/k3s/releases/tag/v1.37.2%2Bk3s1";

    @DynamicPropertySource
    static void props(DynamicPropertyRegistry r) {
        r.add("patchradar.stream.key", () -> KEY);
        r.add("patchradar.release-api.url", () -> API);
        r.add("patchradar.backfill.limit", () -> "0"); // 백필은 테스트에서 직접 부른다
    }

    @TestConfiguration
    static class Fakes {
        @Bean
        @Primary
        Http fakeHttp() {
            return HTTP;
        }
    }

    @LocalServerPort int port;
    @Autowired StringRedisTemplate redis;
    @Autowired JdbcClient jdbc;
    @Autowired JsonMapper json;
    @Autowired Startup startup;
    final HttpClient client = HttpClient.newHttpClient();
    volatile String lastId = "0-0";

    @AfterAll
    static void cleanup(@Autowired StringRedisTemplate r, @Autowired JdbcClient j) {
        r.delete(KEY);
        j.sql("DELETE FROM relation").update(); // 시드 포함, 테스트가 만든 행 전부
    }

    @BeforeEach
    void clean() throws Exception {
        await(this::drained);
        jdbc.sql("DELETE FROM relation WHERE method = 'auto'").update();
        HTTP.fail.clear();
        HTTP.pages.put(API + "/api/releases/414",
                json.writeValueAsString(Map.of("id", 414, "body", FakeHttp.fixture("k3s-body.md"))));
    }

    String event(String tool, String key, String version, String url) {
        var m = new java.util.HashMap<String, Object>(Map.of("eventId", UUID.randomUUID().toString(),
                "occurredAt", "2026-12-01T03:00:05Z", "releaseId", 414, "tool", tool, "releaseKey", key,
                "title", key, "url", url, "publishedAt", "2026-11-20T18:00:00Z", "security", false,
                "source", "github"));
        m.put("version", version);
        return json.writeValueAsString(m);
    }

    void send(String payload) {
        lastId = redis.opsForStream().add(KEY, Map.of("payload", payload)).getValue();
    }

    static boolean gte(String a, String b) {
        String[] x = a.split("-"), y = b.split("-");
        int c = Long.compare(Long.parseLong(x[0]), Long.parseLong(y[0]));
        return c != 0 ? c > 0 : Long.parseLong(x[1]) >= Long.parseLong(y[1]);
    }

    boolean drained() {
        if (!Boolean.TRUE.equals(redis.hasKey(KEY))) {
            return true;
        }
        var g = redis.opsForStream().groups(KEY).stream()
                .filter(i -> i.groupName().equals(StoredConsumer.GROUP)).findFirst();
        var p = redis.opsForStream().pending(KEY, StoredConsumer.GROUP);
        return g.isPresent() && gte(g.get().lastDeliveredId(), lastId)
                && (p == null || p.getTotalPendingMessages() == 0);
    }

    long count(String where) {
        return jdbc.sql("SELECT count(*) FROM relation WHERE " + where).query(Long.class).single();
    }

    static void await(BooleanSupplier c) throws Exception {
        boolean ok = c.getAsBoolean();
        for (int i = 0; i < 200 && !ok; i++) {
            Thread.sleep(100);
            ok = c.getAsBoolean();
        }
        assertTrue(ok, "timeout");
    }

    HttpResponse<String> get(String path) throws Exception {
        return client.send(HttpRequest.newBuilder(URI.create("http://localhost:" + port + path)).build(),
                HttpResponse.BodyHandlers.ofString());
    }

    @Test
    void consumeIsIdempotentAndAcksPoison() throws Exception {
        String e = event("k3s", "v1.37.2+k3s1", "1.37.2+k3s1", K3S_URL);
        send(e);
        await(() -> count("tool = 'k3s' AND relation = 'embeds'") == 13);
        await(this::drained);
        Instant first = jdbc.sql("SELECT max(updated_at) FROM relation WHERE tool = 'k3s'").query(Instant.class).single();

        send(e); // 같은 (tool, releaseKey) 재전달
        send("{not json");
        send(json.writeValueAsString(Map.of("tool", "k3s")));
        send(event("nope", "x", "1", "https://example.com"));
        send(event("argocd", "stable", null, "https://example.com")); // version null → 관계 없음
        await(this::drained);
        assertEquals(13, count("tool = 'k3s' AND relation = 'embeds'"));
        assertEquals(first, jdbc.sql("SELECT max(updated_at) FROM relation WHERE tool = 'k3s'")
                .query(Instant.class).single()); // 내용이 같으면 갱신하지 않는다
        assertEquals(0, count("tool = 'argocd' AND method = 'auto'"));
    }

    @Test
    void transientFetchFailureRetriesThenRecordsUnknown() throws Exception {
        String url = Extractor.GH + "go-gitea/gitea/v1.0.0/go.mod";
        HTTP.fail.add(url);
        send(event("gitea", "v1.0.0", "1.0.0", "https://example.com"));
        Thread.sleep(1500);
        assertEquals(0, count("tool = 'gitea' AND method = 'auto'")); // 재시도 중엔 쓰지 않는다
        await(() -> count("tool = 'gitea' AND target_version IS NULL AND note LIKE '출처 조회 실패%'") == 1);
        await(this::drained);
    }

    @Test
    void apiMatchesContractShape() throws Exception {
        send(event("k3s", "v1.37.2+k3s1", "1.37.2+k3s1", K3S_URL));
        send(event("argocd", "v3.6.3", "3.6.3", "https://github.com/argoproj/argo-cd/releases/tag/v3.6.3"));
        await(() -> count("tool = 'argocd' AND relation = 'supports'") == 3 && count("tool = 'k3s' AND method = 'auto'") == 13);

        var res = get("/api/relations");
        assertEquals(200, res.statusCode());
        JsonNode body = json.readTree(res.body());
        Instant.parse(body.get("generatedAt").asString());
        List<String> required = List.of("tool", "version", "relation", "target", "targetVersion", "targetVersionRaw",
                "isFork", "purl", "strength", "condition", "mechanism", "blastRadius", "method", "note",
                "sourceUrls", "updatedAt");
        for (JsonNode item : body.get("items")) {
            for (String f : required) {
                assertTrue(item.has(f), f + " in " + item);
            }
            assertFalse(item.get("sourceUrls").isEmpty(), "sourceUrls " + item);
            assertTrue(item.get("isFork").isBoolean() && item.get("mechanism").isArray());
            Instant.parse(item.get("updatedAt").asString());
        }

        JsonNode etcd = find(json.readTree(get("/api/relations?tool=k3s&relation=embeds").body()), "etcd");
        assertEquals("1.37.2+k3s1", etcd.get("version").asString());
        assertEquals("3.7.1", etcd.get("targetVersion").asString());
        assertEquals("v3.7.1-k3s3", etcd.get("targetVersionRaw").asString());
        assertTrue(etcd.get("isFork").asBoolean());
        assertEquals("pkg:golang/go.etcd.io/etcd/server/v3@3.7.1", etcd.get("purl").asString());
        assertTrue(etcd.get("strength").isNull() && etcd.get("note").isNull());
        assertEquals("auto", etcd.get("method").asString());
        assertEquals(K3S_URL, etcd.get("sourceUrls").get(0).asString());

        JsonNode sup = json.readTree(get("/api/relations?tool=argocd&relation=supports").body()).get("items");
        assertEquals(3, sup.size());
        for (JsonNode s : sup) {
            if (s.get("version").asString().equals(">= 3.6.0, < 3.7.0")) {
                assertEquals(">= 1.34.0, < 1.38.0", s.get("targetVersion").asString());
                assertEquals("tested", s.get("strength").asString());
            }
        }

        JsonNode argoK8s = find(json.readTree(get("/api/relations?tool=argocd&relation=integrates").body()), "kubernetes");
        assertEquals("*", argoK8s.get("version").asString());
        assertEquals("manual", argoK8s.get("method").asString());
        assertEquals("cluster_credential", argoK8s.get("mechanism").get(0).asString());
        assertEquals("credential_share", argoK8s.get("blastRadius").get(0).asString());
        assertTrue(argoK8s.get("targetVersion").isNull());

        JsonNode two = json.readTree(get("/api/relations?tool=k3s&tool=argocd&relation=embeds").body()).get("items");
        assertEquals(16, two.size());

        for (String bad : new String[] {"tool=nope", "relation=direct"}) {
            var r = get("/api/relations?" + bad);
            assertEquals(400, r.statusCode(), bad);
            assertEquals("BAD_REQUEST", json.readTree(r.body()).get("code").asString());
        }
    }

    @Test
    void seedHasSourcesAndIsIdempotent() {
        long manual = count("method = 'manual'");
        assertTrue(manual >= 20);
        startup.seed();
        assertEquals(manual, count("method = 'manual'"));
        assertEquals(0, count("cardinality(source_urls) = 0"));
    }

    @Test
    void backfillReadsReleaseApi() throws Exception {
        HTTP.pages.put(API + "/api/releases?tool=argocd&size=20", json.writeValueAsString(Map.of("items", List.of(
                Map.of("id", 1, "tool", "argocd", "version", "3.6.3",
                        "url", "https://github.com/argoproj/argo-cd/releases/tag/v3.6.3")))));
        HTTP.pages.put(API + "/api/releases?tool=k3s&size=20", json.writeValueAsString(Map.of("items", List.of(
                Map.of("id", 415, "tool", "k3s", "version", "1.37.3+k3s1",
                        "url", "https://github.com/k3s-io/k3s/releases/tag/v1.37.3%2Bk3s1")))));
        HTTP.pages.put(API + "/api/releases/415", json.writeValueAsString(Map.of("id", 415, "body", "")));
        var startup20 = new Startup(new RelationStore(jdbc), new Extractor(HTTP, json, API), HTTP, json, API, 20);
        try {
            assertFalse(startup20.backfill()); // 다른 도구는 release-api 404 → 나중에 재시도
            assertEquals(3, count("tool = 'argocd' AND relation = 'embeds'"));
            assertEquals("1.37.3", jdbc.sql("SELECT target_version FROM relation WHERE tool = 'k3s' AND target = 'kubernetes'")
                    .query(String.class).single()); // URL의 %2B → 태그 v1.37.3+k3s1
            startup20.backfill(); // embeds가 있는 도구는 건너뛴다
            assertEquals(3, count("tool = 'argocd' AND relation = 'embeds'"));
        } finally {
            HTTP.pages.remove(API + "/api/releases?tool=argocd&size=20");
            HTTP.pages.remove(API + "/api/releases?tool=k3s&size=20");
        }
    }

    @Test
    void health() throws Exception {
        var r = get("/actuator/health");
        assertEquals(200, r.statusCode());
        assertEquals("UP", json.readTree(r.body()).get("status").asString());
    }

    static JsonNode find(JsonNode list, String target) {
        for (JsonNode i : list.get("items")) {
            if (i.get("target").asString().equals(target)) {
                return i;
            }
        }
        throw new AssertionError("no " + target);
    }
}
