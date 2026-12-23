# Build ingredients

`mavericks-signal-desktop` is a Porthole **preset** that ports Signal-Desktop. The shipped `.pkg` is
tiny -- just the preset conf (`signal-desktop.conf`) + install scripts -- so most of what a user runs
(the container image, the launcher) is rendered on their Mac by `porthole materialize`, not baked here.

| Ingredient | Pinned in | Renovate | On a bump |
|---|---|---|---|
| Signal-Desktop (own upstream) | `UPSTREAM_VERSION` | github-releases on `signalapp/Signal-Desktop` (stable only) | declared state: a new `UPSTREAM_VERSION` on main publishes `<version>-mavericks.1` |
| Porthole engine (runtime prerequisite) | not baked — `preinstall` requires it installed | github-actions manager (the `@v1` install action used in CI) | user updates Porthole itself (Sparkle) |
| clang22 (the compiler for the Sparkle updater) | `components/clang22/version` — one `22.X.Y-mavericks.N` release tag | regex manager on `Mavergreen/clang-22` github-releases | `build/build-updater.sh` takes that release from shipyard's `fetch_clang22.sh` on any host; declared state: a bump publishes `-mavericks.N+1` from the push, so its fixes reach users |
| shipyard (release tooling + gate) | `Mavergreen/shipyard@v1` (install action) | github-actions manager tracks the `@v1` tag | `@v1` is a moving tag |

`build/render-preset.sh` pins the shipped container's Signal APT package to `UPSTREAM_VERSION`.
The Linux build checks the shipped adapters against the exact package before a release can publish.
On a clean build, the pinned package must still be available in Signal's APT repository.

## Versioning

- port

## Trust

- trust: deviates: QUEUE 286: container apps trust Debian ca-certificates only

## Conformance deviations

- no-standalone: a Porthole preset, which the family lists as having no standalone form. Its tree is a recipe (the preset conf and menu manifest) plus glue that names the installed tree; the app itself is generated on the Mac by the installed Porthole at install time, so an unpacked directory holds nothing that runs. Reconsider if a preset ever ships a runnable app in its payload.
- on-target: no 10.9 acceptance job yet; exit: a release.yml job on Mavergreen/mavericks-vm@v1 that installs this run's pkg in the guest and runs what it ships, which publish needs

## Declared state

- upstream: UPSTREAM_VERSION
- clang22: components/clang22/version
