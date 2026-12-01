package io.patchradar.vuln;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import io.patchradar.vuln.Advisory.Cond;
import io.patchradar.vuln.Advisory.Interval;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.json.JsonMapper;

/** 소스 원문 → Advisory. 규칙은 contracts/domain.md "범위 모델"·"취약점 수집". */
public final class Parsers {

    /** 병합 전 레코드. rank가 작을수록 범위를 우선한다. */
    public record Rec(int rank, List<String> ids, Advisory adv) {
    }

    private static final Logger log = LoggerFactory.getLogger(Parsers.class);
    private static final JsonMapper JSON = JsonMapper.builder().build();
    private static final Pattern COND = Pattern.compile("^(>=|<=|>|<|=)\\s*(\\S+)$");
    private static final Set<String> K8S_CORE = Set.of("kubernetes", "kubelet", "kubectl", "kube-apiserver",
            "kube-controller-manager", "kube-scheduler", "kube-proxy");
    private static final int MAX_SUMMARY = 1000;

    private Parsers() {
    }

    // ---- OSV /v1/query ----

    public static List<Rec> osv(Subjects s, String json) {
        List<Rec> out = new ArrayList<>();
        for (JsonNode v : JSON.readTree(json).path("vulns")) {
            String id = v.path("id").asString("");
            try {
                if (!v.path("withdrawn").isMissingNode()) {
                    continue;
                }
                boolean ghsa = id.startsWith("GHSA-");
                List<Interval> ivs = osvIntervals(s, v);
                boolean noRange = ivs == null || ivs.isEmpty()
                        // GO 레코드의 introduced: 0만 있는 구간은 범위 정보가 아니다(R1 3절)
                        || (!ghsa && ivs.stream().allMatch(i -> i.conds().isEmpty() && i.patched() == null));
                List<String> ids = new ArrayList<>(List.of(id));
                v.path("aliases").forEach(a -> ids.add(a.asString()));
                String sev = severity(v.path("database_specific").path("severity").asString(""));
                String summary = v.path("summary").asString("");
                if (summary.isBlank()) {
                    summary = v.path("details").asString("").lines().findFirst().orElse("");
                }
                String url = ghsa ? "https://github.com/advisories/" + id : "https://osv.dev/vulnerability/" + id;
                String published = v.path("published").asString(v.path("modified").asString());
                Advisory a = advisory(s.id(), id, summary, cwes(v.path("database_specific").path("cwe_ids")), sev, url,
                        published, v.path("modified").asString(published), noRange ? null : ivs);
                out.add(new Rec((ghsa ? 0 : 1) + (noRange ? 10 : 0), ids, a));
            } catch (RuntimeException e) {
                log.warn("skip osv {} {}: {}", s.id(), id, e.toString());
            }
        }
        return out;
    }

    /** 범위 파싱 실패면 null. 같은 goModuleMajor 안에서 모듈 경로별 범위가 다르면 fixed가 있는 경로만 쓴다. */
    private static List<Interval> osvIntervals(Subjects s, JsonNode v) {
        Map<Integer, List<JsonNode>> byMajor = new LinkedHashMap<>();
        for (JsonNode a : v.path("affected")) {
            Integer major = s.packages().get(a.path("package").path("name").asString(""));
            if (major != null) {
                byMajor.computeIfAbsent(major, k -> new ArrayList<>()).add(a);
            }
        }
        Set<Interval> out = new LinkedHashSet<>();
        for (var e : byMajor.entrySet()) {
            boolean anyFixed = e.getValue().stream().anyMatch(Parsers::hasFixed);
            Map<String, Object> q = e.getKey() > 0 ? Map.of("goModuleMajor", e.getKey()) : Map.of();
            for (JsonNode a : e.getValue()) {
                if (anyFixed && !hasFixed(a)) {
                    continue;
                }
                for (JsonNode r : a.path("ranges")) {
                    String type = r.path("type").asString("");
                    if (!type.equals("SEMVER") && !type.equals("ECOSYSTEM")) {
                        continue; // GIT(커밋)은 버전 범위가 아니다
                    }
                    List<Interval> ivs = osvEvents(s.id(), r.path("events"), q);
                    if (ivs == null) {
                        return null;
                    }
                    out.addAll(ivs);
                }
            }
        }
        return new ArrayList<>(out);
    }

