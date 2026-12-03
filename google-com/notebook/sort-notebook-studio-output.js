// ==UserScript==
// @name         NotebookLM Studio Output Sorter (Seq + Title ASC)
// @namespace    http://tampermonkey.net/
// @version      1.0
// @description  Mengurutkan daftar output di panel Studio NotebookLM secara ascending berdasarkan nomor urut (seq) lalu judul.
// @author       wikusuma
// @match        https://notebook.google.com/*
// @updateURL    https://github.com/wikusuma/tampermonkey/tree/main/google-com/notebook/sort-notebook-studio-output.js
// @downloadURL  https://github.com/wikusuma/tampermonkey/tree/main/google-com/notebook/sort-notebook-studio-output.js
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    // Fungsi ekstraksi seq number dan judul bersih
    function parseItemName(text) {
        const cleanText = text.replace(/\s+/g, ' ').trim();
        // Mencocokkan pola angka di awal judul (contoh: "1.Judul", "2. Judul", "10 - Judul", "03_Judul")
        const match = cleanText.match(/^(\d+)[\.\-\_\s]+(.*)$/);
        if (match) {
            return {
                hasSeq: true,
                seq: parseInt(match[1], 10),
                title: match[2].trim().toLowerCase(),
                raw: cleanText.toLowerCase()
            };
        }
        return {
            hasSeq: false,
            seq: Infinity,
            title: cleanText.toLowerCase(),
            raw: cleanText.toLowerCase()
        };
    }

    // Komparator pengurutan: Seq ASC -> Title ASC
    function compareStudioItems(a, b) {
        if (a.hasSeq && b.hasSeq) {
            if (a.seq !== b.seq) return a.seq - b.seq;
            return a.title.localeCompare(b.title);
        }
        if (a.hasSeq && !b.hasSeq) return -1; // Yang punya nomor urut didahulukan
        if (!a.hasSeq && b.hasSeq) return 1;
        return a.title.localeCompare(b.title);
    }

    function sortStudioList() {
        // Mencari kontainer daftar artefak di panel Studio (berdasarkan struktur DOM Angular/Material NotebookLM)
        // Mencari elemen dengan tombol opsi titik tiga (more_vert) di sisi kanan panel Studio
        const studioHeaders = Array.from(document.querySelectorAll('h2, h3, div, span'))
            .filter(el => el.textContent.trim() === 'Studio');

        if (studioHeaders.length === 0) return;

        // Telusuri kontainer parent dari panel Studio
        let studioPanel = studioHeaders[0].closest('section, aside, [class*="studio"], [class*="panel"]') || studioHeaders[0].parentElement?.parentElement;
        if (!studioPanel) return;

        // Cari semua tombol "more_vert" di dalam panel Studio sebagai jangkar item daftar
        const moreButtons = Array.from(studioPanel.querySelectorAll('button'))
            .filter(btn => btn.textContent.includes('more_vert') || btn.getAttribute('aria-label')?.toLowerCase().includes('more'));

        if (moreButtons.length < 2) return;

        // Identifikasi elemen baris (row) dari setiap item
        const itemRows = moreButtons.map(btn => {
            // Naik beberapa level untuk mendapatkan kontainer satu baris penuh
            let row = btn.parentElement;
            while (row && row.parentElement && row.parentElement.children.length < 2) {
                row = row.parentElement;
            }
            return row;
        }).filter(Boolean);

        if (itemRows.length < 2) return;

        // Pastikan semua item berada dalam satu parent container yang sama
        const listContainer = itemRows[0].parentElement;
        const validRows = Array.from(listContainer.children).filter(child =>
            child.querySelector('button') && child.textContent.trim().length > 0
        );

        if (validRows.length < 2) return;

        // Ekstrak metadata tiap baris untuk pengurutan
        const mapped = validRows.map(el => {
            // Ambil teks judul utama (biasanya elemen teks pertama yang signifikan sebelum metadata "sources · 1m ago")
            const textLines = el.innerText.split('\n').map(t => t.trim()).filter(Boolean);
            // Filter ikon material seperti 'more_vert', 'play_arrow', 'progress_activity'
            const titleCandidate = textLines.find(line =>
                !['more_vert', 'play_arrow', 'progress_activity', 'auto_tab_group', 'videocam', 'tablet', 'flowchart', 'stacked_bar_chart', 'markdown', 'Unread'].includes(line)
            ) || '';

            return {
                element: el,
                meta: parseItemName(titleCandidate)
            };
        });

        // Cek apakah urutan saat ini sudah sesuai agar tidak memicu loop DOM mutation
        const sorted = [...mapped].sort((a, b) => compareStudioItems(a.meta, b.meta));
        const isAlreadySorted = mapped.every((item, idx) => item.element === sorted[idx].element);

        if (!isAlreadySorted) {
            // Terapkan urutan baru ke DOM
            sorted.forEach(item => listContainer.appendChild(item.element));
        }
    }

    // Tambahkan tombol manual "Sort ASC" di header Studio agar bisa dipicu kapan saja
    function injectSortButton() {
        const studioLabels = Array.from(document.querySelectorAll('*'))
            .filter(el => el.children.length === 0 && el.textContent.trim() === 'Studio');

        studioLabels.forEach(label => {
            const headerBar = label.parentElement;
            if (!headerBar || headerBar.querySelector('#tm-studio-sort-btn')) return;

            const btn = document.createElement('button');
            btn.id = 'tm-studio-sort-btn';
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
                e.stopPropagation();
                sortStudioList();
            });

            headerBar.appendChild(btn);
        });
    }

    // Pantau perubahan DOM saat item Studio selesai di-generate atau notebook dibuka
    let debounceTimer;
    const observer = new MutationObserver(() => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            injectSortButton();
            sortStudioList();
        }, 600);
    });

    observer.observe(document.body, {
        childList: true,
        subtree: true
    });
})();