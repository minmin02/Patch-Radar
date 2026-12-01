package io.patchradar.vuln;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import tools.jackson.databind.JsonNode;

/** contracts/openapi/vuln-api.yaml. 사용자 버전을 받는 파라미터는 없다(ADR-007). */
@RestController
public class VulnController {

    record AdvisoryList(String generatedAt, List<JsonNode> items) {}

    record Coverage(String subject, String status, List<String> sources, String lastSyncedAt) {}

    record Error(String code, String message) {}

    static class BadRequest extends RuntimeException {
        BadRequest(String message) {
            super(message);
        }
    }

    private final AdvisoryStore store;
    private final JdbcClient db;

    public VulnController(AdvisoryStore store, JdbcClient db) {
        this.store = store;
        this.db = db;
    }

    @GetMapping("/api/vulns")
    AdvisoryList list(@RequestParam(required = false) List<String> subject) {
        if (subject != null) {
            for (String s : subject) {
                if (!s.matches("^[a-z0-9][a-z0-9-]{0,63}$")) {
                    throw new BadRequest("invalid subject: " + s);
                }
            }
        }
        return new AdvisoryList(Instant.now().truncatedTo(ChronoUnit.SECONDS).toString(), store.list(subject));
    }

    @GetMapping("/api/vulns/coverage")
    List<Coverage> coverage() {
        Map<String, String> synced = db.sql("select subject, synced_at from subject_sync")
                .query((rs, i) -> Map.entry(rs.getString(1),
                        rs.getTimestamp(2).toInstant().truncatedTo(ChronoUnit.SECONDS).toString()))
                .list().stream().collect(Collectors.toMap(Map.Entry::getKey, Map.Entry::getValue));
        return Subjects.ALL.stream().map(s -> s.sources().isEmpty()
                ? new Coverage(s.id(), "NO_SOURCE", List.of(), null)
                : new Coverage(s.id(), "COVERED", s.sources(), synced.get(s.id()))).toList();
    }

    @ExceptionHandler(BadRequest.class)
    ResponseEntity<Error> badRequest(BadRequest e) {
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(new Error("BAD_REQUEST", e.getMessage()));
    }
}
