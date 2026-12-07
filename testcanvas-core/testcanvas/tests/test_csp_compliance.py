"""CSP compatibility tests for the core templates ("Level 2" policy).

TestCanvas supports a Content Security Policy with ``script-src 'self'``
(no ``'unsafe-inline'``, no ``'unsafe-eval'``). These tests render every core
page and HTMX fragment and fail when the HTML contains anything such a policy
would block:

* inline ``<script>`` blocks (non-executable ``application/json`` data islands
  produced by Django's ``json_script`` are allowed);
* inline event handler attributes (``onclick=``, ``onsubmit=``...);
* ``javascript:`` URLs;
* HTMX features that need ``eval`` (``hx-on*``, ``hx-vars``, ``js:`` values,
  ``hx-trigger`` event filters).

Inline *styles* are intentionally not checked: the supported policy keeps
``'unsafe-inline'`` in ``style-src``.

The last test class checks the HTTP side: with Django's built-in
``ContentSecurityPolicyMiddleware`` and :func:`testcanvas.csp.recommended_csp`
the expected ``Content-Security-Policy`` (or ``-Report-Only``) header is sent.
"""

from __future__ import annotations

import json
from html.parser import HTMLParser

from django.conf import settings
from django.contrib.auth import get_user_model
from django.test import TestCase as DjangoTestCase
from django.test import override_settings
from django.urls import reverse

from testcanvas.csp import recommended_csp
from testcanvas.models import (
    AcceptanceCriterion,
    ApplicationMap,
    ApplicationMapsCollection,
    TestCase,
    UserStory,
)


# Two connected nodes, so the editor and traceability pages have real content.
_GRAPH = {
    "elements": {
        "nodes": [
            {"data": {"id": "n1", "name": "N1", "value": "n1"}},
            {"data": {"id": "n2", "name": "N2", "value": "n2"}},
        ],
        "edges": [{"data": {"id": "e1", "source": "n1", "target": "n2"}}],
    },
}

# Script types that browsers never execute: allowed inline under CSP.
_DATA_SCRIPT_TYPES = {"application/json", "application/ld+json"}

# URL-bearing attributes where a ``javascript:`` scheme would execute code.
_URL_ATTRIBUTES = {"href", "src", "action", "formaction", "xlink:href"}


class CspViolationCollector(HTMLParser):
    """Collect markup that a ``script-src 'self'`` policy would block.

    Attributes:
        violations: Human-readable descriptions of every violation found.
    """

    def __init__(self) -> None:
        """Initialise the parser with an empty violation list."""
        super().__init__(convert_charrefs=True)
        self.violations: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        """Inspect one start tag and record CSP violations.

        Args:
            tag: The lower-cased tag name.
            attrs: The tag attributes as ``(name, value)`` pairs.
        """
        attributes = {name.lower(): (value or "") for name, value in attrs}
        position = "line %d" % self.getpos()[0]

        if tag == "script":
            script_type = attributes.get("type", "").strip().lower()
            if "src" not in attributes and script_type not in _DATA_SCRIPT_TYPES:
                self.violations.append(f"{position}: inline <script> block")

        for name, value in attributes.items():
            stripped = value.strip().lower()
            # Inline event handlers: on<event>="...".
            if name.startswith("on") and len(name) > 2:
                self.violations.append(f"{position}: inline handler {name}= on <{tag}>")
            # javascript: URLs.
            if name in _URL_ATTRIBUTES and stripped.startswith("javascript:"):
                self.violations.append(f"{position}: javascript: URL in {name}= on <{tag}>")
            # HTMX features that rely on eval (disabled by allowEval=false).
            bare = name[5:] if name.startswith("data-") else name
            if bare.startswith("hx-on"):
                self.violations.append(f"{position}: {name} (needs eval) on <{tag}>")
            if bare == "hx-vars":
                self.violations.append(f"{position}: hx-vars (needs eval) on <{tag}>")
            if bare in ("hx-vals", "hx-headers") and stripped.startswith(("js:", "javascript:")):
                self.violations.append(f"{position}: {name} with js: value on <{tag}>")
            if bare == "hx-trigger" and "[" in value:
                self.violations.append(f"{position}: hx-trigger event filter on <{tag}>")


