package io.patchradar.vuln;

import java.io.ByteArrayInputStream;
import java.net.URI;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Year;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.zip.ZipInputStream;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.RestClient;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.node.ArrayNode;

/**
 * 대상별 수집. 한 소스가 실패해도 다른 소스·대상은 계속하고, 실패한 소스는 직전 성공 응답(fetch_state.body)으로 병합한다
 * (병합 결과가 소스 실패 때마다 바뀌지 않게). 사용자 버전을 넣는 호출(OSV querybatch 등)은 하지 않는다(ADR-007).
 */
@Component
public class Syncer {

    private static final Logger log = LoggerFactory.getLogger(Syncer.class);
    static final String K8S_FEED = "https://kubernetes.io/docs/reference/issues-security/official-cve-feed/index.json";

    private final JdbcClient db;
    private final AdvisoryStore store;
    private final String githubToken;
    private final RestClient http = httpClient();

    public Syncer(JdbcClient db, AdvisoryStore store, @Value("${patchradar.github.token:}") String githubToken) {
        this.db = db;
        this.store = store;
        this.githubToken = githubToken.strip();
    }

    private static RestClient httpClient() {
        var factory = new JdkClientHttpRequestFactory(HttpClient.newBuilder()
                .followRedirects(HttpClient.Redirect.NORMAL).connectTimeout(Duration.ofSeconds(10)).build());
        factory.setReadTimeout(Duration.ofSeconds(30));
        return RestClient.builder().requestFactory(factory)
                .defaultHeader(HttpHeaders.USER_AGENT, "patch-radar-vuln").build();
    }

    // 저장소 공지는 GitHub 무인증 한도(60회/시간, collector와 공유)를 고려해 긴 주기로 부른다
    @Scheduled(fixedDelayString = "${patchradar.poll.interval:PT3H}",
            initialDelayString = "${patchradar.poll.initial-delay:PT10S}")
    public void syncAll() {
        for (Subjects s : Subjects.ALL) {
            try {
                boolean ok = switch (s.kind()) {
                    case "osv" -> syncOsv(s);
                    case "gitlab" -> syncGitlab();
                    case "kubernetes" -> syncKubernetes();
                    default -> false;
                };
                if (ok) {
                    db.sql("""
                            insert into subject_sync (subject, synced_at) values (?, now())
                            on conflict (subject) do update set synced_at = excluded.synced_at""")
                            .param(s.id()).update();
                }
            } catch (Exception e) {
                log.warn("sync failed: {}", s.id(), e);
            }
        }
    }

    /** OSV(패키지 단위) + 저장소 공지를 병합. 모든 소스가 새로 성공하면 true. */
    boolean syncOsv(Subjects s) {
        boolean fresh = true;
        List<Parsers.Rec> recs = new ArrayList<>();
        for (String pkg : new TreeSet<>(s.packages().keySet())) {
            String key = "osv:" + s.ecosystem() + ":" + pkg;
            String body;
            try {
                body = osvQuery(s.ecosystem(), pkg);
                saveState(key, null, body);
            } catch (Exception e) {
                log.warn("osv failed {} {}: {}", s.id(), pkg, e.toString());
                fresh = false;
                body = cached(key);
            }
            if (body != null) {
                recs.addAll(Parsers.osv(s, body));
            }
        }
        if (s.repo() != null) {
            String key = "repo:" + s.repo();
            String body;
            try {
                // ponytail: 첫 페이지(최신 100건)만. 오래된 공지는 OSV가 덮는다. 필요하면 Link 헤더로 다음 페이지
                body = get(key, "https://api.github.com/repos/" + s.repo()
                        + "/security-advisories?per_page=100&sort=published&direction=desc", true);
            } catch (Exception e) {
                log.warn("repo advisories failed {}: {}", s.repo(), e.toString());
                fresh = false;
                body = cached(key);
            }
            if (body != null) {
                recs.addAll(Parsers.repo(s, body));
            }
        }
        int changed = saveAll(Parsers.merge(recs));
        log.info("synced {}: {} records, {} events", s.id(), recs.size(), changed);
        return fresh;
    }

    /** gitlab-org/cves 올해·작년 디렉터리 zip(ETag). ponytail: 2년치만. 더 오래된 공지가 필요하면 연도 범위를 넓힌다 */
    boolean syncGitlab() throws Exception {
        int year = Year.now(ZoneOffset.UTC).getValue();
        boolean fresh = true;
        for (int y = year - 1; y <= year; y++) {
            String key = "gitlab:" + y;
            try {
                String etag = db.sql("select etag from fetch_state where key = ?").param(key)
                        .query(String.class).optional().orElse(null);
                ResponseEntity<byte[]> res = http.get()
                        // String uri는 %2F를 다시 인코딩하므로 URI로 넘긴다
                        .uri(URI.create("https://gitlab.com/api/v4/projects/gitlab-org%2Fcves/repository/archive.zip?path=" + y))
                        .headers(h -> {
                            if (etag != null) {
                                h.setIfNoneMatch(etag);
                            }
                        }).retrieve().toEntity(byte[].class);
                if (res.getStatusCode().isSameCodeAs(HttpStatus.NOT_MODIFIED)) {
                    continue;
                }
                int n = 0;
                for (String json : unzipJson(res.getBody())) {
                    try {
                        Advisory a = Parsers.cve5("gitlab", json, Parsers::gitlabProduct, "gitlab-cna", null, "");
                        if (a != null && store.save(a) != null) {
                            n++;
                        }
                    } catch (RuntimeException e) {
                        log.warn("skip gitlab cve: {}", e.toString());
                    }
                }
                saveState(key, res.getHeaders().getETag(), null);
                log.info("synced gitlab {}: {} events", y, n);
            } catch (Exception e) {
                log.warn("gitlab {} failed: {}", y, e.toString());
                fresh = false;
            }
        }
        return fresh;
    }

