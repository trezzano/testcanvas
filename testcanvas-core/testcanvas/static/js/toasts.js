/**
 * Flash-message toasts: close on "×" click and auto-dismiss after a timeout.
 *
 * A short fade-out (via the "is-hiding" class) runs before removal so the
 * disappearance is not abrupt. Moved out of base.html so pages work under a
 * CSP without ``'unsafe-inline'`` in ``script-src``.
 *
 * Toasts are rendered server-side on full page loads only, so the elements
 * are bound once when the script runs (it is loaded at the end of <body>).
 *
 * @module toasts
 */
(function () {
    'use strict';

    var AUTO_DISMISS_MS = 4000;
    var FADE_MS = 300;

    /**
     * Fade out and remove a toast (idempotent).
     *
     * @param {HTMLElement} toast - The toast element to hide.
     */
    function hideToast(toast) {
        if (!toast || toast.classList.contains('is-hiding')) {
            return;
        }
        toast.classList.add('is-hiding');
        window.setTimeout(function () {
            toast.remove();
        }, FADE_MS);
    }

    document.querySelectorAll('.messages__toast').forEach(function (toast) {
        var closeBtn = toast.querySelector('.messages__close');
        if (closeBtn) {
            closeBtn.addEventListener('click', function () {
                hideToast(toast);
            });
        }
        window.setTimeout(function () {
            hideToast(toast);
        }, AUTO_DISMISS_MS);
    });
})();