def find_csp_violations(html: str) -> list[str]:
    """Return every CSP violation found in ``html``.

    Args:
        html: The rendered page or fragment.

    Returns:
        A list of violation descriptions (empty when the HTML is compliant).
    """
    collector = CspViolationCollector()
    collector.feed(html)
    collector.close()
    return collector.violations


class CspViolationCollectorTests(DjangoTestCase):
    """Self-test of the collector, so a broken checker cannot pass silently."""

    def test_detects_every_forbidden_construct(self) -> None:
        """Each forbidden construct is reported once."""
        html = (
            "<script>alert(1)</script>"
            '<button onclick="go()">x</button>'
            '<a href="javascript:go()">x</a>'
            '<div hx-on:click="go()"></div>'
            '<div hx-vars="a:1"></div>'
            '<div hx-vals="js:{a: 1}"></div>'
            "<input hx-trigger=\"keyup[key=='Enter']\">"
        )
        self.assertEqual(len(find_csp_violations(html)), 7)

    def test_allows_compliant_markup(self) -> None:
        """Static scripts, JSON islands, data-* behaviours and JSON hx-vals pass."""
        html = (
            '<script src="/static/js/app.js"></script>'
            '<script type="application/json" id="cfg">{"a": 1}</script>'
            '<form data-confirm="Delete?" data-spinner></form>'
            "<div hx-vals='{\"id\": 5}' hx-trigger=\"click delay:300ms\"></div>"
        )
        self.assertEqual(find_csp_violations(html), [])


