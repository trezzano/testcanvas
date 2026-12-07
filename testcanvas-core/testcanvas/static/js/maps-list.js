/**
 * Flows list page: DataTables enhancement of ``#maps-table``.
 *
 * Built-in search box, paging (30 rows) and column sorting; newest flows
 * first (Created column, desc). Translated labels are read from ``data-dt-*``
 * attributes rendered by the template, so no template value is interpolated
 * into JavaScript (CSP ``script-src 'self'``).
 *
 * Requires jQuery + DataTables 2.x loaded before this file.
 *
 * @module maps-list
 */
(function () {
    'use strict';

    /**
     * Initialise DataTables on the flows table, if present.
     */
    function init() {
        var tableEl = document.getElementById('maps-table');
        if (!tableEl || typeof window.DataTable !== 'function') {
            return;  // No flows yet (or DataTables missing): nothing to enhance.
        }
        var labels = tableEl.dataset;
        new window.DataTable(tableEl, {
            pageLength: 30,
            lengthMenu: [10, 30, 50, 100],
            order: [[2, 'desc']],
            columnDefs: [
                // Subflow actions hold buttons only: no sorting nor searching.
                {targets: 1, orderable: false, searchable: false}
            ],
            language: {
                search: labels.dtSearch,
                lengthMenu: labels.dtLengthMenu,
                info: labels.dtInfo,
                infoEmpty: labels.dtInfoEmpty,
                infoFiltered: labels.dtInfoFiltered,
                zeroRecords: labels.dtZeroRecords,
                emptyTable: labels.dtEmptyTable
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();

