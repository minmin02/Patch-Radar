package io.patchradar.relation;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import tools.jackson.databind.json.JsonMapper;

/**
 * 릴리스 하나에서 embeds(와 ArgoCD supports)를 뽑는다. 출처는 docs/research/R2 1절의 태그 고정 파일.
 * 추출 실패는 행을 버리지 않고 targetVersion = null + note로 남긴다(contracts/domain.md "관계").
 */
@Component
public class Extractor {
    public record Release(String tool, String releaseKey, String version, long releaseId, String url) {}

    /** transientFailure: 네트워크·5xx 같은 일시 오류가 있었다(재시도 대상). */
    public record Result(List<Relation> rows, boolean transientFailure) {}

    record Norm(String version, boolean fork) {}

    static final String GH = "https://raw.githubusercontent.com/";
    static final String OMNIBUS = "https://gitlab.com/gitlab-org/omnibus-gitlab/-/raw/";

    /** vuln-svc가 OSV Go로 수집하는 구성요소의 Go 모듈(contracts/domain.md "대상"). */
    private static final Map<String, String> GO_MODULES = Map.of(
            "etcd", "go.etcd.io/etcd/server/v3",
            "containerd", "github.com/containerd/containerd",
            "runc", "github.com/opencontainers/runc",
            "helm", "helm.sh/helm",
            "coredns", "github.com/coredns/coredns",
            "traefik", "github.com/traefik/traefik",
            "flannel", "github.com/flannel-io/flannel");

    private final Http http;
    private final JsonMapper json;
    private final String releaseApi;

    public Extractor(Http http, JsonMapper json, @Value("${patchradar.release-api.url}") String releaseApi) {
        this.http = http;
        this.json = json;
        this.releaseApi = releaseApi.replaceAll("/+$", "");
    }

    public Result extract(Release r) {
        if (r.version() == null) {
            return new Result(List.of(), false); // 릴리스 version이 null이면 embeds를 만들지 않는다
        }
        Ctx c = new Ctx(r);
        switch (r.tool()) {
            case "k3s" -> k3s(c);
            case "argocd" -> argocd(c);
            case "harbor" -> harbor(c);
            case "gitlab" -> gitlab(c);
            case "jenkins" -> jenkins(c);
            case "sonarqube" -> {
                String url = GH + "SonarSource/sonarqube/" + r.releaseKey() + "/gradle.properties";
                c.embed("elasticsearch", find(c.get(url), "(?m)^elasticSearchServerVersion=(\\S+)"), url);
            }
            case "dependency-track" -> dependencyTrack(c);
            case "gitea" -> {
                String url = GH + "go-gitea/gitea/" + r.releaseKey() + "/go.mod";
                String mod = c.get(url);
                String go = find(mod, "(?m)^toolchain go(\\S+)");
                c.embed("go", go != null ? go : find(mod, "(?m)^go (\\S+)"), url);
            }
            case "kubernetes" -> {
                // build/dependencies.yaml의 etcd·CoreDNS는 내장이 아니다(R2). Go 버전만 진짜 내장
                String url = GH + "kubernetes/kubernetes/" + r.releaseKey() + "/.go-version";
                String v = c.get(url);
                c.embed("go", v == null || v.isBlank() ? null : v.strip(), url);
            }
            default -> { }
        }
        return new Result(c.rows, c.transientFailure);
    }

    private void k3s(Ctx c) {
        String body = null;
        String api = releaseApi + "/api/releases/" + c.r.releaseId();
        String res = c.get(api);
        if (res != null) {
            var b = json.readTree(res).get("body");
            body = b == null || b.isNull() ? null : b.asString();
        }
        boolean kubernetes = false;
        for (String[] row : k3sTable(body)) {
            c.embed(row[0], row[1], c.r.url());
            kubernetes |= row[0].equals("kubernetes");
        }
        if (!kubernetes) {
            // 표가 없으면 태그(v1.37.2+k3s1 → 1.37.2)로 k3s → kubernetes만 남긴다(R2 2절, 1:1)
            String why = c.why;
            c.embed("kubernetes", c.r.releaseKey(), c.r.url());
            Relation k = c.rows.getLast();
            String note = k.targetVersion() == null ? "릴리스 노트 표 없음, 태그도 해석 실패" : "릴리스 노트 표가 없어 태그에서 추론";
            c.rows.set(c.rows.size() - 1, withNote(k, why == null ? note : note + " (" + why + ")"));
        }
    }