class CoreTemplatesCspTests(DjangoTestCase):
    """Every core page and HTMX fragment is compatible with ``script-src 'self'``."""

    def setUp(self) -> None:
        """Create a superuser and a full ISTQB chain inside a collection."""
        self.user = get_user_model().objects.create_superuser("admin", "a@x.io", "pwd")
        self.client.force_login(self.user)

        self.collection = ApplicationMapsCollection.objects.create(title="Root")
        self.map = ApplicationMap.objects.create(
            name="Checkout",
            collection=self.collection,
            # Hostile description: it must never break out of the JSON island.
            description="</script><script>alert('xss')</script>",
        )
        self.map.graph_data = _GRAPH
        self.map.save()  # sync creates FlowNode n1 and n2
        self.node = self.map.relational_nodes.get(local_graph_id="n1")
        self.story = UserStory.objects.create(flow_node=self.node, code="US-1", title="Story")
        self.criterion = AcceptanceCriterion.objects.create(
            user_story=self.story, code="AC-1", description="Criterion",
        )
        self.test_case = TestCase.objects.create(acceptance_criterion=self.criterion, code="TC-1")

    def _pages(self) -> list[tuple[str, list]]:
        """Return the full pages to check as ``(url_name, args)`` pairs."""
        return [
            ("testcanvas:map_list", []),
            ("testcanvas:map_editor", [self.map.pk]),
            ("testcanvas:flow_node_traceability", [self.node.pk]),
            ("testcanvas:flow_node_traceability_matrix", [self.node.pk]),
            ("testcanvas:user_story_manage", [self.node.pk]),
            ("testcanvas:user_story_edit", [self.node.pk, self.story.pk]),
            ("testcanvas:node_acceptance_criteria", [self.node.pk]),
            ("testcanvas:acceptance_criterion_manage", [self.story.pk]),
            ("testcanvas:acceptance_criterion_edit", [self.criterion.pk]),
            ("testcanvas:test_case_manage", [self.criterion.pk]),
            ("testcanvas:test_case_edit", [self.test_case.pk]),
            ("testcanvas:collection_tree", []),
            ("testcanvas:collection_create", []),
            ("testcanvas:collection_edit", [self.collection.pk]),
            ("testcanvas:project_field_settings", []),
            ("testcanvas:about", []),
        ]

    def _fragments(self) -> list[tuple[str, list]]:
        """Return the HTMX fragments to check as ``(url_name, args)`` pairs."""
        return [
            ("testcanvas:user_story_detail", [self.story.pk]),
            ("testcanvas:acceptance_criterion_detail", [self.criterion.pk]),
            ("testcanvas:test_case_detail", [self.test_case.pk]),
            ("testcanvas:collection_detail", [self.collection.pk]),
            ("testcanvas:map_subflow_usage", [self.map.pk]),
            ("testcanvas:node_user_stories", [self.map.pk, "n1"]),
        ]

    def _assert_compliant(self, url_name: str, args: list, **headers) -> str:
        """Render ``url_name`` and assert it contains no CSP violation.

        Args:
            url_name: The namespaced URL name to render.
            args: Positional URL arguments.
            **headers: Extra request headers (e.g. the HTMX request header).

        Returns:
            The rendered HTML, for further assertions.
        """
        response = self.client.get(reverse(url_name, args=args), **headers)
        self.assertEqual(response.status_code, 200, url_name)
        html = response.content.decode()
        self.assertEqual(find_csp_violations(html), [], url_name)
        return html

    def test_full_pages_are_csp_compliant(self) -> None:
        """No full page contains inline scripts, handlers or eval-based HTMX."""
        for url_name, args in self._pages():
            with self.subTest(page=url_name):
                self._assert_compliant(url_name, args)

    def test_htmx_fragments_are_csp_compliant(self) -> None:
        """No HTMX fragment contains inline scripts, handlers or eval-based HTMX."""
        for url_name, args in self._fragments():
            with self.subTest(fragment=url_name):
                self._assert_compliant(url_name, args, HTTP_HX_REQUEST="true")

    def test_htmx_is_configured_without_eval(self) -> None:
        """The base layout disables HTMX eval and script execution in swaps."""
        html = self._assert_compliant("testcanvas:map_list", [])
        self.assertIn('<meta name="htmx-config"', html)
        self.assertIn('"allowEval": false', html)
        self.assertIn('"allowScriptTags": false', html)

    def test_map_editor_config_is_a_safe_json_island(self) -> None:
        """The editor config is valid JSON and the description cannot break out."""
        html = self._assert_compliant("testcanvas:map_editor", [self.map.pk])
        start_tag = '<script id="tc-map-editor-config" type="application/json">'
        self.assertIn(start_tag, html)
        payload = html.split(start_tag, 1)[1].split("</script>", 1)[0]
        config = json.loads(payload)
        self.assertEqual(config["description"], self.map.description)
        self.assertEqual(config["saveUrl"], reverse("testcanvas:map_save", args=[self.map.pk]))
        self.assertIn("__NODE_ID__", config["userStoriesUrl"])
        self.assertFalse(config["readOnly"])
        self.assertIn("n1", config["nodeUids"])

    def test_traceability_config_is_a_json_island(self) -> None:
        """The traceability graph config is valid JSON with the graph elements."""
        html = self._assert_compliant("testcanvas:flow_node_traceability", [self.node.pk])
        start_tag = '<script id="tc-traceability-config" type="application/json">'
        self.assertIn(start_tag, html)
        payload = html.split(start_tag, 1)[1].split("</script>", 1)[0]
        config = json.loads(payload)
        self.assertEqual(config["node_id"], self.node.pk)
        self.assertTrue(any(el["data"].get("type") == "us" for el in config["elements"]))


# Django's built-in CSP middleware (Django 6.0+).
_CSP_MIDDLEWARE = "django.middleware.csp.ContentSecurityPolicyMiddleware"


def _middleware_with_csp() -> list[str]:
    """Return the project middleware with the CSP middleware appended once.

    The host settings (e.g. the sandbox) may already include the middleware
    depending on ``TESTCANVAS_CSP_MODE``: it is removed first so the tests do
    not depend on the environment.

    Returns:
        The middleware list to use with ``override_settings``.
    """
    return [m for m in settings.MIDDLEWARE if m != _CSP_MIDDLEWARE] + [_CSP_MIDDLEWARE]


