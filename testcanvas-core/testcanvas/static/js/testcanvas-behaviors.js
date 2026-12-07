/**
 * TestCanvas declarative behaviours (CSP-compatible).
 *
 * Replaces inline event handlers (``onclick=``, ``onsubmit=``,
 * ``onchange=``...) with ``data-*`` attributes, so every page works under a
 * Content Security Policy with ``script-src 'self'`` (no ``'unsafe-inline'``).
 *
 * Why event delegation: every listener is bound once on ``document``. This
 * makes the behaviours work for elements that HTMX swaps into the page later,
 * without any re-initialisation after ``htmx:afterSwap``.
 *
 * Public attribute contract (documented for plugin authors):
 *
 *   data-confirm="Message"          <form>   Ask for confirmation on submit;
 *                                             Cancel stops the submit.
 *   data-spinner                    <form>   Show the full-page spinner after
 *                                             a (confirmed) submit.
 *   data-autosubmit                 <select>/<input>
 *                                             Submit the parent form on change.
 *   data-clear-target="#selector"   any      Empty the target element on click.
 *   data-prevent-default            <a>/any  Cancel the default action on click.
 *
 * Load order: after HTMX and page-spinner.js (see base.html).
 *
 * @module testcanvas-behaviors
 */
(function () {
    'use strict';

    /**
     * Handle ``data-confirm`` and ``data-spinner`` on form submission.
     *
     * Runs in the capture phase so the cancellation happens before any other
     * submit listener (HTMX ``hx-post`` forms, plugin code) reacts.
     *
     * @param {SubmitEvent} event - The submit event.
     */
    function onSubmit(event) {
        var form = event.target;
        if (!(form instanceof HTMLFormElement)) return;

        if (form.hasAttribute('data-confirm')) {
            var message = form.getAttribute('data-confirm');
            // The message is plain text from an auto-escaped HTML attribute:
            // it is never evaluated as JavaScript.
            if (!window.confirm(message)) {
                event.preventDefault();
                event.stopImmediatePropagation();
                return;
            }
        }

        if (form.hasAttribute('data-spinner') && window.PageSpinner) {
            window.PageSpinner.show();
        }
    }

    /**
     * Handle ``data-autosubmit``: submit the parent form when a field changes.
     *
     * ``requestSubmit`` is preferred because it fires the ``submit`` event, so
     * ``data-confirm`` / ``data-spinner`` on the same form still apply.
     *
     * @param {Event} event - The change event.
     */
    function onChange(event) {
        var field = event.target;
        if (!field || !field.hasAttribute || !field.hasAttribute('data-autosubmit')) return;
        var form = field.form;
        if (!form) return;
        if (typeof form.requestSubmit === 'function') {
            form.requestSubmit();
        } else {
            form.submit();
        }
    }

    /**
     * Handle ``data-clear-target`` and ``data-prevent-default`` on click.
     *
     * @param {MouseEvent} event - The click event.
     */
    function onClick(event) {
        var origin = event.target;
        if (!origin || !origin.closest) return;

        var preventer = origin.closest('[data-prevent-default]');
        if (preventer) {
            event.preventDefault();
        }

        var clearer = origin.closest('[data-clear-target]');
        if (clearer) {
            var selector = clearer.getAttribute('data-clear-target');
            var target = selector ? document.querySelector(selector) : null;
            if (target) {
                // replaceChildren() empties the node without parsing any HTML.
                target.replaceChildren();
            }
        }
    }

    document.addEventListener('submit', onSubmit, true);
    document.addEventListener('change', onChange);
    document.addEventListener('click', onClick);
})();

