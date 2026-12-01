<!-- v1.37.2+k3s1 -->

This release updates Kubernetes to v1.37.2, and fixes a number of issues.

For more details on what's new, see the [Kubernetes release notes](https://github.com/kubernetes/kubernetes/blob/master/CHANGELOG/CHANGELOG-1.37.md#changelog-since-v1371).

## Changes since v1.37.1+k3s1:

* Add gateway-api-crd to help [(#14727)](https://github.com/k3s-io/k3s/pull/14727)
* Run snapshotrestore test entries in parallel [(#14733)](https://github.com/k3s-io/k3s/pull/14733)
* Deps: bump containerd to v2.3.6 [(#14744)](https://github.com/k3s-io/k3s/pull/14744)
* Bump Traefik to v3.7.14 and gateway-api to 1.6.2 [(#14757)](https://github.com/k3s-io/k3s/pull/14757)
* Bump gateway-api to 1.6.3 [(#14769)](https://github.com/k3s-io/k3s/pull/14769)
* Bump K3s-root version to v0.15.3 [(#14782)](https://github.com/k3s-io/k3s/pull/14782)
* Bump flannel to v0.28.10 [(#14796)](https://github.com/k3s-io/k3s/pull/14796)
* Bump containerd to v2.3.7 [(#14805)](https://github.com/k3s-io/k3s/pull/14805)
* Update kube-roter to v2.11.1 [(#14762)](https://github.com/k3s-io/k3s/pull/14762)
* Remove unused replace directives [(#14821)](https://github.com/k3s-io/k3s/pull/14821)
* Bump Klipper Helm and Helm Controller version [(#14814)](https://github.com/k3s-io/k3s/pull/14814)
* Backports for 2026-10 [(#14825)](https://github.com/k3s-io/k3s/pull/14825)
  * Prevent systemd restart loop when no default route is present by waiting 60 seconds for default route to appear #14527
  * Exclude kms-providers from apiserver readiness check #14635
  * Clarify etcd local vs S3 snapshot retention flag help #14716
  * Update ServiceLB status when node addresses change #14550
  * Omit default SA key flags when service-account-signing-endpoint is set #14719
  * Fix local-path PV deletion with SELinux enforcing #14740
  * Feature/14562 etcd snapshot restrictions #14678
  * Report image list read errors when pre-pulling images #14732
  * Migrate CI from docker to GHCR #14603
  * Fix etcd member removal when etcd is disabled on an existing server #14801
  * Docker tests: add gateway-api test #14802
  * Fix goroutine leak in the proxy #14811
  * Make etcdsnapshot restrictions integration test respect the test lock #14820
* Bump rancher/mirrored-library-traefik image version [(#14833)](https://github.com/k3s-io/k3s/pull/14833)
* Bump Klipper Helm and Helm Controller version [(#14874)](https://github.com/k3s-io/k3s/pull/14874)
* Pin runners to ubuntu-24.04 [(#14918)](https://github.com/k3s-io/k3s/pull/14918)
* Bump k3s-io/kubernetes and Go references [(#14925)](https://github.com/k3s-io/k3s/pull/14925)
* Bump x/net and pass `golang.org/x/` replacements through when building bundled binaries [(#14935)](https://github.com/k3s-io/k3s/pull/14935)

## Embedded Component Versions
| Component | Version |
|---|---|
| Kubernetes | [v1.37.2](https://github.com/kubernetes/kubernetes/blob/master/CHANGELOG/CHANGELOG-1.37.md#v1372) |
| Kine | [v0.17.1](https://github.com/k3s-io/kine/releases/tag/v0.17.1) |
| SQLite | [3.53.4](https://sqlite.org/releaselog/3_53_4.html) |
| Etcd | [v3.7.1-k3s3](https://github.com/k3s-io/etcd/releases/tag/v3.7.1-k3s3) |
| Containerd | [v2.3.7-k3s1](https://github.com/k3s-io/containerd/releases/tag/v2.3.7-k3s1) |
| Runc | [v1.4.2](https://github.com/opencontainers/runc/releases/tag/v1.4.2) |
| Flannel | [v0.28.10](https://github.com/flannel-io/flannel/releases/tag/v0.28.10) | 
| Metrics-server | [v0.9.0](https://github.com/kubernetes-sigs/metrics-server/releases/tag/v0.9.0) |
| Traefik | [v3.7.15](https://github.com/traefik/traefik/releases/tag/v3.7.15) |
| CoreDNS | [v1.14.7](https://github.com/coredns/coredns/releases/tag/v1.14.7) | 
| Helm-controller | [v0.17.9](https://github.com/k3s-io/helm-controller/releases/tag/v0.17.9) |
| Local-path-provisioner | [v0.0.37](https://github.com/rancher/local-path-provisioner/releases/tag/v0.0.37) |
| Kubernetes Gateway API CRD| [1.6.301](https://github.com/k3s-io/k3s-charts/blob/main/assets/gateway-api-crd/gateway-api-crd-1.6.301.tgz) |

## Helpful Links
As always, we welcome and appreciate feedback from our community of users. Please feel free to:
- [Open issues here](https://github.com/rancher/k3s/issues/new/choose)
- [Join our Slack channel](https://slack.rancher.io/)
- [Check out our documentation](https://rancher.com/docs/k3s/latest/en/) for guidance on how to get started or to dive deep into K3s.
- [Read how you can contribute here](https://github.com/rancher/k3s/blob/master/CONTRIBUTING.md)

