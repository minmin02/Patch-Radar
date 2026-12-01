package io.patchradar.relation;

import java.net.URI;
import java.util.ArrayList;
import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.core.io.ClassPathResource;
import org.springframework.stereotype.Component;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/**
 * 기동 시 1) 수동 시드(supports·integrates) 반영 2) 기존 릴리스 백필.
 * 백필: embeds가 없는 도구만 release-api 공개 HTTP로 최근 N개를 읽어 release.stored와 같은 처리를 한다.
 * release-svc가 잠들어 있거나 실패해도 기동은 막지 않고 백그라운드에서 재시도한다(health는 UP).
 */
@Component
public class Startup {
    private static final Logger log = LoggerFactory.getLogger(Startup.class);
    /** rss 소스 도구. releaseKey가 항목 link다(contracts/domain.md "릴리스"). */
    private static final List<String> RSS_TOOLS = List.of("gitlab", "jenkins");
    private static final long RETRY_MS = 10 * 60 * 1000;

    private final RelationStore store;
    private final Extractor extractor;
    private final Http http;
    private final JsonMapper json;
    private final String releaseApi;
    private final int limit;

    public Startup(RelationStore store, Extractor extractor, Http http, JsonMapper json,
                   @Value("${patchradar.release-api.url}") String releaseApi,
                   @Value("${patchradar.backfill.limit}") int limit) {
        this.store = store;
        this.extractor = extractor;
        this.http = http;
        this.json = json;
        this.releaseApi = releaseApi.replaceAll("/+$", "");
        this.limit = Math.min(limit, 100); // release-api size 최대 100
    }

    @EventListener(ApplicationReadyEvent.class)
    void onReady() {
        seed();
        if (limit <= 0) {
            return;
        }
        Thread t = new Thread(() -> {
            while (!backfill()) {
                try {
                    Thread.sleep(RETRY_MS);
                } catch (InterruptedException e) {
                    return;
                }
            }
        }, "backfill");
        t.setDaemon(true);
        t.start();
    }

    /** src/main/resources/seed/relations.json (method = manual). */
    public void seed() {
        try (var in = new ClassPathResource("seed/relations.json").getInputStream()) {
            // 시드는 isFork를 생략한다(false)
            List<Relation> rows = json.rebuild().disable(DeserializationFeature.FAIL_ON_NULL_FOR_PRIMITIVES).build()
                    .readValue(in, new TypeReference<List<Relation>>() {});
            for (Relation r : rows) {
                if (r.sourceUrls() == null || r.sourceUrls().isEmpty()) {
                    throw new IllegalStateException("seed without sourceUrls: " + r.tool() + " " + r.target());
                }
                store.upsert(new Relation(r.tool(), r.version(), r.relation(), r.target(), r.targetVersion(),
                        r.targetVersionRaw(), r.isFork(), r.purl(), r.strength(), r.condition(), r.mechanism(),
                        r.blastRadius(), "manual", r.note(), r.sourceUrls(), null));
            }
        } catch (java.io.IOException e) {
            throw new IllegalStateException(e);
        }
    }

    /** 모든 도구를 시도했으면 true. release-api 조회가 하나라도 실패하면 false(나중에 다시). */
    public boolean backfill() {
        boolean ok = true;
        for (String tool : Relation.TOOLS) {
            if (store.hasEmbeds(tool)) {
                continue;
            }
            try {
                String res = http.get(releaseApi + "/api/releases?tool=" + tool + "&size=" + limit);
                if (res == null) {
                    throw new Http.FetchException("release-api 404");
                }
                int n = 0;
                for (Extractor.Release r : releases(tool, json.readTree(res).get("items"))) {
                    var result = extractor.extract(r);
                    if (result.transientFailure()) { // ponytail: 쓰지 않고 다음 주기에 다시. 같은 도구의 다른 릴리스가 저장되면 이 릴리스는 재시도되지 않는다
                        ok = false;
                        continue;
                    }
                    result.rows().forEach(store::upsert);
                    n++;
                }
                log.info("backfilled {} {} releases", n, tool);
            } catch (RuntimeException e) {
                log.warn("backfill {} failed, will retry: {}", tool, e.toString());
                ok = false;
            }
        }
        return ok;
    }

    private static List<Extractor.Release> releases(String tool, JsonNode items) {
        List<Extractor.Release> out = new ArrayList<>();
        for (JsonNode i : items == null ? List.<JsonNode>of() : items.values()) {
            String url = i.get("url").asString();
            JsonNode v = i.get("version");
            // github 소스의 releaseKey는 tag_name = 릴리스 URL 마지막 경로(.../releases/tag/v1.37.2%2Bk3s1)
            String key = RSS_TOOLS.contains(tool) ? url
                    : URI.create(url).getPath().replaceFirst("^.*/releases/tag/", "");
            out.add(new Extractor.Release(tool, key, v == null || v.isNull() ? null : v.asString(),
                    i.get("id").asLong(), url));
        }
        return out;
    }
}
