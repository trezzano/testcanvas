/* ==========================================================================
   TestCanvas · Map editor logic (Cytoscape graph + inspector + HTMX stories)
   Reads runtime config from the JSON island `#tc-map-editor-config`
   (rendered by the view with Django's `json_script`; CSP script-src 'self'):
       { graphData, description, saveUrl, userStoriesUrl, subflows, nodeUids,
         nodeStories, userStoryManageUrl, ctxMenuLabels,
         mapEditorUrl, cloneUrl, cloneConfirmMsg, highlightNodeId, readOnly }
   ========================================================================== */
(function () {
    'use strict';

    /**
     * Read the editor configuration from its JSON island.
     *
     * Falls back to a legacy `window.MAP_EDITOR_CONFIG` global (if a custom
     * template still defines it) and finally to an empty object.
     *
     * @returns {Object} The parsed configuration.
     */
    function readConfig() {
        const island = document.getElementById('tc-map-editor-config');
        if (island) {
            try {
                return JSON.parse(island.textContent);
            } catch (err) {
                console.error('Invalid map editor configuration', err);
            }
        }
        return window.MAP_EDITOR_CONFIG || {};
    }

    const CONFIG = readConfig();
    const GRAPH_DATA = CONFIG.graphData || { elements: [] };
    const SAVE_URL = CONFIG.saveUrl;
    // Base URL with a placeholder swapped at runtime for the selected node id (HTMX request).
    const USER_STORIES_URL = CONFIG.userStoriesUrl;

    // In-memory rich-text description (HTML). Persisted alongside the graph on Save.
    let mapDescription = CONFIG.description || '';

    const NODE_DEFAULT_COLOR = '#2563eb';
    const EDGE_DEFAULT_COLOR = '#94a3b8';
    // Sub-flow reference nodes get a fixed look (shape/colour are NOT user-editable).
    const SUBFLOW_COLOR = '#7c3aed';
    // Maps that can be referenced as a sub-flow (injected by the template).
    const SUBFLOWS = CONFIG.subflows || [];
    // URL of the map editor with a placeholder pk (0) to build sub-flow links.
    const MAP_EDITOR_URL = CONFIG.mapEditorUrl || '';

    // Node shape presets. Each key maps to the Cytoscape shape used for rendering and,
    // for the semantic presets (Start/End/Condition), the colour that goes with it.
    // `color: null` means "keep whatever colour the node already has".
    const SHAPE_PRESETS = {
        start:     { cyShape: 'round-rectangle', color: '#10b981' }, // green box
        end:       { cyShape: 'round-rectangle', color: '#f59e0b' }, // orange box
        condition: { cyShape: 'diamond',         color: '#facc15' }, // yellow diamond
        squared:   { cyShape: 'round-rectangle', color: null }       // plain square, keep colour
    };

    // Translate a stored node `shape` key into the concrete Cytoscape shape name.
    // Falls back to 'round-rectangle' so new/untagged nodes render as rectangles by default.
    function cyShapeFor(shapeKey) {
        const preset = SHAPE_PRESETS[shapeKey];
        return preset ? preset.cyShape : 'round-rectangle';
    }

    // Palette shared by nodes and edges.
    const SWATCH_PALETTE = [
        '#2563eb', '#10b981', '#ef4444', '#f59e0b',
        '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16',
        '#0ea5e9', '#f97316', '#14b8a6', '#a855f7',
        '#1e293b', '#64748b', '#cbd5e1', '#ffffff'
    ];

    function getCsrfToken() {
        const el = document.querySelector('[name=csrfmiddlewaretoken]');
        return el ? el.value : '';
    }

    // Normalise stored NetworkX/Cytoscape data into an elements array for Cytoscape.
    function buildElements(data) {
        if (!data || !data.elements) return [];
        const els = data.elements;
        if (Array.isArray(els)) return els;
        return [].concat(els.nodes || [], els.edges || []);
    }

    let nodeCounter = 0;

    // Decide the initial layout: if the stored nodes already carry positions we must
    // honour them with the 'preset' layout, otherwise we auto-orient the graph
    // top-down (see `runAutoLayout` below) once Cytoscape is ready.
    function hasSavedPositions(data) {
        if (!data || !data.elements) return false;
        const els = data.elements;
        const nodes = Array.isArray(els)
            ? els.filter(e => !(e.data && e.data.source))
            : (els.nodes || []);
        return nodes.length > 0 && nodes.every(
            n => n.position && typeof n.position.x === 'number' && typeof n.position.y === 'number'
        );
    }
    const HAS_SAVED_POSITIONS = hasSavedPositions(GRAPH_DATA);
    // 'preset' keeps stored coordinates; 'grid' is only a placeholder that is
    // immediately replaced by the top-down auto layout for brand-new graphs.
    const INITIAL_LAYOUT = HAS_SAVED_POSITIONS ? 'preset' : 'grid';

    // Calculate text color (black or white) based on background luminosity for optimal contrast.
    // Uses the relative luminance formula (WCAG). If luminosity > 0.5, background is light
    // (return black text); otherwise return white text.
    function getContrastTextColor(hexColor) {
        if (!hexColor) return '#ffffff';
        const r = parseInt(hexColor.slice(1, 3), 16);
        const g = parseInt(hexColor.slice(3, 5), 16);
        const b = parseInt(hexColor.slice(5, 7), 16);
        const luminosity = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
        return luminosity > 0.5 ? '#000000' : '#ffffff';
    }

    const cy = cytoscape({
        container: document.getElementById('cy'),
        elements: buildElements(GRAPH_DATA),
        style: [
            {
                selector: 'node',
                style: {
                    'background-color': ele => ele.data('color') || NODE_DEFAULT_COLOR,
                    'shape': ele => cyShapeFor(ele.data('shape')),
                    'label': 'data(name)',
                    'color': ele => getContrastTextColor(ele.data('color') || NODE_DEFAULT_COLOR),
                    'text-valign': 'center',
                    'text-halign': 'center',
                    'font-size': '11px',
                    // Rectangular presets get a wider box; everything else stays 60×60.
                    'width': ele => (ele.data('shape') === 'start' || ele.data('shape') === 'end') ? 85 : 60,
                    'height': ele => (ele.data('shape') === 'start' || ele.data('shape') === 'end') ? 45 : 60,
                    'text-wrap': 'wrap',
                    'text-max-width': '55px'
                }
            },
            {
                selector: 'node:selected',
                style: { 'border-width': 3, 'border-color': '#b45309' }
            },
            {
                // Fixed presentation for sub-flow reference nodes. It comes after
                // the generic 'node' rule so it overrides shape/colour/size,
                // making these nodes visually distinct and non-styleable.
                selector: 'node[node_type = "SUBFLOW"]',
                style: {
                    'shape': 'round-rectangle',
                    'background-color': SUBFLOW_COLOR,
                    'border-width': 2,
                    'border-color': '#4c1d95',
                    'border-style': 'double',
                    'width': 95,
                    'height': 50
                }
            },
            {
                selector: 'edge',
                style: {
                    'width': ele => ele.data('width') || 2,
                    'line-color': ele => ele.data('color') || EDGE_DEFAULT_COLOR,
                    'target-arrow-color': ele => ele.data('color') || EDGE_DEFAULT_COLOR,
                    'source-arrow-color': ele => ele.data('color') || EDGE_DEFAULT_COLOR,
                    'target-arrow-shape': 'triangle',
                    'source-arrow-shape': 'none',
                    'curve-style': 'bezier',
                    'label': 'data(label)',
                    'font-size': '10px',
                    'color': '#475569'
                }
            },
            { selector: 'edge[direction="backward"]', style: { 'target-arrow-shape': 'none', 'source-arrow-shape': 'triangle' } },
            { selector: 'edge[direction="both"]',     style: { 'target-arrow-shape': 'triangle', 'source-arrow-shape': 'triangle' } },
            { selector: 'edge[direction="none"]',      style: { 'target-arrow-shape': 'none', 'source-arrow-shape': 'none' } },
            {
                selector: 'edge:selected',
                style: { 'line-color': '#f59e0b', 'target-arrow-color': '#f59e0b', 'source-arrow-color': '#f59e0b' }
            },
            // Transient UID-highlight style, centralised in cytoscape_highlight.js
            // so the editor and the traceability graph look identical. It is a
            // runtime-only class (never part of graph_data) and is kept LAST so it
            // wins over the type / sub-flow rules on specificity ties.
            TestCanvasGraph.HIGHLIGHT_STYLE
        ],
        // `fit: false` prevents Cytoscape from auto-zooming the initial layout.
        // A bare 'fit' would blow a single (small) node up to fill the whole
        // viewport; we always apply the zoom-capped `smartFit` on ready instead.
        layout: { name: INITIAL_LAYOUT, animate: false, fit: false }
    });

    // Keep the counter ahead of any existing numeric node id.
    cy.nodes().forEach(n => {
        const num = parseInt(n.id().replace(/\D/g, ''), 10);
        if (!isNaN(num) && num >= nodeCounter) nodeCounter = num + 1;
    });

    /* ===================== AUTOMATIC LAYOUT ===================== */
    // Cap the zoom applied by "fit to screen". `cy.fit()` scales the graph until
    // it fills the viewport, which makes a handful of nodes look enormous. We fit
    // first, then, if the resulting zoom went past this ceiling, clamp it back and
    // re-center so small graphs keep a natural, readable node size.
    // Tune this value to taste: 1.0 = real size (no magnification); lower values
    // (e.g. 0.75) keep nodes smaller, higher values allow more zoom-in.
    const MAX_FIT_ZOOM = 1.4;

    // Fit the whole graph into the viewport without over-zooming small graphs.
    function smartFit(padding) {
        const pad = typeof padding === 'number' ? padding : 30;
        cy.fit(cy.elements(), pad);
        if (cy.zoom() > MAX_FIT_ZOOM) {
            cy.zoom(MAX_FIT_ZOOM);
            cy.center(cy.elements());
        }
    }

    // Pick the nodes that should sit at the top (or left) of the hierarchy. We
    // prefer the semantic "start" shape; if the user has not tagged any node we
    // fall back to the graph sources (nodes with no incoming edge).
    function getRootNodes() {
        let roots = cy.nodes().filter(n => n.data('shape') === 'start');
        if (roots.length === 0) roots = cy.nodes().filter(n => n.indegree(false) === 0);
        return roots;
    }

    // Auto-orient the whole graph with a directed breadth-first (hierarchical)
    // layout. `orientation` is 'td' (top-down, the standard default) or 'lr'
    // (left-right). Start nodes end up on top/left and end nodes at the
    // bottom/right, following the edge direction.
    function runAutoLayout(orientation) {
        const roots = getRootNodes();
        const options = {
            name: 'breadthfirst',
            directed: true,
            padding: 30,
            spacingFactor: 1.3,
            // Do not let the layout fit on its own: it would over-zoom small
            // graphs. We fit ourselves via `smartFit` once the layout settles.
            fit: false,
            animate: true,
            animationDuration: 350
        };
        if (roots.length) options.roots = roots;
        // 'breadthfirst' lays out top-down by default; swap x/y to get left-right.
        if (orientation === 'lr') {
            options.transform = (node, pos) => ({ x: pos.y, y: pos.x });
        }
        const layout = cy.layout(options);
        // Apply the zoom-capped fit only after the animated layout has finished.
        layout.one('layoutstop', () => smartFit(30));
        layout.run();
    }

    // Brand-new graphs (no stored coordinates) get the standard top-down layout.
    // Graphs that already carry positions keep them, but we still apply the
    // zoom-capped `smartFit` so a single/small node is never blown up to fill
    // the whole viewport.
    if (!HAS_SAVED_POSITIONS && cy.nodes().length) {
        runAutoLayout('td');
    } else if (cy.nodes().length) {
        smartFit(30);
    }

    // Transiently highlight the node requested through a UID deep-link (see
    // `dynamic_show_by_uid`). Delegated to the shared helper so the look and
    // behaviour match the traceability graph; it is a safe no-op when no
    // highlight id is provided or the node is not in this graph.
    TestCanvasGraph.highlightNode(cy, CONFIG.highlightNodeId);

    // Read-only mode (user without write access on the flow's collection):
    // nodes cannot be dragged and every inspector input is locked. The server
    // rejects any save anyway; this only keeps the UI consistent.
    const READ_ONLY = CONFIG.readOnly === true;
    if (READ_ONLY) {
        cy.autoungrabify(true);
        document
            .querySelectorAll('#tab-props input, #tab-props textarea, #tab-props select, #tab-props button')
            .forEach(el => {
                // Copy-to-clipboard stays usable: it does not modify anything.
                if (el.id !== 'btn-copy-uid') {
                    el.disabled = true;
                }
            });
    }

    // Toolbar buttons: re-run the automatic layout on demand.
    document.getElementById('btn-layout-td').addEventListener('click', () => runAutoLayout('td'));
    document.getElementById('btn-layout-lr').addEventListener('click', () => runAutoLayout('lr'));
    // Fit the whole graph into the visible viewport (resize to screen).
    document.getElementById('btn-fit').addEventListener('click', () => smartFit(30));

    function setStatus(msg, isError) {
        const s = document.getElementById('status');
        s.textContent = msg;
        s.style.color = isError ? '#b91c1c' : '#166534';
    }

    /* ===================== SIDEBAR / INSPECTOR ===================== */
    const sidebar = document.getElementById('map-sidebar');
    const editorBody = document.getElementById('editor-body');
    const sidebarEmpty = document.getElementById('sidebar-empty');
    const nodeProps = document.getElementById('node-props');
    const edgeProps = document.getElementById('edge-props');
    // Read-only field that displays the selected node's unique Cytoscape id.
    const nodeIdInput = document.getElementById('node-id');
    // Read-only field showing the node's compact, globally unique id (uid).
    const nodeUidInput = document.getElementById('node-uid');
    // Button that copies the node uid to the clipboard.
    const copyUidButton = document.getElementById('btn-copy-uid');
    const nodeNameInput = document.getElementById('node-name');
    const nodeDescriptionInput = document.getElementById('node-description');
    const edgeLabelInput = document.getElementById('edge-label');
    const edgeWidthInput = document.getElementById('edge-width');
    const edgeWidthVal = document.getElementById('edge-width-val');
    const edgeDirGroup = document.getElementById('edge-dir');
    const nodeShapeGroup = document.getElementById('node-shape');
    // Node-type controls (pure vs. sub-flow reference).
    const nodeTypeGroup = document.getElementById('node-type');
    const nodeSubflowField = document.getElementById('node-subflow-field');
    const nodeSubflowSelect = document.getElementById('node-subflow');
    const nodeStyleFields = document.getElementById('node-style-fields');
    const nodeSubflowOpen = document.getElementById('node-subflow-open');
    // "User Story" tab button, hidden while a sub-flow node is selected.
    const storiesTabButton = document.getElementById('tab-btn-stories');

    let selectedEl = null;

    // Highlight the active shape button that matches the node's current shape.
    function highlightShape(shapeKey) {
        nodeShapeGroup.querySelectorAll('button').forEach(b => {
            b.classList.toggle('active', b.dataset.shape === shapeKey);
        });
    }

    // Apply a shape preset to the selected node (sets the shape) and refresh the inspector highlighting.
    function applyShape(shapeKey) {
        if (!selectedEl || !selectedEl.isNode()) return;
        selectedEl.data('shape', shapeKey);
        highlightShape(shapeKey);
    }

    nodeShapeGroup.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => applyShape(btn.dataset.shape));
    });

    /* ===================== NODE TYPE (pure vs. sub-flow) ===================== */
    // Populate the sub-flow dropdown once with the maps offered by the backend.
    function buildSubflowOptions() {
        nodeSubflowSelect.innerHTML = '';
        const placeholder = document.createElement('option');
        placeholder.value = '';
        placeholder.textContent = '— Seleziona un flusso —';
        nodeSubflowSelect.appendChild(placeholder);
        SUBFLOWS.forEach(sf => {
            const opt = document.createElement('option');
            opt.value = String(sf.id);
            opt.textContent = sf.name;
            nodeSubflowSelect.appendChild(opt);
        });
    }
    buildSubflowOptions();

    // Show or hide the "User Story" tab button. Sub-flow nodes have no stories,
    // so the whole tab is hidden; if it was active we fall back to "Proprietà".
    function setStoriesTabVisible(visible) {
        if (!storiesTabButton) return;
        storiesTabButton.style.display = visible ? '' : 'none';
        if (!visible && activeTab === 'stories') activateTab('props');
    }

    // Point the "open sub-flow" link at the referenced map and toggle it.
    function updateSubflowLink(subFlowId) {
        if (!nodeSubflowOpen) return;
        if (subFlowId && MAP_EDITOR_URL) {
            nodeSubflowOpen.href = MAP_EDITOR_URL.replace(/\/0\/?$/, '/' + subFlowId + '/');
            nodeSubflowOpen.style.display = 'inline-block';
        } else {
            nodeSubflowOpen.style.display = 'none';
        }
    }

    // Reflect the node type in the inspector: toggle the buttons and show/hide
    // the sub-flow dropdown and the (pure-only) shape/colour fields.
    function reflectNodeType(nodeType) {
        const isSub = nodeType === 'SUBFLOW';
        nodeTypeGroup.querySelectorAll('button').forEach(b => {
            b.classList.toggle('active', b.dataset.type === (isSub ? 'SUBFLOW' : 'PURE'));
        });
        nodeSubflowField.style.display = isSub ? 'block' : 'none';
        nodeStyleFields.style.display = isSub ? 'none' : 'block';
        // Sub-flow nodes own no User Stories: hide the tab entirely.
        setStoriesTabVisible(!isSub);
        if (!isSub) updateSubflowLink(null);
    }

    // Switch the selected node between PURE and SUBFLOW. A SUBFLOW node loses its
    // custom shape/colour (a fixed style takes over) and gains a sub_flow ref.
    function applyNodeType(nodeType) {
        if (!selectedEl || !selectedEl.isNode()) return;
        if (nodeType === 'SUBFLOW') {
            selectedEl.data('node_type', 'SUBFLOW');
            selectedEl.removeData('shape');
            selectedEl.removeData('color');
            const current = selectedEl.data('sub_flow');
            nodeSubflowSelect.value = current ? String(current) : '';
            reflectNodeType('SUBFLOW');
            updateSubflowLink(current || null);
        } else {
            selectedEl.data('node_type', 'PURE');
            selectedEl.removeData('sub_flow');
            reflectNodeType('PURE');
        }
        // The node nature changed: re-evaluate whether it can be cloned.
        updateCloneButtonState();
    }
    nodeTypeGroup.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => applyNodeType(btn.dataset.type));
    });
    nodeSubflowSelect.addEventListener('change', () => {
        if (!selectedEl || !selectedEl.isNode()) return;
        const val = nodeSubflowSelect.value;
        if (val) selectedEl.data('sub_flow', val);
        else selectedEl.removeData('sub_flow');
        updateSubflowLink(val || null);
    });

    // Copy the currently displayed uid to the clipboard. Falls back to a
    // legacy execCommand copy when the async Clipboard API is unavailable
    // (e.g. non-secure contexts).
    if (copyUidButton) {
        copyUidButton.addEventListener('click', async () => {
            const value = (nodeUidInput && nodeUidInput.value) || '';
            // Ignore the placeholder shown for not-yet-saved nodes.
            if (!value || value.startsWith('(')) {
                setStatus('No UUID to copy yet (save the node first).', true);
                return;
            }
            try {
                if (navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(value);
                } else {
                    nodeUidInput.select();
                    document.execCommand('copy');
                    nodeUidInput.setSelectionRange(0, 0);
                    nodeUidInput.blur();
                }
                setStatus('Node UUID copied ✔', false);
            } catch (err) {
                setStatus('Could not copy the UUID: ' + err, true);
            }
        });
    }

    // --- Copy flow UID to clipboard ---
    const copyFlowUidButton = document.getElementById('btn-copy-flow-uid');
    const mapFlowUidEl = document.getElementById('map-flow-uid');
    if (copyFlowUidButton && mapFlowUidEl) {
        copyFlowUidButton.addEventListener('click', async () => {
            const value = mapFlowUidEl.textContent.trim();
            if (!value) return;
            try {
                if (navigator.clipboard && window.isSecureContext) {
                    await navigator.clipboard.writeText(value);
                } else {
                    // Fallback: select the text inside the <code> element.
                    const range = document.createRange();
                    range.selectNodeContents(mapFlowUidEl);
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(range);
                    document.execCommand('copy');
                    sel.removeAllRanges();
                }
                const orig = copyFlowUidButton.textContent;
                copyFlowUidButton.textContent = '✔';
                setTimeout(() => { copyFlowUidButton.textContent = orig; }, 1500);
            } catch (err) {
                setStatus('Could not copy the Flow UID: ' + err, true);
            }
        });
    }

    function showInspectorFor(el) {
        selectedEl = el;
        if (!el) {
            sidebarEmpty.style.display = 'block';
            nodeProps.style.display = 'none';
            edgeProps.style.display = 'none';
            setStoriesTabVisible(true);
            return;
        }
        sidebarEmpty.style.display = 'none';
        if (el.isNode()) {
            nodeProps.style.display = 'block';
            edgeProps.style.display = 'none';
            // Show the unique node id (read-only) so the user can identify the node.
            if (nodeIdInput) nodeIdInput.value = el.id();
            // Show the compact global uid (read-only). It only exists for
            // nodes already persisted server-side; new unsaved nodes show a hint.
            if (nodeUidInput) {
                const uids = CONFIG.nodeUids || {};
                nodeUidInput.value = uids[el.id()] || '(saved after next save)';
            }
            nodeNameInput.value = el.data('name') || '';
            nodeDescriptionInput.value = el.data('description') || '';
            highlightShape(el.data('shape') || '');
            // Reflect the node nature and the referenced sub-flow (if any).
            const nodeType = el.data('node_type') || 'PURE';
            reflectNodeType(nodeType);
            const subFlowId = el.data('sub_flow') || '';
            nodeSubflowSelect.value = subFlowId ? String(subFlowId) : '';
            if (nodeType === 'SUBFLOW') updateSubflowLink(subFlowId || null);
        } else {
            nodeProps.style.display = 'none';
            edgeProps.style.display = 'block';
            setStoriesTabVisible(true);
            edgeLabelInput.value = el.data('label') || '';
            const w = el.data('width') || 2;
            edgeWidthInput.value = w;
            edgeWidthVal.textContent = `${w} px`;
            const dir = el.data('direction') || 'forward';
            edgeDirGroup.querySelectorAll('button').forEach(b => {
                b.classList.toggle('active', b.dataset.dir === dir);
            });
        }
    }

    // Sync the inspector with the Cytoscape selection.
    function syncInspector() {
        const sel = cy.$(':selected');
        showInspectorFor(sel.length === 1 ? sel[0] : null);
        // Keep the User Story tab aligned with the current node selection.
        refreshStoriesTab();
        // Enable/disable the "Clone node" operation for the new selection.
        updateCloneButtonState();
    }
    cy.on('select', 'node, edge', syncInspector);
    cy.on('unselect', 'node, edge', syncInspector);

    /* ===================== Node context menu (right click) ===================== */
    // Right-clicking a node opens a small action menu. Its main purpose is a
    // direct jump to the node's User Story page; the story page is keyed by
    // FlowNode pk, so we rely on the server-provided `nodeStories` mapping
    // (local_graph_id -> {pk, count}). Unsaved nodes have no FlowNode yet.
    const ctxMenu = document.getElementById('node-context-menu');
    const NODE_STORIES = CONFIG.nodeStories || {};
    const STORY_MANAGE_URL = CONFIG.userStoryManageUrl || '';
    const CTX_LABELS = Object.assign({
        openStories: 'Open User Stories (%(count)s)',
        openStoriesNewTab: 'Open User Stories in a new tab',
        noStories: 'No User Stories',
        saveFirst: 'Save the map first',
        showInSidebar: 'Show in sidebar',
    }, CONFIG.ctxMenuLabels || {});

    /** Hide the node context menu. */
    function hideCtxMenu() {
        if (ctxMenu) ctxMenu.classList.remove('show');
    }

    /**
     * Append an item to the context menu.
     *
     * @param {string} label Visible text (set via textContent, never as HTML).
     * @param {Function} onClick Action run when the item is clicked.
     * @param {boolean} [disabled=false] Render the item greyed out and inert.
     */
    function addCtxItem(label, onClick, disabled = false) {
        const li = document.createElement('li');
        const a = document.createElement('a');
        a.className = 'dropdown-item' + (disabled ? ' disabled' : '');
        a.href = '#';
        a.textContent = label;
        a.addEventListener('click', (e) => {
            e.preventDefault();
            hideCtxMenu();
            if (!disabled) onClick();
        });
        li.appendChild(a);
        ctxMenu.appendChild(li);
    }

    if (ctxMenu) {
        cy.on('cxttap', 'node', (evt) => {
            const node = evt.target;
            const info = NODE_STORIES[node.id()];  // undefined for unsaved nodes
            ctxMenu.innerHTML = '';

            if (info && info.count > 0) {
                // Swap only the placeholder pk segment ("/0/") of the reversed URL.
                const url = STORY_MANAGE_URL.replace('/0/', '/' + info.pk + '/');
                addCtxItem(
                    '📖 ' + CTX_LABELS.openStories.replace('%(count)s', info.count),
                    () => { window.location.href = url; },
                );
                addCtxItem('↗ ' + CTX_LABELS.openStoriesNewTab,
                    () => window.open(url, '_blank', 'noopener'));
            } else {
                addCtxItem(info ? CTX_LABELS.noStories : CTX_LABELS.saveFirst, () => {}, true);
            }
            addCtxItem(CTX_LABELS.showInSidebar, () => {
                cy.$(':selected').unselect();
                node.select();
                activateTab('stories');
            });

            // Position at the pointer (viewport coordinates, menu is position:fixed).
            const e = evt.originalEvent;
            ctxMenu.style.left = e.clientX + 'px';
            ctxMenu.style.top = e.clientY + 'px';
            ctxMenu.classList.add('show');
        });

        // Close the menu on any other interaction with the canvas or page.
        cy.on('tap pan zoom', hideCtxMenu);
        document.addEventListener('click', (e) => {
            if (!ctxMenu.contains(e.target)) hideCtxMenu();
        });
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideCtxMenu(); });
        // Suppress the browser's native context menu over the graph canvas.
        document.getElementById('cy').addEventListener('contextmenu', (e) => e.preventDefault());
    }

    // Inspector input handlers.
    nodeNameInput.addEventListener('input', () => {
        if (selectedEl && selectedEl.isNode()) selectedEl.data('name', nodeNameInput.value);
    });
    nodeDescriptionInput.addEventListener('input', () => {
        if (selectedEl && selectedEl.isNode()) selectedEl.data('description', nodeDescriptionInput.value);
    });
    edgeLabelInput.addEventListener('input', () => {
        if (selectedEl && selectedEl.isEdge()) selectedEl.data('label', edgeLabelInput.value);
    });
    edgeWidthInput.addEventListener('input', () => {
        const w = parseInt(edgeWidthInput.value, 10);
        edgeWidthVal.textContent = `${w} px`;
        if (selectedEl && selectedEl.isEdge()) selectedEl.data('width', w);
    });
    edgeDirGroup.querySelectorAll('button').forEach(btn => {
        btn.addEventListener('click', () => {
            if (!selectedEl || !selectedEl.isEdge()) return;
            selectedEl.data('direction', btn.dataset.dir);
            edgeDirGroup.querySelectorAll('button').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
        });
    });

    // Toggle / collapse sidebar.
    function setSidebarOpen(open) {
        sidebar.classList.toggle('collapsed', !open);
        editorBody.classList.toggle('sidebar-hidden', !open);
        setTimeout(() => cy.resize(), 260);
    }
    document.getElementById('btn-toggle-sidebar').addEventListener('click', () => {
        setSidebarOpen(sidebar.classList.contains('collapsed'));
    });
    document.getElementById('sidebar-reopen').addEventListener('click', () => setSidebarOpen(true));

    /* ---- Right sidebar (operations) toggle ---- */
    // The Operations button and its reopen tab control only the fixed right sidebar.
    const opsSidebar = document.getElementById('ops-sidebar');
    function setOpsSidebarOpen(open) {
        if (!opsSidebar) return;
        opsSidebar.classList.toggle('collapsed', !open);
        editorBody.classList.toggle('ops-hidden', !open);
        setTimeout(() => cy.resize(), 260);
    }
    const btnToggleOps = document.getElementById('btn-toggle-ops');
    if (btnToggleOps) {
        btnToggleOps.addEventListener('click', () =>
            setOpsSidebarOpen(opsSidebar.classList.contains('collapsed')));
    }
    const opsReopen = document.getElementById('ops-sidebar-reopen');
    if (opsReopen) opsReopen.addEventListener('click', () => setOpsSidebarOpen(true));

    /* ---- Left sidebar resizing ----
       Mirrors the traceability detail-sidebar behavior: drag the inner edge,
       disable the width transition while dragging and clamp to a sensible range.
       The width is written to the `--sb-width` CSS variable (NOT an inline
       `width`) so `.map-sidebar.collapsed { width: 0 }` still wins and the
       collapse/expand button keeps working after a manual resize. */
    function initSidebarResize(options) {
        const sidebarEl = options.sidebar;
        const handleEl = options.handle;
        if (!sidebarEl || !handleEl) return;

        let startX = 0;
        let startWidth = 0;

        const minWidth = 220;
        const maxWidth = () => Math.floor(window.innerWidth * 0.85);

        const onResizeMove = (event) => {
            const pointerX = event.touches ? event.touches[0].clientX : event.clientX;
            const delta = pointerX - startX;
            const newWidth = Math.min(maxWidth(), Math.max(minWidth, startWidth + delta));
            sidebarEl.style.setProperty('--sb-width', newWidth + 'px');
            cy.resize();
        };

        const onResizeEnd = () => {
            sidebarEl.classList.remove('is-resizing');
            handleEl.classList.remove('is-resizing');
            document.body.style.cursor = '';
            document.removeEventListener('mousemove', onResizeMove);
            document.removeEventListener('mouseup', onResizeEnd);
            document.removeEventListener('touchmove', onResizeMove);
            document.removeEventListener('touchend', onResizeEnd);
            cy.resize();
        };

        function startResize(pointerX) {
            if (sidebarEl.classList.contains('collapsed')) return;
            startX = pointerX;
            startWidth = sidebarEl.offsetWidth;
            sidebarEl.classList.add('is-resizing');
            handleEl.classList.add('is-resizing');
            // Keep the resize cursor while dragging over the graph/iframe area.
            document.body.style.cursor = 'ew-resize';
            document.addEventListener('mousemove', onResizeMove);
            document.addEventListener('mouseup', onResizeEnd);
            document.addEventListener('touchmove', onResizeMove, { passive: true });
            document.addEventListener('touchend', onResizeEnd);
        }

        handleEl.addEventListener('mousedown', (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            startResize(event.clientX);
        });

        handleEl.addEventListener('touchstart', (event) => {
            startResize(event.touches[0].clientX);
        }, { passive: true });
    }

    initSidebarResize({
        sidebar: sidebar,
        handle: document.getElementById('map-sidebar-resize'),
    });

    /* ===================== RICH-TEXT DESCRIPTION (Quill) ===================== */
    // Initialise Quill immediately so the editor is fully wired before the modal opens,
    // then keep `mapDescription` in sync so the Save handler can ship it.
    let descriptionEditor = null;
    const descriptionModal = document.getElementById('description-modal');

    function initDescriptionEditor() {
        if (descriptionEditor) return;
        if (typeof Quill === 'undefined') {
            console.error('Quill failed to load: the description editor is unavailable.');
            return;
        }
        descriptionEditor = new Quill('#description-editor', {
            theme: 'snow',
            placeholder: 'Describe this application flow…',
            modules: {
                toolbar: [
                    [{ header: [1, 2, 3, false] }],
                    ['bold', 'italic', 'underline', 'strike'],
                    [{ list: 'ordered' }, { list: 'bullet' }],
                    ['blockquote', 'code-block', 'link'],
                    ['clean']
                ]
            }
        });
        if (mapDescription) {
            descriptionEditor.clipboard.dangerouslyPasteHTML(mapDescription);
        }
        descriptionEditor.on('text-change', () => {
            mapDescription = descriptionEditor.getSemanticHTML();
        });
    }

    // Build the editor up-front (the modal is only display:none, Quill handles that fine).
    initDescriptionEditor();
    // In read-only mode the description can be read but not edited.
    if (CONFIG.readOnly === true && descriptionEditor) {
        descriptionEditor.disable();
    }

    if (descriptionModal) {
        // Recalculate layout and drop the cursor into the editor once the modal is visible.
        descriptionModal.addEventListener('shown.bs.modal', () => {
            if (descriptionEditor) descriptionEditor.focus();
        });
    }


    /* ===================== TAB: Proprietà / User Story (HTMX) ===================== */
    const tabButtons = document.querySelectorAll('.sidebar-tabs button');
    const tabPanels = {
        props: document.getElementById('tab-props'),
        stories: document.getElementById('tab-stories'),
    };
    const storiesContent = document.getElementById('stories-content');
    // "User Story" is the default tab on load (must match the `active` classes in maps_editor.html).
    let activeTab = 'stories';

    function activateTab(name) {
        activeTab = name;
        tabButtons.forEach(b => b.classList.toggle('active', b.dataset.tab === name));
        Object.entries(tabPanels).forEach(([key, panel]) => {
            panel.classList.toggle('active', key === name);
        });
        if (name === 'stories') refreshStoriesTab();
    }
    tabButtons.forEach(btn => btn.addEventListener('click', () => activateTab(btn.dataset.tab)));

    // Load the User Stories of the selected node into #stories-content via HTMX.
    function refreshStoriesTab() {
        if (activeTab !== 'stories') return;

        const sel = cy.$(':selected');
        const node = (sel.length === 1 && sel[0].isNode()) ? sel[0] : null;

        if (!node) {
            storiesContent.innerHTML =
                '<div class="sidebar-empty">Seleziona un nodo per vederne le User Story.</div>';
            return;
        }
        const url = USER_STORIES_URL.replace('__NODE_ID__', encodeURIComponent(node.id()));
        htmx.ajax('GET', url, { target: '#stories-content', swap: 'innerHTML' });
    }

    // --- Add node ---
    document.getElementById('btn-add-node').addEventListener('click', () => {
        const name = prompt('Node name:', 'New node');
        if (name === null) return;
        const id = 'n' + (nodeCounter++);
        const pan = cy.pan(), zoom = cy.zoom();
        cy.add({
            group: 'nodes',
            data: { id: id, name: name, description: '', color: NODE_DEFAULT_COLOR, shape: 'squared' },
            position: {
                x: (cy.width() / 2 - pan.x) / zoom,
                y: (cy.height() / 2 - pan.y) / zoom
            }
        });
    });

    // --- Add edge between two selected nodes ---
    document.getElementById('btn-add-edge').addEventListener('click', () => {
        const selected = cy.nodes(':selected');
        if (selected.length !== 2) {
            setStatus('Select exactly 2 nodes to link.', true);
            return;
        }
        const label = prompt('Edge label (optional):', '') || '';
        cy.add({
            group: 'edges',
            data: {
                id: 'e' + Date.now(),
                source: selected[0].id(),
                target: selected[1].id(),
                label: label,
                color: EDGE_DEFAULT_COLOR,
                width: 2,
                direction: 'forward'
            }
        });
        setStatus('Edge created.', false);
    });


    // --- Clone selected node ---
    // Cloning is delegated to the server (`clone_by_uid`), which duplicates the
    // FlowNode with its US/AC/TC chain, updates graph_data and redirects back to
    // the editor with the clone highlighted. The client only POSTs the node uid.
    const cloneNodeButton = document.getElementById('btn-clone-node');

    // Return the node uid of the single selected node if it can be cloned:
    // exactly one node, not a SUBFLOW reference, and already persisted
    // (unsaved nodes have no uid yet). Returns null otherwise.
    function getCloneableNodeUid() {
        const sel = cy.$(':selected');
        if (sel.length !== 1 || !sel[0].isNode()) return null;
        const node = sel[0];
        if ((node.data('node_type') || 'PURE') === 'SUBFLOW') return null;
        const uids = CONFIG.nodeUids || {};
        return uids[node.id()] || null;
    }

    // Reflect the clone eligibility of the current selection on the button.
    // The element is looked up here (not via the const above) because this
    // hoisted function may run from selection events before that const is set.
    function updateCloneButtonState() {
        const btn = document.getElementById('btn-clone-node');
        if (!btn) return;
        btn.disabled = !getCloneableNodeUid();
    }

    if (cloneNodeButton) {
        cloneNodeButton.addEventListener('click', () => {
            // Re-check at click time (defence in depth against stale state).
            const uid = getCloneableNodeUid();
            if (!uid || !CONFIG.cloneUrl) {
                setStatus('Select a single saved, non sub-flow node to clone.', true);
                return;
            }
            if (!confirm(CONFIG.cloneConfirmMsg || 'Clone this node?')) return;

            // Build and submit a regular POST form so the server redirect
            // reloads the editor with the cloned node highlighted.
            const form = document.createElement('form');
            form.method = 'post';
            form.action = CONFIG.cloneUrl;
            [['csrfmiddlewaretoken', getCsrfToken()], ['uid', uid]].forEach(([name, value]) => {
                const input = document.createElement('input');
                input.type = 'hidden';
                input.name = name;
                input.value = value;
                form.appendChild(input);
            });
            document.body.appendChild(form);
            // Reuse the shared full-page spinner (page-spinner.js): the POST
            // to clone_by_uid ends in a full page reload, like a normal link.
            if (window.PageSpinner) window.PageSpinner.show();
            form.submit();
        });
    }
    updateCloneButtonState();

    // --- Delete selected ---
    document.getElementById('btn-delete').addEventListener('click', () => {
        const sel = cy.$(':selected');
        if (sel.length === 0) {
            setStatus('Nothing selected.', true);
            return;
        }
        sel.remove();
        showInspectorFor(null);
    });

     // --- Save to backend ---
     document.getElementById('btn-save').addEventListener('click', async () => {
         setStatus('Saving…', false);
         const json = cy.json();
         const payload = {
             name: (document.getElementById('map-name').value || '').trim(),
             description: mapDescription,
             // Chosen collection (empty string = detach the map). Server-side the
             // value is validated and unknown ids fall back to "no collection".
             collection: (document.getElementById('map-collection').value || ''),
             elements: json.elements
         };
         try {
             const resp = await fetch(SAVE_URL, {
                 method: 'POST',
                 headers: {
                     'Content-Type': 'application/json',
                     'X-CSRFToken': getCsrfToken()
                 },
                 body: JSON.stringify(payload)
             });
             const result = await resp.json();
             if (result.ok) {
                 // Sync node colors from the server response (coverage calculation).
                 // The backend computes coverage colors (green = complete, yellow = incomplete)
                 // and returns them in graph_data. We must update each node in Cytoscape
                 // so the visual representation matches the server state.
                 if (result.graph_data && result.graph_data.elements && result.graph_data.elements.nodes) {
                     const serverNodes = result.graph_data.elements.nodes;
                     serverNodes.forEach(serverNode => {
                         const nodeId = serverNode.data.id;
                         const cyNode = cy.getElementById(nodeId);
                         if (cyNode.isNode()) {
                             // Apply the coverage color computed by the server.
                             if (serverNode.data.color) {
                                 cyNode.data('color', serverNode.data.color);
                             }
                         }
                     });
                 }
                 // Refresh the node uid mapping: nodes created since the page
                 // loaded only get a uid once saved. Without this, the
                 // "Node UUID" field and the "Clone node" button would stay
                 // stale until a full page reload.
                 if (result.node_uids) {
                     CONFIG.nodeUids = result.node_uids;
                     syncInspector();
                 }
                 setStatus('Saved ✔', false);
             } else {
                 setStatus('Error: ' + result.error, true);
             }
         } catch (err) {
             setStatus('Network error: ' + err, true);
         }
     });
})();

