package io.patchradar.relation;

import java.time.Instant;
import java.util.List;

import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/** contracts/openapi/relation-api.yaml. 사용자 버전 파라미터는 없다(ADR-007). */
@RestController
public class RelationController {
    record RelationList(Instant generatedAt, List<Relation> items) {}

    record Error(String code, String message) {}

    static class BadRequest extends RuntimeException {
        BadRequest(String message) {
            super(message);
        }
    }

    private final RelationStore store;

    public RelationController(RelationStore store) {
        this.store = store;
    }

    @GetMapping("/api/relations")
    RelationList list(@RequestParam(required = false) List<String> tool,
                      @RequestParam(required = false) List<String> relation) {
        tool = tool == null ? List.of() : tool;
        relation = relation == null ? List.of() : relation;
        for (String t : tool) {
            if (!Relation.TOOLS.contains(t)) {
                throw new BadRequest("unknown tool: " + t);
            }
        }
        for (String r : relation) {
            if (!Relation.TYPES.contains(r)) {
                throw new BadRequest("unknown relation: " + r);
            }
        }
        return new RelationList(Instant.now(), store.list(tool, relation));
    }

    @ExceptionHandler(BadRequest.class)
    ResponseEntity<Error> badRequest(BadRequest e) {
        return ResponseEntity.badRequest().body(new Error("BAD_REQUEST", e.getMessage()));
    }
}
