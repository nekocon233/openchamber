import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { startBrowser } from '../verify/browser.mjs';
import { resolveChrome } from './cdp.mjs';
import { createFixtureDir, serveFixture } from './fixture-page.mjs';

let chrome;
try {
  chrome = resolveChrome(process.env.OPENCHAMBER_TEST_CHROME);
} catch (error) {
  if (process.env.OPENCHAMBER_TEST_CHROME) throw error;
}

test('workspace list tabs share the full search row width on desktop and phone', {
  skip: !chrome && 'Set OPENCHAMBER_TEST_CHROME to run this browser regression', timeout: 120_000,
}, async () => {
  const fixture = createFixtureDir('workspace-panel-tabs');
  writeFileSync(path.join(fixture, 'index.html'), '<!doctype html><meta name="viewport" content="width=device-width"><div id="root"></div><script type="module" src="/fixture.tsx"></script>');
  writeFileSync(path.join(fixture, 'fixture.tsx'), `
    import React from 'react';
    import { createRoot } from 'react-dom/client';
    import { CiRunsControls } from '@/components/views/git/CiRunsControls';
    import { I18nProvider } from '@/lib/i18n';
    import { useI18nStore } from '@/lib/i18n/store';
    import { useUIStore } from '@/stores/useUIStore';
    import '@/index.css';

    useUIStore.setState({ isMobile: navigator.maxTouchPoints > 0 });
    window.setLocale = useI18nStore.getState().setLocale;
    function Panel() {
      const [filter, select] = React.useState('all');
      return <CiRunsControls filter={filter} onSelect={select} query="" onChange={() => {}} refreshing={false} onRefresh={() => {}} />;
    }
    createRoot(document.getElementById('root')).render(<I18nProvider><Panel /></I18nProvider>);
  `);
  const server = await serveFixture({ root: fixture });
  let browser;
  try {
    browser = await startBrowser({ chrome });
    for (const phone of [false, true]) {
      const page = await browser.newPage();
      if (phone) await page.usePhone();
      await page.navigate(server.url);
      assert.ok(await page.poll('document.querySelectorAll("[role=tab]").length === 4', 15_000), page.consoleErrors.join('\n'));
      for (const width of phone ? [390, 320] : [600, 320]) {
        const { start, end, tabs } = await page.evaluate(`document.fonts.ready.then(() => {
          document.getElementById('root').style.width = '${width}px';
          const box = element => element.getBoundingClientRect();
          const tabs = [...document.querySelectorAll('[role=tab]')].map(element => box(element).toJSON());
          return { start: box(document.querySelector('input')).left, end: box(document.querySelector('button:not([role=tab])')).right, tabs };
        })`);
        const label = `${phone ? 'phone' : 'desktop'} ${width}px, tabs ${tabs.map(tab => tab.width)}`;
        assert.ok(Math.abs(tabs[0].left - start) <= 3, label);
        assert.ok(Math.abs(tabs.at(-1).right - end) <= 3, label);
        for (const tab of tabs) assert.ok(Math.abs(tab.width - tabs[0].width) < 1, label);
      }
      assert.ok(await page.click({ selector: '[role=tab]', text: 'Running' }, 3000));
      assert.ok(await page.poll("document.querySelector('[role=tab][aria-selected=true]').textContent === 'Running'", 2000));
      await page.evaluate("window.setLocale('ar')");
      assert.ok(await page.poll(`document.dir === 'rtl' && Math.abs(
        document.querySelector('[role=tab][aria-selected=true]').getBoundingClientRect().left -
        document.querySelector('.oc-control-tab-indicator').getBoundingClientRect().left
      ) < 1`, 2000), 'the highlight follows the selected tab when the language changes direction');
      await page.evaluate("window.setLocale('zh-CN')");
      assert.ok(await page.poll(`document.documentElement.lang === 'zh-CN' &&
        [...document.querySelectorAll('[role=tab]')].every(tab => tab.firstElementChild.scrollWidth <= tab.firstElementChild.clientWidth)
      `, 2000), 'Chinese CI filters fit in the narrow panel');
      await page.dispose();
    }
  } finally {
    await browser?.stop();
    await server.close();
  }
});
