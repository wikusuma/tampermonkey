// ==UserScript==
// @name         YouTube Theme Filter (Pareto Pick List)
// @namespace    http://tampermonkey.net/
// @version      1.1.1
// @description  Dropdown/Pick list tema YouTube terurut berdasarkan prinsip Pareto (frekuensi kemunculan terbanyak) + auto-select & hide watched.
// @author       wikusuma
// @match        https://www.youtube.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @run-at       document-idle
// @updateURL    https://raw.githubusercontent.com/wikusuma/tampermonkey/main/youtube-com/Theme-Filter/Theme-Filter.js
// @downloadURL  https://raw.githubusercontent.com/wikusuma/tampermonkey/main/youtube-com/Theme-Filter/Theme-Filter.js
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEYS = {
    themeStats: 'ytThemeParetoStats',     // { "music": 14, "science": 9, ... }
    lastSelected: 'ytLastSelectedTheme',  // tema terakhir yang dipilih dari dropdown
    hideWatched: 'ytHideWatched',
    autoApplyLast: 'ytAutoApplyLast',
    paretoTopN: 'ytParetoTopN'            // jumlah tema teratas yang disorot
  };

  const CONFIG = {
    selectId: 'yt-pareto-theme-select',
    styleId: 'yt-pareto-theme-style',
    hideWatched: GM_getValue(STORAGE_KEYS.hideWatched, true),
    autoApplyLast: GM_getValue(STORAGE_KEYS.autoApplyLast, false),
    paretoTopN: GM_getValue(STORAGE_KEYS.paretoTopN, 8),
    maxAttempts: 12,
    retryIntervalMs: 300
  };

  let themeStats = GM_getValue(STORAGE_KEYS.themeStats, {});
  let isSwitching = false;
  let hasAutoApplied = false;
  let lastRecordedSignature = '';
  let observerTimer = null;

  // --- MENU PENGATURAN TAMPERMONKEY ---
  GM_registerMenuCommand(`👁️ Sembunyikan Video Ditonton: ${CONFIG.hideWatched ? 'ON' : 'OFF'}`, () => {
    CONFIG.hideWatched = !CONFIG.hideWatched;
    GM_setValue(STORAGE_KEYS.hideWatched, CONFIG.hideWatched);
    location.reload();
  });

  GM_registerMenuCommand(`🔁 Auto-Pilih Tema Terakhir Saat Buka Home: ${CONFIG.autoApplyLast ? 'ON' : 'OFF'}`, () => {
    CONFIG.autoApplyLast = !CONFIG.autoApplyLast;
    GM_setValue(STORAGE_KEYS.autoApplyLast, CONFIG.autoApplyLast);
    location.reload();
  });

  GM_registerMenuCommand('📊 Atur Batas Top Pareto (default 8)', () => {
    const val = prompt('Berapa jumlah tema teratas (Top Pareto) yang ingin dipisahkan di grup atas?', String(CONFIG.paretoTopN));
    const num = parseInt(val, 10);
    if (!Number.isNaN(num) && num >= 1 && num <= 50) {
      CONFIG.paretoTopN = num;
      GM_setValue(STORAGE_KEYS.paretoTopN, num);
      renderDropdownOptions();
    }
  });

  GM_registerMenuCommand('🗑️ Reset Statistik Pareto Tema', () => {
    if (confirm('Hapus semua riwayat frekuensi tema dan mulai hitung ulang?')) {
      themeStats = {};
      GM_setValue(STORAGE_KEYS.themeStats, themeStats);
      lastRecordedSignature = '';
      scanAndRecordThemes();
      renderDropdownOptions();
    }
  });

  // --- 1. INJEKSI CSS ---
  function injectStyles() {
    if (document.getElementById(CONFIG.styleId)) return;
    const style = document.createElement('style');
    style.id = CONFIG.styleId;
    style.textContent = `
      ${CONFIG.hideWatched ? `
      ytd-browse[page-subtype="home"] ytd-rich-item-renderer:has(ytd-thumbnail-overlay-resume-playback-renderer),
      ytd-browse[page-subtype="home"] ytd-rich-item-renderer:has(#progress) {
        display: none !important;
      }
      ` : ''}

      ytd-browse[page-subtype="home"].yt-theme-switching #contents.ytd-rich-grid-renderer {
        opacity: 0.15 !important;
        pointer-events: none !important;
        transition: opacity 0.2s ease !important;
      }

      #${CONFIG.selectId} {
        height: 36px;
        min-width: 145px;
        max-width: 220px;
        margin-right: 8px;
        padding: 0 28px 0 12px;
        border-radius: 18px;
        border: 1px solid rgba(255, 255, 255, 0.2);
        background-color: #212121;
        color: #f1f1f1;
        font-family: "YouTube Sans", "Roboto", Arial, sans-serif;
        font-size: 13px;
        font-weight: 500;
        cursor: pointer;
        outline: none;
        transition: background-color 0.15s ease, border-color 0.15s ease;
      }

      #${CONFIG.selectId}:hover {
        background-color: #303030;
        border-color: rgba(255, 255, 255, 0.35);
      }

      #${CONFIG.selectId} optgroup {
        background-color: #181818;
        color: #aaaaaa;
        font-weight: 600;
      }

      #${CONFIG.selectId} option {
        background-color: #212121;
        color: #ffffff;
        padding: 4px;
      }

      html:not([dark]) #${CONFIG.selectId} {
        background-color: #f2f2f2;
        color: #0f0f0f;
        border-color: rgba(0, 0, 0, 0.15);
      }

      html:not([dark]) #${CONFIG.selectId}:hover {
        background-color: #e5e5e5;
      }
    `;
    document.head.appendChild(style);
  }

  // --- 2. HELPER DOM YOUTUBE ---
  function isHomePage() {
    return location.pathname === '/';
  }

  function getAllHomeChips() {
    const selectors = [
      'ytd-feed-filter-chip-bar-renderer yt-chip-cloud-chip-renderer',
      'yt-chip-cloud-renderer yt-chip-cloud-chip-renderer',
      'ytd-browse[page-subtype="home"] yt-chip-cloud-chip-renderer',
      'iron-selector#chips yt-chip-cloud-chip-renderer',
      '#chips-wrapper yt-chip-cloud-chip-renderer',
      'yt-chip-cloud-chip-renderer'
    ];

    for (const sel of selectors) {
      const found = Array.from(document.querySelectorAll(sel));
      if (found.length > 0) return found;
    }
    return [];
  }

  function getChipLabel(chip) {
    const target =
      chip.querySelector('yt-formatted-string#text, yt-formatted-string, button') || chip;
    return (target.innerText || target.textContent || chip.getAttribute('aria-label') || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function isChipSelected(chip) {
    if (!chip) return false;
    return (
      chip.hasAttribute('selected') ||
      chip.getAttribute('aria-selected') === 'true' ||
      chip.classList.contains('iron-selected')
    );
  }

  function findChipByLabel(targetLabel) {
    const targetLower = targetLabel.toLowerCase();
    const chips = getAllHomeChips();
    return (
      chips.find(c => getChipLabel(c).toLowerCase() === targetLower) ||
      chips.find(c => getChipLabel(c).toLowerCase().includes(targetLower)) ||
      null
    );
  }

  function triggerPolymerClick(chip) {
    const innerTarget = chip.querySelector('button, yt-formatted-string, #chip-container') || chip;
    ['mousedown', 'mouseup', 'click'].forEach(eventType => {
      innerTarget.dispatchEvent(new MouseEvent(eventType, {
        view: window,
        bubbles: true,
        cancelable: true,
        buttons: 1
      }));
    });
    if (typeof chip.click === 'function') {
      chip.click();
    }
  }

  // --- 3. REKAM STATISTIK PARETO ---
  function scanAndRecordThemes() {
    if (!isHomePage()) return;
    const chips = getAllHomeChips();
    if (chips.length === 0) return;

    const labels = chips.map(getChipLabel).filter(Boolean);
    const signature = labels.join('|');
    if (signature === lastRecordedSignature) return;
    lastRecordedSignature = signature;

    labels.forEach(label => {
      const key = label.toLowerCase();
      if (key === 'all' || key === 'semua') return;
      themeStats[key] = (themeStats[key] || 0) + 1;
    });

    GM_setValue(STORAGE_KEYS.themeStats, themeStats);
  }

  // --- 4. AKTIVKAN TEMA DENGAN RETRY & VERIFY ---
  function activateTheme(themeLabel, saveAsLast = true) {
    if (!isHomePage() || !themeLabel || isSwitching) return;

    const homeBrowse = document.querySelector('ytd-browse[page-subtype="home"]');
    const chip = findChipByLabel(themeLabel);
    if (!chip || !homeBrowse) return;

    if (saveAsLast) {
      GM_setValue(STORAGE_KEYS.lastSelected, themeLabel);
    }

    if (isChipSelected(chip)) {
      homeBrowse.classList.remove('yt-theme-switching');
      return;
    }

    isSwitching = true;
    homeBrowse.classList.add('yt-theme-switching');

    let attempts = 0;
    const interval = setInterval(() => {
      attempts++;
      const currentChip = findChipByLabel(themeLabel);

      if (!isHomePage()) {
        clearInterval(interval);
        isSwitching = false;
        homeBrowse.classList.remove('yt-theme-switching');
        return;
      }

      if (currentChip && isChipSelected(currentChip)) {
        clearInterval(interval);
        isSwitching = false;
        homeBrowse.classList.remove('yt-theme-switching');
        return;
      }

      if (currentChip) {
        triggerPolymerClick(currentChip);
      }

      if (attempts >= CONFIG.maxAttempts) {
        clearInterval(interval);
        isSwitching = false;
        homeBrowse.classList.remove('yt-theme-switching');
      }
    }, CONFIG.retryIntervalMs);
  }

  // --- 5. BUAT & PERBARUI DROPDOWN PARETO ---
  function ensureDropdownMounted() {
    const existing = document.getElementById(CONFIG.selectId);

    if (!isHomePage()) {
      if (existing) existing.remove();
      return null;
    }

    if (existing) return existing;

    const headerButtons = document.querySelector('ytd-masthead #buttons');
    if (!headerButtons) return null;

    const select = document.createElement('select');
    select.id = CONFIG.selectId;
    select.title = 'Pilih Tema YouTube (diurutkan berdasarkan prinsip Pareto / frekuensi terbanyak)';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = '⏳ Memuat tema...';
    select.appendChild(placeholder);

    select.addEventListener('change', (e) => {
      const selected = e.target.value;
      if (selected) {
        activateTheme(selected, true);
      }
    });

    headerButtons.prepend(select);
    return select;