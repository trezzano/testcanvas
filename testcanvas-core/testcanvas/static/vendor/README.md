# Vendored front-end assets

Third-party JS/CSS/fonts served locally instead of from public CDNs, so
TestCanvas works offline, behind corporate proxies, and without leaking
visitor data to third parties. Files are unmodified upstream builds.

Reference them in templates with `{% static 'vendor/<folder>/<file>' %}`.
Plugins should reuse these files instead of loading their own CDN copies.

| Folder | Library | Version | Files | Source | Licence |
|---|---|---|---|---|---|
| `bootstrap-5.3.3/` | Bootstrap | 5.3.3 | `bootstrap.min.css` (+ `.map`), `bootstrap.bundle.min.js` (+ `.map`) | https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/ | MIT |
| `htmx-1.9.12/` | htmx | 1.9.12 | `htmx.min.js` | https://unpkg.com/htmx.org@1.9.12/dist/htmx.min.js | BSD-2-Clause |
| `jquery-3.7.1/` | jQuery | 3.7.1 | `jquery.min.js` | https://code.jquery.com/jquery-3.7.1.min.js | MIT |
| `datatables-2.1.8/` | DataTables (+ Bootstrap 5 integration) | 2.1.8 | `dataTables.min.js`, `dataTables.bootstrap5.min.js`, `dataTables.bootstrap5.min.css` | https://cdn.datatables.net/2.1.8/ | MIT |
| `cytoscape-3.28.1/` | Cytoscape.js | 3.28.1 | `cytoscape.min.js` | https://unpkg.com/cytoscape@3.28.1/dist/cytoscape.min.js | MIT |
| `quill-2.0.3/` | Quill | 2.0.3 | `quill.js` (+ `.map`), `quill.snow.css` (+ `.map`) | https://cdn.jsdelivr.net/npm/quill@2.0.3/dist/ | BSD-3-Clause |
| `fonts/` | Inter, Inter Tight, JetBrains Mono (latin subset) | Fontsource 5.1.0 | `*.woff2`, `fonts.css` | https://cdn.jsdelivr.net/npm/@fontsource/ | SIL OFL 1.1 |
| `fonts/` | Geist Mono Regular | geist 1.3.1 | `geist-mono-regular.woff2` (loaded by `css/fonts-geist.css`) | https://cdn.jsdelivr.net/npm/geist@1.3.1/dist/fonts/geist-mono/GeistMono-Regular.woff2 | SIL OFL 1.1 |

## Upgrading a library

1. Create a new folder named `<library>-<new-version>/` and download the same
   file names from the upstream source.
2. Update the `{% static %}` paths in the templates (search for
   `vendor/<library>-`).
3. Update this table, then delete the old folder.