    private static boolean hasFixed(JsonNode affected) {
        for (JsonNode r : affected.path("ranges")) {
            for (JsonNode ev : r.path("events")) {
                if (ev.has("fixed")) {
                    return true;
                }
            }
        }
        return false;
    }

    /** introduced x → >= x(0이면 하한 없음), fixed y → < y(patched y), last_affected z → <= z, limit l → < l. */
    private static List<Interval> osvEvents(String subject, JsonNode events, Map<String, Object> q) {
        List<Interval> out = new ArrayList<>();
        Cond lower = null;
        boolean open = false;
        for (JsonNode ev : events) {
            String op;
            String ver;
            if (ev.has("introduced")) {
                if (open) {
                    out.add(interval(lower, null, null, q, "osv"));
                }
                String x = ev.get("introduced").asString();
                lower = x.equals("0") ? null : cond(subject, ">=", x);
                if (!x.equals("0") && lower == null) {
                    return null;
                }
                open = true;
                continue;
            } else if (ev.has("fixed")) {
                op = "<";
                ver = ev.get("fixed").asString();
            } else if (ev.has("last_affected")) {
                op = "<=";
                ver = ev.get("last_affected").asString();
            } else if (ev.has("limit")) {
                op = "<";
                ver = ev.get("limit").asString();
            } else {
                continue;
            }
            Cond upper = cond(subject, op, ver);
            if (upper == null) {
                return null;
            }
            out.add(interval(lower, upper, ev.has("fixed") ? upper.version() : null, q, "osv"));
            lower = null;
            open = false;
        }
        if (open) {
            out.add(interval(lower, null, null, q, "osv"));
        }
        return out;
    }

    // ---- GitHub 저장소 보안공지 /repos/{o}/{r}/security-advisories ----

    public static List<Rec> repo(Subjects s, String json) {
        List<Rec> out = new ArrayList<>();
        for (JsonNode a : JSON.readTree(json)) {
            String ghsa = a.path("ghsa_id").asString("");
            try {
                if (ghsa.isEmpty() || str(a.path("withdrawn_at")) != null) {
                    continue;
                }
                List<Interval> ivs = new ArrayList<>();
                for (JsonNode v : a.path("vulnerabilities")) {
                    int major = s.packages().getOrDefault(v.path("package").path("name").asString(""), 0);
                    List<Interval> part = rangeString(s.id(), v.path("vulnerable_version_range").asString(""),
                            v.path("patched_versions").asString(""),
                            major > 0 ? Map.of("goModuleMajor", major) : Map.of(), "ghsa-repo");
                    if (part == null) {
                        ivs = null;
                        break;
                    }
                    ivs.addAll(part);
                }
                boolean noRange = ivs == null || ivs.isEmpty() || contradictory(s.id(), ivs);
                List<String> ids = new ArrayList<>(List.of(ghsa));
                if (!a.path("cve_id").asString("").isEmpty()) {
                    ids.add(a.path("cve_id").asString());
                }
                Advisory adv = advisory(s.id(), ghsa, a.path("summary").asString(""),
                        cwes(a.path("cwes").findValues("cwe_id")), severity(a.path("severity").asString("")),
                        a.path("html_url").asString(""),
                        a.path("published_at").asString(), a.path("updated_at").asString(a.path("published_at").asString()),
                        noRange ? null : ivs);
                out.add(new Rec(2 + (noRange ? 10 : 0), ids, adv));
            } catch (RuntimeException e) {
                log.warn("skip repo {} {}: {}", s.id(), ghsa, e.toString());
            }
        }
        return out;
    }

