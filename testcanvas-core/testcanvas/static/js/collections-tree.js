/**
 * Collections tree page: highlight the row whose title was clicked.
 *
 * Only one row is selected at a time. Delegated on ``document`` so rows
 * swapped in by HTMX are covered too. Kept in a static file for CSP
 * compatibility (``script-src 'self'``).
 *
 * @module collections-tree
 */
(function () {
    'use strict';

    document.addEventListener('click', function (event) {
        var title = event.target && event.target.closest
            ? event.target.closest('.collection-row__title')
            : null;
        if (!title) {
            return;
        }
        document.querySelectorAll('.collection-row--selected').forEach(function (row) {
            row.classList.remove('collection-row--selected');
        });
        var row = title.closest('.collection-row');
        if (row) {
            row.classList.add('collection-row--selected');
        }
    });
})();

