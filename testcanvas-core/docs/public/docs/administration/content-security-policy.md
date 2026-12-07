# Content Security Policy (CSP)

TestCanvas works under a strict **Content Security Policy** for scripts: no
inline JavaScript and no `eval`. This page explains what the policy is, why
TestCanvas uses Django's **built-in** CSP support, and how to enable it in a
Django project that uses the TestCanvas core.

!!! abstract "TL;DR"
    No extra package is needed (Django 6.0+). In the `settings.py` of your
    project:

    ```python
    from testcanvas.csp import recommended_csp

    MIDDLEWARE += ["django.middleware.csp.ContentSecurityPolicyMiddleware"]

    SECURE_CSP_REPORT_ONLY = recommended_csp()  # 1. observe
    # SECURE_CSP = recommended_csp()           # 2. enforce, once the console is clean
    ```

## 1. Background

### What a CSP is

A Content Security Policy is an HTTP response header
(`Content-Security-Policy`) that tells the browser which resources a page may
load and execute: scripts, styles, images, fonts, network calls, frames…
If an attacker manages to inject HTML into a page (XSS), the browser refuses
to run the injected script because the policy does not allow it.

A policy can be sent in two ways:

| Header | Effect |
|---|---|
| `Content-Security-Policy` | **Enforced**: violations are blocked and reported in the browser console. |
| `Content-Security-Policy-Report-Only` | **Report-only**: nothing is blocked, violations are only reported. Use it to test a policy safely. |

### Why Django's built-in CSP

Since **Django 6.0** the framework ships its own CSP support:

- `django.middleware.csp.ContentSecurityPolicyMiddleware` adds the header to
  every response;
- the `SECURE_CSP` and `SECURE_CSP_REPORT_ONLY` settings hold the policy;
- `django.utils.csp.CSP` provides the keyword constants (`CSP.SELF`,
  `CSP.NONE`, `CSP.UNSAFE_INLINE`, `CSP.NONCE`…).