    /**
     * 엄격 파서: `op version`을 `,`로 AND, `||`로 OR. 문법에 안 맞거나 의미가 모호하면(한 구간에 하한·상한이 둘 이상,
     * `=`와 다른 조건 혼합, 하한 > 상한) null. patched는 쉼표 목록 중 구간 상한 이상인 가장 작은 버전.
     */
    static List<Interval> rangeString(String subject, String range, String patched, Map<String, Object> q,
                                      String source) {
        if (range.isBlank()) {
            return null;
        }
        List<String> patchedList = new ArrayList<>();
        for (String p : patched.split(",")) {
            if (!p.isBlank()) {
                if (Version.parse(subject, p) == null) {
                    patchedList = List.of(); // 수정 버전 문자열이 깨졌으면 patched만 비운다
                    break;
                }
                patchedList.add(Version.canonical(p));
            }
        }
        List<Interval> out = new ArrayList<>();
        for (String part : range.split("\\|\\|")) {
            List<Cond> conds = new ArrayList<>();
            Cond lower = null;
            Cond upper = null;
            for (String c : part.split(",", -1)) {
                Matcher m = COND.matcher(c.strip());
                if (!m.matches()) {
                    return null;
                }
                Cond cond = cond(subject, m.group(1), m.group(2));
                if (cond == null) {
                    return null;
                }
                if (cond.op().startsWith(">")) {
                    if (lower != null) {
                        return null;
                    }
                    lower = cond;
                } else {
                    if (upper != null) {
                        return null;
                    }
                    upper = cond;
                }
                conds.add(cond);
            }
            if (upper != null && upper.op().equals("=") && lower != null) {
                return null;
            }
            if (lower != null && upper != null && v(subject, lower).compareTo(v(subject, upper)) > 0) {
                return null;
            }
            String p = null;
            if (upper != null) {
                Version ub = v(subject, upper);
                boolean exclusive = upper.op().equals("<");
                p = patchedList.stream().filter(x -> {
                    int c = Version.parse(subject, x).compareTo(ub);
                    return exclusive ? c >= 0 : c > 0;
                }).min(Comparator.comparing(x -> Version.parse(subject, x))).orElse(null);
            }
            out.add(new Interval(conds, q, p, source));
        }
        return out;
    }

    /** 어떤 구간의 patched가 같은 한정자의 다른(또는 같은) 구간 안에 들면 모순(예: etcd `<=3.7.0`과 patched 3.6.14). */
    static boolean contradictory(String subject, List<Interval> ivs) {
        for (Interval i : ivs) {
            if (i.patched() == null) {
                continue;
            }
            Version p = Version.parse(subject, i.patched());
            for (Interval j : ivs) {
                if (j.qualifier().equals(i.qualifier()) && contains(subject, j, p)) {
                    return true;
                }
            }
        }
        return false;
    }

    private static boolean contains(String subject, Interval iv, Version x) {
        for (Cond c : iv.conds()) {
            int cmp = x.compareTo(v(subject, c));
            boolean ok = switch (c.op()) {
                case ">=" -> cmp >= 0;
                case ">" -> cmp > 0;
                case "<=" -> cmp <= 0;
                case "<" -> cmp < 0;
                default -> cmp == 0;
            };
            if (!ok) {
                return false;
            }
        }
        return true;
    }

    // ---- CVE JSON 5 (gitlab-org/cves, CVE.org) ----

    public static boolean gitlabProduct(JsonNode affected) {
        return affected.path("product").asString("").equals("GitLab");
    }

    /** Kubernetes core만(ingress-nginx, CSI 드라이버, Image Builder 등 제외). */
    public static boolean kubernetesCore(JsonNode affected) {
        return affected.path("vendor").asString("").equalsIgnoreCase("kubernetes")
                && K8S_CORE.contains(affected.path("product").asString("").toLowerCase());
    }

