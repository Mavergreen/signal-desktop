# Build ingredients

`mavericks-signal-desktop` is a Porthole **preset** that ports Signal-Desktop. The shipped `.pkg` is
tiny -- just the preset conf (`signal-desktop.conf`) + install scripts -- so most of what a user runs
(the container image, the launcher) is rendered on their Mac by `porthole materialize`, not baked here.

| Ingredient | Pinned in | Renovate | On a bump |
|---|---|---|---|
| Signal-Desktop (own upstream) | `UPSTREAM_VERSION` | github-releases on `signalapp/Signal-Desktop` (stable only) | `release.yml` on push to main auto-cuts `<version>-mavericks.1` |
| Porthole engine (runtime prerequisite) | not baked — `preinstall` requires it installed | github-actions manager (the `@v1` install action used in CI) | user updates Porthole itself (Sparkle) |
| clang22 (the compiler for the Sparkle updater) | `components/clang22/version` — one `22.X.Y-mavericks.N` release tag | regex manager on `Mavergreen/clang-22` github-releases | `build/build-updater.sh` takes that release from shipyard's `fetch_clang22.sh` on any host; a bump rebuilds the updater in CI and ships with the next release |
| shipyard (release tooling + gate) | `Mavergreen/shipyard@v1` (install action) | github-actions manager tracks the `@v1` tag | `@v1` is a moving tag |

The container is `UPDATE=float` (see `signal-desktop.conf`): it installs whatever Signal currently
ships (their apt repo is latest-only), so the pin never goes stale on a user's machine. `UPSTREAM_VERSION`
names the release for the Signal version current at release time; it does not hard-pin apt.

## Versioning

- port

## Trust

- trust: deviates: porthole container trusts Debian ca-certificates only (QUEUE NEW)

## Conformance deviations

- no-standalone: a Porthole preset, which the family lists as having no standalone form. Its tree is a recipe (the preset conf and menu manifest) plus glue that names the installed tree; the app itself is generated on the Mac by the installed Porthole at install time, so an unpacked directory holds nothing that runs. Reconsider if a preset ever ships a runnable app in its payload.
- on-target: no 10.9 acceptance job yet; exit: a release.yml job on Mavergreen/mavericks-vm@v1 that installs this run's pkg in the guest and runs what it ships, which publish needs
