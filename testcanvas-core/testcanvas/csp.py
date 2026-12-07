"""Recommended Content Security Policy (CSP) for projects using TestCanvas.

TestCanvas never sends a CSP header by itself: enabling a policy is a decision
of the host project. This module only provides the *data* of the policy the
core templates are designed and tested for, so host projects, the sandbox and
the test suite share a single source of truth instead of copying the
directives by hand.

The policy is meant for Django's built-in CSP support (Django 6.0+): assign
the returned dictionary to ``SECURE_CSP`` (enforced) or
``SECURE_CSP_REPORT_ONLY`` (report-only) and add
``django.middleware.csp.ContentSecurityPolicyMiddleware`` to ``MIDDLEWARE``.

This module depends only on ``django.utils.csp`` and never touches models or
the app registry, so it is safe to import from ``settings.py``.

Examples:
    Basic usage in the host project ``settings.py``::

        from testcanvas.csp import recommended_csp

        MIDDLEWARE += ["django.middleware.csp.ContentSecurityPolicyMiddleware"]
        SECURE_CSP = recommended_csp()

    Extending the policy with an extra origin (e.g. a CDN for static files)::

        SECURE_CSP = recommended_csp()
        SECURE_CSP["img-src"].append("https://cdn.example.com")
"""

from __future__ import annotations

from django.utils.csp import CSP

__all__ = ["recommended_csp"]


def recommended_csp() -> dict[str, list[str]]:
    """Return the CSP directives supported by the TestCanvas core templates.

    The policy is "Level 2": scripts are restricted to static files served by
    the same origin (no inline scripts, no ``eval``), while inline styles are
    still allowed because the UI uses dynamic ``style=`` attributes.

    A *new* dictionary (with new lists) is built on every call. This is
    deliberate: a shared module-level constant could be mutated by one
    project or plugin (e.g. ``append`` to a list) and silently change the
    policy for everybody else in the same process.

    Returns:
        A mapping of CSP directive names to lists of source expressions, in
        the format expected by Django's ``SECURE_CSP`` and
        ``SECURE_CSP_REPORT_ONLY`` settings.
    """
    return {
        # Fallback for every fetch directive not listed below.
        "default-src": [CSP.SELF],
        # Only static JavaScript files from the same origin: no inline
        # <script>, no inline handlers (onclick=...), no eval. HTMX runs with
        # allowEval=false and allowScriptTags=false to match this.
        "script-src": [CSP.SELF],
        # Inline styles are used by the core (dynamic colours, progress
        # bars), by the HTMX indicator and by rich-text (Quill) content.
        "style-src": [CSP.SELF, CSP.UNSAFE_INLINE],
        # Bootstrap icons are data: SVG images; rich-text may store base64
        # images.
        "img-src": [CSP.SELF, "data:"],
        # Fonts are vendored under static/vendor/ and served locally.
        "font-src": [CSP.SELF],
        # HTMX and the map editor only call the same server.
        "connect-src": [CSP.SELF],
        # No plugins (<object>, <embed>) are ever needed.
        "object-src": [CSP.NONE],
        # Prevents <base> tag injection from redirecting relative URLs.
        "base-uri": [CSP.SELF],
        # Forms may only be submitted to the same origin.
        "form-action": [CSP.SELF],
        # Anti click-jacking: only same-origin pages may frame TestCanvas.
        "frame-ancestors": [CSP.SELF],
    }