    /** 대상 제품 항목이 없거나 PUBLISHED가 아니면 null. {version, lessThan|lessThanOrEqual} → >= version, < / <=. */
    public static Advisory cve5(String subject, String json, Predicate<JsonNode> product, String source, String url,
                                String fallbackSummary) {
        JsonNode root = JSON.readTree(json);
        JsonNode meta = root.path("cveMetadata");
        JsonNode cna = root.path("containers").path("cna");
        String id = meta.path("cveId").asString("");
        if (!meta.path("state").asString("").equals("PUBLISHED") || id.isEmpty()) {
            return null;
        }
        List<JsonNode> matched = new ArrayList<>();
        cna.path("affected").forEach(a -> {
            if (product.test(a)) {
                matched.add(a);
            }
        });
        if (matched.isEmpty()) {
            return null;
        }
        List<Interval> ivs = new ArrayList<>();
        for (JsonNode a : matched) {
            for (JsonNode ver : a.path("versions")) {
                if (!ver.path("status").asString("").equals("affected")) {
                    continue;
                }
                String from = ver.path("version").asString("");
                String lt = str(ver.path("lessThan"));
                String lte = str(ver.path("lessThanOrEqual"));
                List<Cond> conds = new ArrayList<>();
                if (lt == null && lte == null) {
                    conds.add(cond(subject, "=", from));
                } else {
                    if (!from.equals("0")) {
                        conds.add(cond(subject, ">=", from));
                    }
                    conds.add(lt != null ? cond(subject, "<", lt) : cond(subject, "<=", lte));
                }
                if (conds.contains(null)) {
                    ivs = null; // "unspecified", "*", "prior to 1.16" 등은 추측하지 않는다
                    break;
                }
                ivs.add(new Interval(conds, Map.of(), null, source));
            }
            if (ivs == null) {
                break;
            }
        }
        String summary = cna.path("title").asString("");
        if (summary.isBlank()) {
            summary = cna.path("descriptions").path(0).path("value").asString(fallbackSummary);
        }
        String sev = null;
        for (JsonNode m : cna.path("metrics")) {
            for (String k : List.of("cvssV4_0", "cvssV3_1", "cvssV3_0")) {
                if (sev == null && m.has(k)) {
                    sev = severity(m.get(k).path("baseSeverity").asString(""));
                }
            }
        }
        String published = meta.path("datePublished").asString();
        if (url == null || url.isBlank()) {
            url = "https://www.cve.org/CVERecord?id=" + id;
        }
        return advisory(subject, id, summary, cwes(cna.path("problemTypes").findValues("cweId")), sev, url, published,
                meta.path("dateUpdated").asString(published), ivs == null || ivs.isEmpty() ? null : ivs);
    }

    /** 공식 CVE 피드 항목: [id, url, summary]. */
    public static List<String[]> kubernetesFeed(String json) {
        List<String[]> out = new ArrayList<>();
        for (JsonNode i : JSON.readTree(json).path("items")) {
            String id = i.path("id").asString("");
            if (id.matches("CVE-\\d{4}-\\d{4,}")) {
                out.add(new String[] {id, i.path("url").asString(""), i.path("summary").asString("")});
            }
        }
        return out;
    }

    // ---- 병합 ----