    /** 공식 CVE 피드(목록) → CVE.org(범위). core 제품 항목이 없는 CVE는 건너뛴다. */
    boolean syncKubernetes() throws Exception {
        boolean fresh = true;
        int n = 0;
        for (String[] item : Parsers.kubernetesFeed(get("k8s:feed", K8S_FEED, false))) {
            try {
                String body = get("cve:" + item[0], "https://cveawg.mitre.org/api/cve/" + item[0], false);
                Advisory a = Parsers.cve5("kubernetes", body, Parsers::kubernetesCore, "cve-org", item[1], item[2]);
                if (a != null && store.save(a) != null) {
                    n++;
                }
            } catch (HttpClientErrorException.NotFound e) {
                log.info("kubernetes {}: CVE.org record not published yet", item[0]); // 다음 주기에 다시 확인
            } catch (Exception e) {
                log.warn("kubernetes {} failed: {}", item[0], e.toString());
                fresh = false;
            }
        }
        log.info("synced kubernetes: {} events", n);
        return fresh;
    }

    private int saveAll(List<Advisory> list) {
        int n = 0;
        for (Advisory a : list) {
            try {
                if (store.save(a) != null) {
                    n++;
                }
            } catch (RuntimeException e) {
                log.warn("save failed {} {}: {}", a.subject(), a.advisoryId(), e.toString());
            }
        }
        return n;
    }

    /** POST /v1/query 패키지 단위(버전 없음). next_page_token을 따라 vulns를 모은다. */
    private String osvQuery(String ecosystem, String pkg) {
        ArrayNode all = AdvisoryStore.JSON.createArrayNode();
        String token = null;
        do {
            Map<String, Object> req = new LinkedHashMap<>();
            req.put("package", Map.of("name", pkg, "ecosystem", ecosystem));
            if (token != null) {
                req.put("page_token", token);
            }
            JsonNode res = AdvisoryStore.JSON.readTree(http.post().uri("https://api.osv.dev/v1/query")
                    .contentType(MediaType.APPLICATION_JSON).body(AdvisoryStore.JSON.writeValueAsString(req))
                    .retrieve().body(String.class));
            res.path("vulns").forEach(all::add);
            token = res.path("next_page_token").asString("");
        } while (!token.isEmpty());
        return AdvisoryStore.JSON.writeValueAsString(Map.of("vulns", all));
    }

    /** GET + ETag. 304면 저장된 본문. */
    private String get(String key, String url, boolean github) {
        String[] state = db.sql("select etag, body from fetch_state where key = ?").param(key)
                .query((rs, i) -> new String[] {rs.getString(1), rs.getString(2)}).optional().orElse(new String[2]);
        ResponseEntity<String> res = http.get().uri(url).headers(h -> {
            if (github) {
                h.set(HttpHeaders.ACCEPT, "application/vnd.github+json");
                if (!githubToken.isEmpty()) {
                    h.setBearerAuth(githubToken);
                }
            }
            if (state[0] != null && state[1] != null) {
                h.setIfNoneMatch(state[0]);
            }
        }).retrieve().toEntity(String.class);
        if (res.getStatusCode().isSameCodeAs(HttpStatus.NOT_MODIFIED)) {
            return state[1];
        }
        saveState(key, res.getHeaders().getETag(), res.getBody());
        return res.getBody();
    }

    private String cached(String key) {
        return db.sql("select body from fetch_state where key = ?").param(key).query(String.class).optional()
                .orElse(null);
    }

    private void saveState(String key, String etag, String body) {
        db.sql("""
                insert into fetch_state (key, etag, body, checked_at) values (?, ?, ?, now())
                on conflict (key) do update set etag = excluded.etag, body = excluded.body,
                  checked_at = excluded.checked_at""").params(key, etag, body).update();
    }

    static List<String> unzipJson(byte[] zip) throws Exception {
        List<String> out = new ArrayList<>();
        try (var in = new ZipInputStream(new ByteArrayInputStream(zip))) {
            for (var e = in.getNextEntry(); e != null; e = in.getNextEntry()) {
                if (!e.isDirectory() && e.getName().endsWith(".json")) {
                    out.add(new String(in.readAllBytes(), StandardCharsets.UTF_8));
                }
            }
        }
        return out;
    }
}
