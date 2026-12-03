// ==UserScript==
// @name         NotebookLM Catalog Sync to n8n
// @namespace    http://tampermonkey.net/
// @version      1.2.0
// @description  Ekstrak daftar notebook, collection, dan relasinya dari notebook.google.com
// @author       wikusuma
// @match        https://notebook.google.com/*
// @updateURL    https://raw.githubusercontent.com/wikusuma/tampermonkey/main/google-com/notebook/NotebookLM Catalog Sync to n8n.js
// @downloadURL  https://raw.githubusercontent.com/wikusuma/tampermonkey/main/google-com/notebook/NotebookLM Catalog Sync to n8n.js
// @grant        GM_xmlhttpRequest
// @connect      localhost
// @connect      127.0.0.1
// ==/UserScript==

(function () {
  'use strict';

  const WEBHOOK_URL = 'http://localhost:5678/webhook/notebooklm-sync';
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  async function autoScroll() {
    let lastHeight = 0;
    let attempts = 0;
    while (attempts < 25) {
      window.scrollTo(0, document.body.scrollHeight);
      await sleep(700);
      const newHeight = document.body.scrollHeight;
      if (newHeight === lastHeight) break;
      lastHeight = newHeight;
      attempts++;
    }
    window.scrollTo(0, 0);
  }

  // Helper mengklik tab navigasi atas (My notebooks / Collections)
  function clickNavTab(tabLabel) {
    const candidates = [...document.querySelectorAll('button, [role="tab"], a, span')];
    const target = candidates.find(
      (el) => el.innerText && el.innerText.trim().toLowerCase() === tabLabel.toLowerCase()
    );
    if (target) {
      target.click();
      return true;
    }
    return false;
  }

  // Helper kembali dari dalam halaman detail collection ke daftar My collections
  async function returnToCollectionsList() {
    // 1. Cek jika ada tombol back arrow di dalam UI collection (biasanya icon arrow_back)
    const backBtn = [...document.querySelectorAll('button, [role="button"]')]
      .find((el) => el.innerText && el.innerText.trim() === 'arrow_back');

    if (backBtn) {
      backBtn.click();
      await sleep(1000);
      if (document.body.innerText.includes('My collections')) return;
    }

    // 2. Fallback: klik langsung tab "Collections" di navigasi atas
    clickNavTab('Collections');
    await sleep(1200);
  }

  function scrapeVisibleNotebooks() {
    const rows = document.querySelectorAll('table tbody tr, [role="row"]');
    const results = [];
    const seenUrls = new Set();

    rows.forEach((row) => {
      const link = row.querySelector('a[href*="/notebook/"]');
      if (!link || seenUrls.has(link.href)) return;
      seenUrls.add(link.href);

      const cells = row.querySelectorAll('td, [role="cell"]');
      results.push({
        title: link.innerText.trim(),
        url: link.href,
        sources: cells[1]?.innerText.trim() || '',
        created: cells[2]?.innerText.trim() || ''
      });
    });

    return results;
  }

  function getCollectionRowsInfo() {
    const rows = [...document.querySelectorAll('table tbody tr, [role="row"]')];
    const list = [];

    rows.forEach((row) => {
      const cells = [...row.querySelectorAll('td, [role="cell"]')];
      if (cells.length < 3) return;

      const nameText = cells[1]?.innerText?.trim();
      const countText = cells[2]?.innerText?.trim() || '';

      if (nameText && nameText.toLowerCase() !== 'name' && countText.toLowerCase().includes('notebook')) {
        const countMatch = countText.match(/(\d+)/);
        list.push({
          name: nameText,
          expectedCount: countMatch ? parseInt(countMatch[1], 10) : 0
        });
      }
    });

    return list;
  }

  function sendToN8n(payload) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: WEBHOOK_URL,
        headers: { 'Content-Type': 'application/json' },
        data: JSON.stringify(payload),
        onload: (res) => {
          if (res.status >= 200 && res.status < 300) resolve(res);
          else reject(new Error(`HTTP ${res.status}: ${res.statusText}`));
        },
        onerror: () => reject(new Error('Gagal terhubung ke n8n lokal.'))
      });
    });
  }

  async function runCatalogSync(btn) {
    // Pastikan berada di halaman utama, bukan di dalam /notebook/...
    if (window.location.pathname.includes('/notebook/')) {
      alert('Jalankan Sync dari halaman beranda https://notebook.google.com/ (bukan dari dalam notebook).');
      return;
    }

    const originalText = btn.innerText;
    btn.disabled = true;
    btn.style.opacity = '0.7';

    try {
      // 1. Ambil semua notebook di tab "My notebooks"
      btn.innerText = '1/3 Membaca Notebooks...';
      clickNavTab('My notebooks');
      await sleep(1200);
      await autoScroll();
      const notebooks = scrapeVisibleNotebooks();

      // 2. Pindah ke tab "Collections"
      btn.innerText = '2/3 Membaca Collections...';
      clickNavTab('Collections');
      await sleep(1500);
      await autoScroll();

      const colMetaList = getCollectionRowsInfo();
      const collectionsData = [];

      for (let i = 0; i < colMetaList.length; i++) {
        const meta = colMetaList[i];
        btn.innerText = `2/3 Col (${i + 1}/${colMetaList.length}): ${meta.name}`;

        if (meta.expectedCount === 0) {
          collectionsData.push({
            name: meta.name,
            notebooks: []
          });
          continue;
        }

        // Pastikan daftar My collections tampil sebelum mencari baris target
        if (!document.body.innerText.includes('My collections')) {
          await returnToCollectionsList();
          await autoScroll();
        }

        const rows = [...document.querySelectorAll('table tbody tr, [role="row"]')];
        const targetRow = rows.find((r) => {
          const cells = r.querySelectorAll('td, [role="cell"]');
          return cells[1]?.innerText?.trim() === meta.name;
        });

        if (!targetRow) {
          console.warn(`[NotebookLM Sync] Baris collection tidak ditemukan: ${meta.name}`);
          continue;
        }

        const clickableCell = targetRow.querySelectorAll('td, [role="cell"]')[1] || targetRow;
        clickableCell.click();
        await sleep(1300);
        await autoScroll();

        const itemsInCol = scrapeVisibleNotebooks();
        collectionsData.push({
          name: meta.name,
          notebooks: itemsInCol
        });

        // Kembali ke daftar My collections tanpa window.history.back()
        await returnToCollectionsList();
      }

      // 3. Kirim payload ke n8n
      btn.innerText = '3/3 Mengirim ke n8n...';
      const payload = {
        extracted_at: new Date().toISOString(),
        notebooks,
        collections: collectionsData
      };

      await sendToN8n(payload);
      btn.innerText = `Selesai (${notebooks.length} NB, ${collectionsData.length} Col)`;
      console.log('[NotebookLM Sync] Sukses:', payload);
    } catch (error) {
      console.error('[NotebookLM Sync] Error:', error);
      btn.innerText = 'Gagal Sync (Cek Console)';
      alert(`NotebookLM Sync Error:\n${error.message}`);
    } finally {
      setTimeout(() => {
        btn.innerText = originalText;
        btn.disabled = false;
        btn.style.opacity = '1';
      }, 4000);
    }
  }

  function injectSyncButton() {
    if (document.getElementById('n8n-notebooklm-sync-btn')) return;

    const btn = document.createElement('button');
    btn.id = 'n8n-notebooklm-sync-btn';
    btn.innerText = 'Sync Catalog to n8n';
    Object.assign(btn.style, {
      position: 'fixed',
      bottom: '20px',
      right: '20px',
      zIndex: '99999',
      padding: '10px 16px',
      backgroundColor: '#1a73e8',
      color: '#ffffff',
      border: 'none',
      borderRadius: '8px',
      fontSize: '13px',
      fontWeight: '600',
      cursor: 'pointer',
      boxShadow: '0 4px 12px rgba(0,0,0,0.2)'
    });

    btn.addEventListener('click', () => runCatalogSync(btn));
    document.body.appendChild(btn);
  }

  window.addEventListener('load', () => setTimeout(injectSyncButton, 1500));
})();