    /** `## Embedded Component Versions` 표 → [대상 id, 버전 원문]. */
    static List<String[]> k3sTable(String body) {
        List<String[]> rows = new ArrayList<>();
        if (body == null) {
            return rows;
        }
        int at = body.indexOf("Embedded Component Versions");
        if (at < 0) {
            return rows;
        }
        boolean inTable = false;
        for (String line : body.substring(at).lines().skip(1).toList()) {
            line = line.strip();
            if (!line.startsWith("|")) {
                if (inTable) {
                    break;
                }
                continue;
            }
            inTable = true;
            String[] cells = line.split("\\|");
            if (cells.length < 3 || cells[1].isBlank() || cells[1].strip().equalsIgnoreCase("component")
                    || cells[1].strip().matches("-+")) {
                continue;
            }
            String id = cells[1].strip().toLowerCase().replaceAll("[^a-z0-9]+", "-").replaceAll("^-|-$", "");
            String v = cells[2].strip();
            String link = find(v, "^\\[([^\\]]+)\\]");
            rows.add(new String[] {id, link != null ? link : v});
        }
        return rows;
    }

    private void argocd(Ctx c) {
        String url = GH + "argoproj/argo-cd/" + c.r.releaseKey() + "/hack/tool-versions.sh";
        String s = c.get(url);
        // 3.6+: HELM_VERSION, 3.5 이하: helm4_version 같은 소문자·major 접미사
        c.embed("helm", makeVar(s, "(?i:helm\\d*_version)"), url);
        c.embed("kustomize", makeVar(s, "(?i:kustomize\\d*_version)"), url);
        c.embed("git-lfs", makeVar(s, "(?i:git_lfs_version)"), url);

        String tested = GH + "argoproj/argo-cd/" + c.r.releaseKey() + "/docs/operator-manual/tested-kubernetes-versions.md";
        String md = c.get(tested);
        Matcher m = Pattern.compile("(?m)^\\|\\s*(\\d+)\\.(\\d+)\\s*\\|([^|]*)\\|").matcher(md == null ? "" : md);
        boolean any = false;
        while (m.find()) {
            any = true;
            c.rows.add(supports(c.r.tool(), minorRange(Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2))),
                    "kubernetes", minorsRange(m.group(3)), null, tested));
        }
        String[] own = c.r.version().split("\\.");
        if (!any && own.length >= 2 && own[0].matches("\\d+") && own[1].matches("\\d+")) {
            c.rows.add(supports(c.r.tool(), minorRange(Integer.parseInt(own[0]), Integer.parseInt(own[1])),
                    "kubernetes", null, c.why != null ? c.why : "tested-kubernetes-versions.md 표를 찾지 못함", tested));
        }
    }

    private static Relation supports(String tool, String version, String target, String range, String note,
                                     String url) {
        return new Relation(tool, version, "supports", target, range, null, false, null, "tested", null, null, null,
                "auto", note, List.of(url), null);
    }

    static String minorRange(int major, int minor) {
        return ">= " + major + "." + minor + ".0, < " + major + "." + (minor + 1) + ".0";
    }

    /** "v1.37, v1.36, v1.34" → ">= 1.36.0, < 1.38.0 || >= 1.34.0, < 1.35.0" (연속 minor를 묶는다). */
    static String minorsRange(String cell) {
        TreeSet<int[]> set = new TreeSet<>((a, b) -> a[0] != b[0] ? a[0] - b[0] : a[1] - b[1]);
        Matcher m = Pattern.compile("v?(\\d+)\\.(\\d+)").matcher(cell);
        while (m.find()) {
            set.add(new int[] {Integer.parseInt(m.group(1)), Integer.parseInt(m.group(2))});
        }
        if (set.isEmpty()) {
            return null;
        }
        List<String> parts = new ArrayList<>();
        int[] start = null, prev = null;
        for (int[] v : set) {
            if (prev != null && v[0] == prev[0] && v[1] == prev[1] + 1) {
                prev = v;
                continue;
            }
            if (start != null) {
                parts.add(">= " + start[0] + "." + start[1] + ".0, < " + prev[0] + "." + (prev[1] + 1) + ".0");
            }
            start = prev = v;
        }
        parts.add(">= " + start[0] + "." + start[1] + ".0, < " + prev[0] + "." + (prev[1] + 1) + ".0");
        return String.join(" || ", parts.reversed());
    }

    private void harbor(Ctx c) {
        String url = GH + "goharbor/harbor/" + c.r.releaseKey() + "/Makefile";
        String mk = c.get(url);
        c.embed("trivy", makeVar(mk, "TRIVYVERSION"), url);
        c.embed("harbor-scanner-trivy", makeVar(mk, "TRIVYADAPTERVERSION"), url);
        c.embed("distribution", makeVar(mk, "REGISTRYVERSION"), url);
        c.embed("go", find(mk, "(?m)^GOBUILDIMAGE=golang:(\\S+)"), url);

        String db = GH + "goharbor/harbor/" + c.r.releaseKey() + "/make/photon/db/Dockerfile.base";
        String df = c.get(db);
        // pg_upgrade용 구버전(postgresql15)도 함께 설치하므로 가장 높은 major를 쓴다
        Integer major = null;
        Matcher m = Pattern.compile("postgresql(\\d+)-server").matcher(df == null ? "" : df);
        while (m.find()) {
            major = Math.max(major == null ? 0 : major, Integer.parseInt(m.group(1)));
        }
        c.embed("postgresql", major == null ? null : major.toString(), db);
        if (major != null) {
            c.rows.set(c.rows.size() - 1, withNote(c.rows.getLast(), "major만 확인(photon 패키지, 패치 버전 미상)"));
        }
    }

    private void gitlab(Ctx c) {
        String tag = c.r.version() + "+ce.0"; // omnibus-gitlab 태그
        for (String[] comp : new String[][] {{"postgresql", "postgresql"}, {"nginx", "nginx"}, {"redis", "redis"},
                {"registry", "container-registry"}}) {
            String url = OMNIBUS + tag + "/config/software/" + comp[0] + ".rb";
            String rb = c.get(url);
            String v = find(rb, "Gitlab::Version\\.new\\('[^']*',\\s*'([^']+)'\\)");
            c.embed(comp[1], v != null ? v : find(rb, "(?m)^default_version\\s+'([^']+)'"), url);
        }
    }

    private void jenkins(Ctx c) {
        String url = GH + "jenkinsci/jenkins/jenkins-" + c.r.version() + "/pom.xml";
        String winstone = find(c.get(url), "<winstone\\.version>([^<]+)</winstone\\.version>");
        c.embed("winstone", winstone, url);
        // Jetty는 winstone pom에 있다(2단계)
        String wurl = winstone == null ? null : GH + "jenkinsci/winstone/" + winstone + "/pom.xml";
        String jetty = wurl == null ? null : find(c.get(wurl), "<jetty\\.version>([^<]+)</jetty\\.version>");
        c.embed("jetty", jetty, wurl == null ? new String[] {url} : new String[] {url, wurl});
    }

    private void dependencyTrack(Ctx c) {
        String base = GH + "DependencyTrack/dependency-track/" + c.r.releaseKey();
        String pom = base + "/pom.xml";
        c.embed("jetty", find(c.get(pom), "<lib\\.jetty\\.version>([^<]+)</lib\\.jetty\\.version>"), pom);
        String url = base + "/apiserver/src/main/docker/Dockerfile"; // v5. v4는 src/main/docker/Dockerfile
        String df = c.get(url);
        if (df == null && !c.transientFailure) {
            url = base + "/src/main/docker/Dockerfile";
            df = c.get(url);
        }
        c.embed("java", find(df, "(?m)^FROM\\s+eclipse-temurin:([^\\s@]+)"), url);
        c.embed("alpine", findLast(df, "(?m)^FROM\\s+alpine:([^\\s@]+)"), url);
    }

    /** 1·2단계 정규 문자열(contracts/domain.md "버전 정규화") + 포크 접미사 분리. 해석 못 하면 null. */
    static Norm normalize(String raw) {
        Matcher m = Pattern.compile("^(?:release-|go|[vV])?(\\d+(?:\\.\\d+)*)(.*)$").matcher(raw.strip());
        if (!m.matches()) {
            return null;
        }
        String num = m.group(1), rest = m.group(2);
        if (rest.isEmpty() || rest.startsWith("_") || rest.startsWith("+")) {
            return new Norm(num, false); // 빌드 메타(25.0.5_8-jdk-alpine 등)
        }
        if (rest.matches("(?i)-(rc|alpha|beta|pre)[.\\d]*")) {
            return new Norm(num + rest, false); // upstream 프리릴리스
        }
        if (rest.startsWith("-")) {
            return new Norm(num, true); // -k3s3, -gitlab, -patch-redis
        }
        return new Norm(raw.strip().replaceFirst("^[vV]", ""), false); // 자체 형식(winstone 8.1053.v85e6c1a_3b_278)
    }

    static String purl(String target, String version) {
        String module = GO_MODULES.get(target);
        if (module == null || version == null) {
            return null;
        }
        int major = Integer.parseInt(version.split("\\.")[0]);
        boolean suffixed = module.matches(".*/v\\d+$");
        return "pkg:golang/" + module + (suffixed || major < 2 ? "" : "/v" + major) + "@" + version;
    }

    static String makeVar(String text, String name) {
        return find(text, "(?m)^\\s*" + name + "\\s*[:?]?=\\s*(\\S+)");
    }

    static String find(String text, String regex) {
        if (text == null) {
            return null;
        }
        Matcher m = Pattern.compile(regex).matcher(text);
        return m.find() ? m.group(1) : null;
    }

    static String findLast(String text, String regex) {
        if (text == null) {
            return null;
        }
        Matcher m = Pattern.compile(regex).matcher(text);
        String last = null;
        while (m.find()) {
            last = m.group(1);
        }
        return last;
    }

    private static Relation withNote(Relation r, String note) {
        return new Relation(r.tool(), r.version(), r.relation(), r.target(), r.targetVersion(), r.targetVersionRaw(),
                r.isFork(), r.purl(), r.strength(), r.condition(), r.mechanism(), r.blastRadius(), r.method(), note,
                r.sourceUrls(), r.updatedAt());
    }

    /** 릴리스 하나의 추출 상태. why는 마지막 get의 실패 사유(성공이면 null). */
    private class Ctx {
        final Release r;
        final List<Relation> rows = new ArrayList<>();
        boolean transientFailure;
        String why;

        Ctx(Release r) {
            this.r = r;
        }

        String get(String url) {
            try {
                String body = http.get(url);
                why = body == null ? "출처 파일 없음(404): " + url : null;
                return body;
            } catch (Http.FetchException e) {
                transientFailure = true;
                why = "출처 조회 실패: " + e.getMessage();
                return null;
            }
        }

        void embed(String target, String raw, String... urls) {
            Norm n = raw == null ? null : normalize(raw);
            String note = raw == null ? (why != null ? why : "출처 파일에서 버전을 찾지 못함")
                    : n == null ? "버전 형식을 해석하지 못함" : null;
            rows.add(Relation.embeds(r.tool(), r.version(), target, n == null ? null : n.version(), raw,
                    n != null && n.fork(), purl(target, n == null ? null : n.version()), note, Arrays.asList(urls)));
        }
    }
}
