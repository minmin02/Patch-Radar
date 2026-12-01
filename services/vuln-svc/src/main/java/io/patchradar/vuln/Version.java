package io.patchradar.vuln;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** contracts/domain.md "버전 정규화". 서버는 경계 검증·정규 문자열·patched 선택·모순 검사에만 쓴다. */
public record Version(long[] release, List<Object> pre, Integer rev, String edition) implements Comparable<Version> {

    private static final Pattern RELEASE = Pattern.compile("^\\d+(\\.\\d+)*$");
    private static final Pattern TOKEN = Pattern.compile("\\d+|[A-Za-z]+");
    private static final Pattern K3S_REV = Pattern.compile("^k3s(\\d+)$");

    /** 1·2단계만 적용한 정규 문자열(API·이벤트에 싣는 값). */
    public static String canonical(String s) {
        s = s.strip().replace("\\+", "+");
        if (s.startsWith("jenkins-")) {
            s = s.substring("jenkins-".length());
        }
        if (s.startsWith("v") || s.startsWith("V")) {
            s = s.substring(1);
        }
        return s.replace("+incompatible", "");
    }

    /** 파싱 불가면 null. */
    public static Version parse(String subject, String input) {
        String s = canonical(input);
        String edition = null;
        if (subject.equals("gitlab") && (s.endsWith("-ee") || s.endsWith("-ce"))) {
            edition = s.substring(s.length() - 2);
            s = s.substring(0, s.length() - 3);
        }
        Integer rev = null;
        int plus = s.indexOf('+');
        if (plus >= 0) {
            Matcher m = K3S_REV.matcher(s.substring(plus + 1));
            if (subject.equals("k3s") && m.matches()) {
                rev = Integer.valueOf(m.group(1));
            }
            s = s.substring(0, plus);
        }
        List<Object> pre = null;
        int dash = s.indexOf('-');
        try {
            if (dash >= 0) {
                pre = new ArrayList<>();
                Matcher m = TOKEN.matcher(s.substring(dash + 1));
                while (m.find()) {
                    String t = m.group();
                    pre.add(Character.isDigit(t.charAt(0)) ? (Object) Long.parseLong(t) : t.toLowerCase());
                }
                s = s.substring(0, dash);
            }
            if (subject.equals("sonarqube") && !s.isEmpty() && Character.isLetter(s.charAt(s.length() - 1))) {
                s = s.substring(0, s.length() - 1);
            }
            if (!RELEASE.matcher(s).matches()) {
                return null;
            }
            String[] parts = s.split("\\.");
            long[] release = new long[parts.length];
            for (int i = 0; i < parts.length; i++) {
                release[i] = Long.parseLong(parts[i]);
            }
            return new Version(release, pre, rev, edition);
        } catch (NumberFormatException e) { // long 범위 초과
            return null;
        }
    }

    @Override
    public int compareTo(Version o) {
        for (int i = 0; i < Math.max(release.length, o.release.length); i++) {
            int c = Long.compare(i < release.length ? release[i] : 0, i < o.release.length ? o.release[i] : 0);
            if (c != 0) {
                return c;
            }
        }
        int c = comparePre(pre, o.pre);
        if (c != 0) {
            return c;
        }
        return rev != null && o.rev != null ? Integer.compare(rev, o.rev) : 0;
    }

    private static int comparePre(List<Object> a, List<Object> b) {
        if (a == null || b == null) {
            return a == b ? 0 : a == null ? 1 : -1; // 정식이 가장 큼
        }
        for (int i = 0; i < Math.min(a.size(), b.size()); i++) {
            Object x = a.get(i), y = b.get(i);
            int c;
            if (x instanceof Long p && y instanceof Long q) {
                c = Long.compare(p, q);
            } else if (x instanceof String p && y instanceof String q) {
                c = p.compareTo(q);
            } else {
                c = x instanceof Long ? -1 : 1; // int < 문자
            }
            if (c != 0) {
                return c;
            }
        }
        return Integer.compare(a.size(), b.size());
    }
}