TestCanvas 2.0 relies on it and therefore requires **Django 6.0+ and
Python 3.12+**. The third-party package django-csp and the
`testcanvas-core[csp]` extra used by TestCanvas 1.x are no longer needed (see
[section 7](#7-migrating-from-django-csp)).

### Who sends the header

The TestCanvas core **never sends a CSP header by itself**: the policy covers
the whole site (your pages, the admin, every plugin), so turning it on is a
decision of the host project. The core provides:

1. templates that are compatible with a strict policy (section 2);
2. the recommended policy as Python data,
   [`testcanvas.csp.recommended_csp()`](#4-the-recommended_csp-function);
3. tests that check both (`testcanvas/tests/test_csp_compliance.py`).

## 2. What TestCanvas guarantees

The core templates follow these rules, checked by the test suite
(`testcanvas/tests/test_csp_compliance.py`):

| Rule | How it is done |
|---|---|
| No inline `<script>` blocks | All JavaScript is in static files under `testcanvas/static/js/`. |
| No inline event handlers (`onclick=`, `onsubmit=`…) | Declarative `data-*` attributes (see [section 9](#9-declarative-behaviours-for-plugins)). |
| No `eval` | HTMX is configured with `allowEval: false`. |
| No scripts inside HTMX responses | HTMX is configured with `allowScriptTags: false`. |
| Server data for JavaScript | JSON islands rendered with Django's `json_script` filter (`<script type="application/json">`, never executed). |
| No external hosts | Every library and font is served locally from `static/vendor/`. |

The same test module also checks the HTTP side: with Django's middleware and
`recommended_csp()`, core pages send the expected `Content-Security-Policy`
(or `Content-Security-Policy-Report-Only`) header, and `script-src` never
contains `'unsafe-inline'` or `'unsafe-eval'`.

Inline **styles** are still used (dynamic colours, progress bars, the HTMX
indicator, rich-text content), so the supported policy keeps
`'unsafe-inline'` in `style-src` only.

## 3. Supported policy

```text
default-src 'self';
script-src 'self';
style-src 'self' 'unsafe-inline';
img-src 'self' data:;
font-src 'self';
connect-src 'self';
object-src 'none';
base-uri 'self';
form-action 'self';
frame-ancestors 'self'
```

| Directive | Why |
|---|---|
| `default-src 'self'` | Fallback for every resource type not listed: same origin only. |
| `script-src 'self'` | Only static files from your domain: no inline scripts, no `eval`. |
| `style-src 'self' 'unsafe-inline'` | Inline `style=` attributes used by the UI. |
| `img-src 'self' data:` | Bootstrap icons are `data:` SVG images; rich-text may contain base64 images. |
| `font-src 'self'` | Fonts are vendored and served locally. |
| `connect-src 'self'` | HTMX and the map editor call your own server only. |
| `object-src 'none'` | No `<object>` / `<embed>` plugins. |
| `base-uri 'self'` | Blocks injected `<base>` tags that would redirect relative URLs. |
| `form-action 'self'` | Forms may only post to your own server. |
| `frame-ancestors 'self'` | Prevents click-jacking from other sites. |

## 4. The `recommended_csp()` function

`testcanvas.csp.recommended_csp()` returns the policy above as a dictionary in
the exact format expected by Django's `SECURE_CSP` / `SECURE_CSP_REPORT_ONLY`
settings:

```python
>>> from testcanvas.csp import recommended_csp
>>> recommended_csp()
{'default-src': ["'self'"], 'script-src': ["'self'"],
 'style-src': ["'self'", "'unsafe-inline'"], 'img-src': ["'self'", 'data:'], ...}
```

Why a function instead of copying the dictionary:

- **Single source of truth.** Your project, the sandbox, the tests and this
  page use the same directives; they cannot drift apart.
- **Updates come with TestCanvas.** If a future version changes the policy
  (for example to remove `'unsafe-inline'` from `style-src`), you get it by
  upgrading. Every change is listed in the CHANGELOG: read it before
  upgrading, because a stricter policy may block something your own pages do.
- **Always a fresh copy.** Each call builds a new dictionary with new lists,
  so you can modify the result freely without affecting anybody else.
- **Safe in `settings.py`.** The module only imports `django.utils.csp`; it
  never loads models, so the import works before the apps are ready.

!!! tip "Prefer to own the policy?"
    You can still copy the dictionary of
    [section 6.2](#62-without-recommended_csp) into your settings. You then
    have to follow policy changes in the CHANGELOG yourself.

## 5. Set up a project that uses the TestCanvas core

This section assumes TestCanvas is already installed and configured (app in
`INSTALLED_APPS`, URLs, authentication; see the installation guide). Only the
CSP part is described here.

### Step 1 — Check the requirements

```bash
python --version            # 3.12 or later
python -m django --version  # 6.0 or later
pip uninstall django-csp    # only if a TestCanvas 1.x setup installed it
```

### Step 2 — Add the middleware

Add Django's CSP middleware to `MIDDLEWARE`. A good place is right after
`SecurityMiddleware`; the exact position is not critical because the
middleware only adds a header to the response.

```python
# settings.py
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.csp.ContentSecurityPolicyMiddleware",
    "django.contrib.sessions.middleware.SessionMiddleware",
    "django.middleware.common.CommonMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
    "django.contrib.auth.middleware.AuthenticationMiddleware",
    "django.contrib.messages.middleware.MessageMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
]
```

!!! note
    Without the middleware, `SECURE_CSP` and `SECURE_CSP_REPORT_ONLY` have no
    effect: no header is sent.

### Step 3 — Start in report-only mode

```python
# settings.py
from testcanvas.csp import recommended_csp

SECURE_CSP_REPORT_ONLY = recommended_csp()
```

Nothing is blocked yet: the browser only reports what *would* be blocked.

### Step 4 — Check the browser console

1. Open TestCanvas with the browser developer tools open (Console tab).
2. Visit the flow list, the map editor, the traceability graph, the
   collections tree and a few detail panels, plus the pages of every
   installed plugin and your own pages.
3. Each violation appears as a `Content-Security-Policy` message naming the
   directive and the blocked resource. With the core alone, there must be
   none. If your pages or plugins report violations, fix them
   ([section 9](#9-declarative-behaviours-for-plugins)) or extend the policy
   ([section 6](#6-customise-the-policy)).

You can also check the header from the command line:

```bash
curl -sI http://localhost:8000/accounts/login/ | grep -i content-security-policy
```

### Step 5 — Enforce

Once the console is clean, switch the setting:

```python
# settings.py
SECURE_CSP = recommended_csp()
```

!!! tip "Both at once"
    `SECURE_CSP` and `SECURE_CSP_REPORT_ONLY` can be set together: enforce the
    current policy while testing a stricter one in report-only mode.

### Step 6 (optional) — Choose the mode from the environment

The sandbox project uses this pattern, handy to switch mode per environment
without code changes:

```python
# settings.py
import os

from testcanvas.csp import recommended_csp

# "enforce" (default) | "report" | "off"
TESTCANVAS_CSP_MODE = os.environ.get("TESTCANVAS_CSP_MODE", "enforce").lower()

if TESTCANVAS_CSP_MODE in ("enforce", "report"):
    MIDDLEWARE.append("django.middleware.csp.ContentSecurityPolicyMiddleware")
    if TESTCANVAS_CSP_MODE == "enforce":
        SECURE_CSP = recommended_csp()
    else:
        SECURE_CSP_REPORT_ONLY = recommended_csp()
```

```bash
TESTCANVAS_CSP_MODE=report python manage.py runserver
```

## 6. Customise the policy

The policy applies to the whole site. If your own pages or a plugin need more
than the core, extend the recommended policy instead of rewriting it.

### 6.1 Extending `recommended_csp()`

```python
# settings.py
from testcanvas.csp import recommended_csp

SECURE_CSP = recommended_csp()

# Static files served by a CDN (STATIC_URL on another host).
for directive in ("script-src", "style-src", "img-src", "font-src"):
    SECURE_CSP[directive].append("https://static.example.com")

# Send violation reports to an endpoint of yours.
SECURE_CSP["report-uri"] = ["/csp-report/"]
```

Rules of thumb:

- **Add** origins only to the directive that needs them.
- Never add `'unsafe-inline'` or `'unsafe-eval'` to `script-src`: TestCanvas
  does not need them and they remove most of the protection.
- Use the `CSP` constants for keywords (`CSP.SELF`, `CSP.NONE`…); plain
  strings are fine for origins and schemes (`"https://…"`, `"data:"`).
- Django builds the header from the dictionary: directives are joined with
  `; `, sources with a space.

### 6.2 Without `recommended_csp()`

The same policy written out in full, if you prefer to own it:

```python
# settings.py
from django.utils.csp import CSP

SECURE_CSP = {
    "default-src": [CSP.SELF],
    "script-src": [CSP.SELF],
    "style-src": [CSP.SELF, CSP.UNSAFE_INLINE],
    "img-src": [CSP.SELF, "data:"],
    "font-src": [CSP.SELF],
    "connect-src": [CSP.SELF],
    "object-src": [CSP.NONE],
    "base-uri": [CSP.SELF],
    "form-action": [CSP.SELF],
    "frame-ancestors": [CSP.SELF],
}
```

### 6.3 Per-view overrides

A single view of your project can use a different policy with Django's
decorators, without touching the global settings:

```python
from django.utils.csp import CSP
from django.views.decorators.csp import csp_override

from testcanvas.csp import recommended_csp

_EMBED_POLICY = recommended_csp()
_EMBED_POLICY["frame-ancestors"] = [CSP.SELF, "https://intranet.example.com"]


@csp_override(_EMBED_POLICY)
def embeddable_report(request):
    ...
```

`csp_report_only_override` does the same for the report-only header.

### 6.4 Nonces (not needed by TestCanvas)

Django can generate a per-request nonce: add `CSP.NONCE` to a directive,
enable the `django.template.context_processors.csp` context processor and
write `<script nonce="{{ csp_nonce }}">`. The TestCanvas core does not use it
because it has no inline scripts at all. Use it only if your own templates
really need an inline script; a static file is always preferable.

## 7. Migrating from django-csp

TestCanvas 1.x documented django-csp (`pip install "testcanvas-core[csp]"`).
To move a project to the built-in support:

| django-csp (TestCanvas 1.x) | Django 6.0+ (TestCanvas 2.x) |
|---|---|
| `pip install django-csp` / `testcanvas-core[csp]` | nothing to install |
| `"csp.middleware.CSPMiddleware"` | `"django.middleware.csp.ContentSecurityPolicyMiddleware"` |
| `CONTENT_SECURITY_POLICY = {"DIRECTIVES": {...}}` | `SECURE_CSP = {...}` (flat dictionary, no `DIRECTIVES` key) |
| `CONTENT_SECURITY_POLICY_REPORT_ONLY = {"DIRECTIVES": {...}}` | `SECURE_CSP_REPORT_ONLY = {...}` |
| `from csp.constants import SELF, NONE, UNSAFE_INLINE` | `from django.utils.csp import CSP` → `CSP.SELF`, `CSP.NONE`, `CSP.UNSAFE_INLINE` |
| `@csp_update`, `@csp_replace`, `@csp_exempt` | `@csp_override`, `@csp_report_only_override` (`django.views.decorators.csp`) |
| `csp.context_processors.nonce` | `django.template.context_processors.csp` (only if you use nonces) |

Steps:

1. Upgrade to Python 3.12+, Django 6.0+ and TestCanvas 2.x.
2. Replace the middleware and the settings as in the table, or simply use
   `recommended_csp()` ([section 5](#5-set-up-a-project-that-uses-the-testcanvas-core)).
3. Remove every `from csp…` import and uninstall django-csp.
4. Deploy in report-only mode first, check the console, then enforce.

## 8. The sandbox project

The `sandbox/` project shipped with the core uses exactly the setup of
section 5, step 6: `recommended_csp()`, the built-in middleware and the
`TESTCANVAS_CSP_MODE` environment variable (`enforce` by default, `report`,
`off`). Keeping it in `enforce` while developing makes any CSP regression
visible immediately.

## 9. Declarative behaviours (for plugins)

Plugin templates must follow the same rules. Instead of inline handlers, use
the attributes handled by the core (`js/testcanvas-behaviors.js`, loaded by
`base.html`). They also work inside HTMX fragments.

| Attribute | On | Effect |
|---|---|---|
| `data-confirm="Message"` | `<form>` | Asks for confirmation; *Cancel* stops the submit. |
| `data-spinner` | `<form>` | Shows the full-page spinner after a (confirmed) submit. |
| `data-autosubmit` | `<select>`, `<input>` | Submits the parent form on change. |
| `data-clear-target="#id"` | any element | Empties the target element on click. |
| `data-prevent-default` | `<a>`, any element | Cancels the default action on click. |

```django
{# Before (blocked by the CSP) #}
<form method="post" onsubmit="return confirm('Delete {{ obj.code }}?');">

{# After #}
<form method="post" data-confirm="{% blocktranslate with code=obj.code %}Delete {{ code }}?{% endblocktranslate %}">
```

Passing server data to JavaScript:

```django
{# Template: a non-executable JSON island #}
{{ my_config|json_script:"my-plugin-config" }}
<script src="{% static 'my_plugin/page.js' %}"></script>
```

```javascript
// my_plugin/page.js
const config = JSON.parse(document.getElementById('my-plugin-config').textContent);
```

!!! danger "Not available with the CSP"
    `hx-on*`, `hx-vars`, `js:` values in `hx-vals` / `hx-headers` and event
    filters in `hx-trigger` (`keyup[key=='Enter']`) need `eval` and are
    disabled. `<script>` tags returned in HTMX responses are not executed:
    put the code in a static file and listen to HTMX events
    (`htmx:afterSwap`, `htmx:load`) on `document`.

## 10. Checklist

- [ ] Python 3.12+ and Django 6.0+; django-csp uninstalled.
- [ ] `django.middleware.csp.ContentSecurityPolicyMiddleware` in `MIDDLEWARE`.
- [ ] `SECURE_CSP_REPORT_ONLY = recommended_csp()` deployed first.
- [ ] Browser console clean on the main pages, plugin pages and your own pages.
- [ ] Extra origins (CDN, report endpoint) added by extending `recommended_csp()`.
- [ ] Plugins: no inline scripts or handlers, data passed with `json_script`.
- [ ] Switched to `SECURE_CSP = recommended_csp()` (enforce).
- [ ] CHANGELOG checked for policy changes at every TestCanvas upgrade.

