// ==UserScript==
// @name         NotebookLM Studio Output Sorter (Seq + Title ASC)
// @namespace    http://tampermonkey.net/
// @version      1.2
// @description  Mengurutkan daftar output di panel Studio NotebookLM secara ascending berdasarkan seq no + titik + title.
// @author       wikusuma
// @match        https://notebook.google.com/*
// @updateURL    https://raw.githubusercontent.com/wikusuma/tampermonkey/main/google-com/notebook/sort-notebook-studio-output.js
// @downloadURL  https://raw.githubusercontent.com/wikusuma/tampermonkey/main/google-com/notebook/sort-notebook-studio-output.js
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    // Ekstraksi seq number ("8.Judul" -> seq: 8, title: "judul")
    function parseItemName(text) {
        const cleanText = text.replace(/\s+/g, ' ').trim();
        // Cocokkan angka di awal diikuti titik (opsional spasi setelah titik), contoh: "8.Panduan..." atau "1. fsd..."
        const match = cleanText.match(/^(\d+)\.\s*(.+)$/);
        if (match) {
            return {
                hasSeq: true,
                seq: parseInt(match[1], 10),
                title: match[2].trim().toLowerCase(),
                raw: cleanText
            };
        }
        return {
            hasSeq: false,
            seq: Infinity,
            title: cleanText.toLowerCase(),
            raw: cleanText
        };
    }

    // Komparator pengurutan: Seq ASC -> Title ASC
    function compareStudioItems(a, b) {
        if (a.hasSeq && b.hasSeq) {
            if (a.seq !== b.seq) return a.seq - b.seq;
            return a.title.localeCompare(b.title);
        }
        if (a.hasSeq && !b.hasSeq) return -1;
        if (!a.hasSeq && b.hasSeq) return 1;
        return a.title.localeCompare(b.title);
    }

    // Cari kontainer daftar output Studio secara akurat menggunakan pola "sources ·"
    function findStudioListContainer() {
        const metaNodes = Array.from(document.querySelectorAll('span, div, p'))
            .filter(el => el.children.length === 0 && /\d+\s+sources?\s*·/i.test(el.textContent));

        if (metaNodes.length < 2) return null;

        const getAncestors = (el) => {
            const list = [];
            let curr = el;
            while (curr && curr !== document.body) {
                list.push(curr);
                curr = curr.parentElement;
            }
            return list;
        };

        const ancestors1 = getAncestors(metaNodes[0]);
        const ancestors2 = new Set(getAncestors(metaNodes[1]));
        const listContainer = ancestors1.find(el => ancestors2.has(el));

        if (!listContainer) return null;

        const rows = Array.from(listContainer.children).filter(child =>
            /\d+\s+sources?\s*·/i.test(child.innerText)
        );

        return rows.length >= 2 ? { listContainer, rows } : null;
    }

    // Ekstrak judul bersih dari satu baris item Studio
    function extractRowTitle(rowEl) {
        const ignoreTokens = new Set([
            'more_vert', 'play_arrow', 'pause', 'progress_activity',
            'auto_tab_group', 'videocam', 'tablet', 'flowchart',
            'stacked_bar_chart', 'markdown', 'audio_spark', 'quiz', 'copy', 'Unread'
        ]);

        const lines = rowEl.innerText
            .split('\n')
            .map(l => l.trim())
            .filter(l => l && !ignoreTokens.has(l) && !/\d+\s+sources?\s*·/i.test(l));

        return lines[0] || '';
    }

    function sortStudioList() {
        const found = findStudioListContainer();
        if (!found) return;

        const { listContainer, rows } = found;

        const mapped = rows.map(el => {
            const titleText = extractRowTitle(el);
            return {
                element: el,
                meta: parseItemName(titleText)
            };
        });

        const sorted = [...mapped].sort((a, b) => compareStudioItems(a.meta, b.meta));
        const isAlreadySorted = mapped.every((item, idx) => item.element === sorted[idx].element);

        if (!isAlreadySorted) {
            sorted.forEach(item => listContainer.appendChild(item.element));
        }
    }

    // Sisipkan tombol Sort ASC di header Studio
    function injectSortButton() {
        const studioLabels = Array.from(document.querySelectorAll('*'))
            .filter(el => el.children.length === 0 && el.textContent.trim() === 'Studio');

        studioLabels.forEach(label => {
            const headerBar = label.parentElement;
            if (!headerBar || headerBar.querySelector('#tm-studio-sort-btn')) return;

            const btn = document.createElement('button');
            btn.id = 'tm-studio-sort-btn';
            btn.type = 'button';
            btn.textContent = '⇅ Sort ASC';
            btn.title = 'Urutkan Studio Output berdasarkan Seq No + Judul (ASC)';
            Object.assign(btn.style, {
                marginLeft: '8px',
                padding: '2px 8px',
                fontSize: '11px',
                fontWeight: '600',
                borderRadius: '12px',
                border: '1px solid #5f6368',
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer'
            });

            btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                sortStudioList();
            });

            headerBar.appendChild(btn);
        });
    }

    let debounceTimer;
    const observer = new MutationObserver(() => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            injectSortButton();
            sortStudioList();
        }, 500);
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });
})();