    /**
     * id·alias가 겹치는 레코드를 하나로 합친다. 범위·심각도·요약·url·날짜는 rank가 가장 작은 레코드에서,
     * aliases는 합집합. advisoryId는 GHSA ID가 있으면 그것, 없으면 CVE ID.
     */
    public static List<Advisory> merge(List<Rec> recs) {
        List<Rec> sorted = recs.stream().sorted(Comparator.comparingInt(Rec::rank)).toList();
        Map<String, List<Rec>> byId = new HashMap<>();
        List<List<Rec>> groups = new ArrayList<>();
        for (Rec r : sorted) {
            List<Rec> g = r.ids().stream().map(byId::get).filter(x -> x != null).findFirst().orElse(null);
            if (g == null) {
                g = new ArrayList<>();
                groups.add(g);
            }
            g.add(r);
            for (String id : r.ids()) {
                byId.putIfAbsent(id, g);
            }
        }
        List<Advisory> out = new ArrayList<>();
        for (List<Rec> g : groups) {
            Rec p = g.get(0);
            Set<String> ids = new TreeSet<>();
            g.forEach(r -> ids.addAll(r.ids()));
            String pid = p.adv().advisoryId();
            String id = pid.startsWith("GHSA-") ? pid
                    : ids.stream().filter(x -> x.startsWith("GHSA-")).findFirst()
                            .orElse(ids.stream().filter(x -> x.startsWith("CVE-")).findFirst().orElse(pid));
            ids.remove(id);
            ids.removeIf(x -> !x.matches("^(GHSA|CVE|GO)-.+")); // BIT-* 등 재배포처 id는 뺀다
            String severity = g.stream().map(r -> r.adv().severity()).filter(x -> x != null).findFirst().orElse(null);
            String summary = g.stream().map(r -> r.adv().summary()).filter(x -> !x.isBlank()).findFirst().orElse("");
            Advisory a = p.adv();
            List<String> cwes = cwes(g.stream().flatMap(r -> r.adv().cwes().stream()).toList());
            out.add(new Advisory(a.subject(), id, List.copyOf(ids), summary, cwes, severity, a.url(), a.publishedAt(),
                    a.modifiedAt(), a.rangeStatus(), a.intervals()));
        }
        return out;
    }

    // ---- 공통 ----

    /** `^CWE-\\d{1,5}$`에 맞는 값만, 중복 제거·번호 오름차순. */
    static List<String> cwes(Iterable<?> values) {
        Set<String> out = new TreeSet<>(Comparator.comparingInt((String c) -> Integer.parseInt(c.substring(4))));
        for (Object v : values) {
            String c = v instanceof JsonNode n ? n.asString("") : String.valueOf(v);
            if (c.matches("^CWE-\\d{1,5}$")) {
                out.add(c);
            }
        }
        return List.copyOf(out);
    }

    private static Advisory advisory(String subject, String id, String summary, List<String> cwes, String severity,
                                     String url, String published, String modified, List<Interval> ivs) {
        if (!url.startsWith("https://") && !url.startsWith("http://")) {
            throw new IllegalArgumentException("invalid url " + url);
        }
        summary = summary.replace("\u0000", "").strip();
        if (summary.length() > MAX_SUMMARY) {
            summary = summary.substring(0, MAX_SUMMARY);
        }
        return new Advisory(subject, id, List.of(), summary, cwes, severity, url, ts(published), ts(modified),
                ivs == null ? "NO_RANGE" : "OK", ivs == null ? List.of() : ivs);
    }

    private static Interval interval(Cond lower, Cond upper, String patched, Map<String, Object> q, String source) {
        List<Cond> conds = new ArrayList<>();
        if (lower != null) {
            conds.add(lower);
        }
        if (upper != null) {
            conds.add(upper);
        }
        return new Interval(conds, q, patched, source);
    }

    /** 경계가 정규화되지 않으면 null. */
    private static Cond cond(String subject, String op, String version) {
        if (version == null || version.isBlank() || Version.parse(subject, version) == null) {
            return null;
        }
        String c = Version.canonical(version);
        return c.length() > 64 ? null : new Cond(op, c);
    }

    private static Version v(String subject, Cond c) {
        return Version.parse(subject, c.version());
    }

    private static String str(JsonNode n) {
        return n.isNull() || n.isMissingNode() ? null : n.asString();
    }

    private static String severity(String s) {
        return switch (s.toLowerCase()) {
            case "critical" -> "critical";
            case "high" -> "high";
            case "moderate", "medium" -> "medium";
            case "low" -> "low";
            default -> null;
        };
    }

    /** ISO-8601 → 초 단위 UTC. 오프셋이 없으면(CVE JSON 5 일부) UTC로 본다. */
    static String ts(String s) {
        Instant t;
        try {
            t = Instant.parse(s);
        } catch (RuntimeException e) {
            t = LocalDateTime.parse(s).toInstant(ZoneOffset.UTC);
        }
        return t.truncatedTo(ChronoUnit.SECONDS).toString();
    }
}