def parse_csp_header(value: str) -> dict[str, list[str]]:
    """Parse a CSP header value into ``{directive: [sources]}``.

    Args:
        value: The raw header value, e.g. ``"default-src 'self'; img-src 'self' data:"``.

    Returns:
        The directives mapped to their source expressions, in header order.
    """
    directives: dict[str, list[str]] = {}
    for chunk in value.split(";"):
        parts = chunk.split()
        if parts:
            directives[parts[0]] = parts[1:]
    return directives


class RecommendedCspTests(DjangoTestCase):
    """The policy shipped in :mod:`testcanvas.csp` is strict and safe to share."""

    def test_scripts_are_same_origin_only(self) -> None:
        """``script-src`` allows only ``'self'`` (no inline scripts, no eval)."""
        self.assertEqual(recommended_csp()["script-src"], ["'self'"])

    def test_returns_a_new_dictionary_on_every_call(self) -> None:
        """Mutating one result never alters the next one."""
        first = recommended_csp()
        first["img-src"].append("https://cdn.example.com")
        first["extra-src"] = ["'self'"]
        second = recommended_csp()
        self.assertNotIn("https://cdn.example.com", second["img-src"])
        self.assertNotIn("extra-src", second)


class CspHeaderTests(DjangoTestCase):
    """Django's CSP middleware sends the recommended policy on core pages."""

    # Pages that render without fixtures: enough to check the HTTP header.
    _URL_NAMES = ("testcanvas:map_list", "testcanvas:collection_tree", "testcanvas:about")

    def setUp(self) -> None:
        """Log in a superuser so the ``@login_required`` pages answer 200."""
        user = get_user_model().objects.create_superuser("admin", "a@x.io", "pwd")
        self.client.force_login(user)

    def test_enforced_policy_header(self) -> None:
        """With ``SECURE_CSP`` the enforced header carries the recommended policy."""
        with override_settings(
            MIDDLEWARE=_middleware_with_csp(),
            SECURE_CSP=recommended_csp(),
            SECURE_CSP_REPORT_ONLY={},
        ):
            for url_name in self._URL_NAMES:
                with self.subTest(page=url_name):
                    response = self.client.get(reverse(url_name))
                    self.assertEqual(response.status_code, 200)
                    self.assertIn("Content-Security-Policy", response.headers)
                    self.assertNotIn("Content-Security-Policy-Report-Only", response.headers)
                    policy = parse_csp_header(response.headers["Content-Security-Policy"])
                    self.assertEqual(policy, recommended_csp())

    def test_enforced_policy_forbids_inline_scripts_and_eval(self) -> None:
        """The sent ``script-src`` never allows ``'unsafe-inline'`` or ``'unsafe-eval'``."""
        with override_settings(
            MIDDLEWARE=_middleware_with_csp(),
            SECURE_CSP=recommended_csp(),
            SECURE_CSP_REPORT_ONLY={},
        ):
            response = self.client.get(reverse("testcanvas:map_list"))
        policy = parse_csp_header(response.headers["Content-Security-Policy"])
        self.assertEqual(policy["script-src"], ["'self'"])
        self.assertNotIn("'unsafe-eval'", response.headers["Content-Security-Policy"])

    def test_report_only_policy_header(self) -> None:
        """With ``SECURE_CSP_REPORT_ONLY`` only the report-only header is sent."""
        with override_settings(
            MIDDLEWARE=_middleware_with_csp(),
            SECURE_CSP={},
            SECURE_CSP_REPORT_ONLY=recommended_csp(),
        ):
            response = self.client.get(reverse("testcanvas:map_list"))
        self.assertEqual(response.status_code, 200)
        self.assertNotIn("Content-Security-Policy", response.headers)
        policy = parse_csp_header(response.headers["Content-Security-Policy-Report-Only"])
        self.assertEqual(policy, recommended_csp())


