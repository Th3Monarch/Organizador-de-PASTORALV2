'use strict';

const { test, expect } = require('@playwright/test');

test.describe('Exportación PDF y blindaje @media print', () => {
  test('oculta UI móvil/oscura en ancho A4, preserva espacios en cantos y genera PDF válido', async ({ page }) => {
    await page.goto('/app/', { waitUntil: 'networkidle' });

    // Activar modo oscuro para verificar que no contamine la impresión
    await page.evaluate(() => {
      document.body.classList.remove('theme-light');
      document.body.classList.add('theme-dark');

      const schoolName = 'Colegio Prueba PDF';
      const parsed = window.PastoralSongData.parseChordLyrics(
        '[ESTROFA]\n[C]Tú has venido a la [G]orilla\n[CORO]\n[C]Señor, me has mirado a los [G]ojos',
        0,
        'latin'
      );
      const songHtml = window.PastoralExports.buildSongSheetPrintHtml(
        { title: 'Pescador de Hombres', category: 'Comunión', key: 'C' },
        { schoolName, parsed, keyDisplay: 'Do', withChords: true }
      );
      const repHtml = window.PastoralExports.buildMassRepertoirePrintHtml(
        [{ moment: 'Entrada', song: { title: 'Juntos como Hermanos', key: 'D', lyricsWithChords: '[D]Juntos' } }],
        { schoolName }
      );

      const pa = document.getElementById('print-area');
      pa.innerHTML = songHtml + repHtml;
    });

    // Emular media print en ancho imprimible A4 (673px < 768px)
    await page.setViewportSize({ width: 673, height: 1000 });
    await page.emulateMedia({ media: 'print' });

    const audit = await page.evaluate(() => {
      const hiddenSelectors = ['.ios-mobile-bottom-nav', '.mobile-top-bar', '.app-layout', '.toast-container'];
      const leaked = [];
      for (const sel of hiddenSelectors) {
        const el = document.querySelector(sel);
        if (el && window.getComputedStyle(el).display !== 'none') {
          leaked.push(`${sel}: ${window.getComputedStyle(el).display}`);
        }
      }
      const lyric = document.querySelector('.print-song-lyric');
      const banner = document.querySelector('.print-repertoire-banner');
      const topBar = document.querySelector('.print-top-bar');
      return {
        leaked,
        bodyBg: window.getComputedStyle(document.body).backgroundColor,
        colorScheme: window.getComputedStyle(document.documentElement).colorScheme,
        lyricWhiteSpace: lyric ? window.getComputedStyle(lyric).whiteSpace : null,
        bannerBg: banner ? window.getComputedStyle(banner).backgroundColor : null,
        topBarDisplay: topBar ? window.getComputedStyle(topBar).display : null
      };
    });

    expect(audit.leaked).toEqual([]);
    expect(audit.bodyBg).toBe('rgb(255, 255, 255)');
    expect(audit.colorScheme).toContain('light');
    expect(audit.lyricWhiteSpace).toBe('pre-wrap');
    expect(audit.bannerBg).toBe('rgb(248, 250, 252)');
    expect(audit.topBarDisplay).toBe('none');

    const pdfBuf = await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
    expect(pdfBuf.length).toBeGreaterThan(5000);
    expect(pdfBuf.subarray(0, 5).toString('ascii')).toBe('%PDF-');
  });
});
