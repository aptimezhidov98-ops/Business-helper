const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { readFile } = require('node:fs/promises');
(async () => {
  const browser = await chromium.launch({ ...(process.env.CHROMIUM ? {executablePath:process.env.CHROMIUM} : {}), args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 800 } });
  try {
    const page = await ctx.newPage();
    await page.goto(process.env.APP_URL || 'http://127.0.0.1:4175');
    await page.getByLabel('Название бизнеса').fill('Тестовый салон');
    await page.getByLabel('Сфера бизнеса').selectOption('salon');
    await page.getByRole('button', { name: 'Создать бизнес' }).click();
    await page.getByText('Сохранено на устройстве', { exact: true }).waitFor();
    await page.reload();
    await page.getByText('Тестовый салон', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: 'Ещё', exact: true }).click();
    await page.getByRole('navigation', {name:'Все разделы'}).getByRole('button', {name:'Настройки',exact:true}).click();
    for (const width of [320, 360, 412]) {
      await page.setViewportSize({ width, height: 800 });
      for (const theme of ['Рабочий стол','Ежедневник','Финансовый радар','Модульная мастерская']) {
        await page.getByRole('button', { name: theme, exact: true }).click();
        await page.getByText('Сохранено на устройстве', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, theme + ' ' + width);
        await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, theme + ' 200% ' + width);
        await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
        await page.getByRole('navigation',{name:'Меню телефона'}).getByRole('button',{name:'Главная',exact:true}).click();
        await page.getByRole('heading',{name:theme,exact:true}).waitFor();
        const widgetIds=await page.locator('[data-widget]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-widget')));
        assert.equal(widgetIds.length,new Set(widgetIds).size);
        assert.equal(await page.locator('[data-widget] button').count(),0);
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,theme+' overview '+width);
        await page.evaluate(()=>{document.documentElement.style.fontSize='200%';});
        assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,theme+' overview 200% '+width);
        await page.evaluate(()=>{document.documentElement.style.fontSize='';});
        await page.getByRole('button',{name:'Настроить главную',exact:true}).click();

      }
    }
    const downloadPromise=page.waitForEvent('download');
    await page.getByRole('button',{name:'Скачать копию',exact:true}).click();
    const download=await downloadPromise;
    const bytes=await readFile(await download.path());
    assert.equal(JSON.parse(bytes.toString('utf8')).formatVersion,2);
    const fresh=await browser.newContext({viewport:{width:360,height:800}});
    try{
      const restored=await fresh.newPage();
      await restored.goto(process.env.APP_URL || 'http://127.0.0.1:4175');
      await restored.getByRole('button',{name:'Восстановить копию',exact:true}).waitFor();
      await restored.locator('input[type=file]').setInputFiles({name:'full-backup.json',mimeType:'application/json',buffer:bytes});
      await restored.getByRole('dialog',{name:'Проверить полную копию'}).waitFor();
      await restored.getByRole('button',{name:'Подтвердить восстановление',exact:true}).click();
      await restored.getByText('Тестовый салон',{exact:true}).first().waitFor();
    } finally {await fresh.close();}
    await page.getByRole('button', { name: 'Открыть демо', exact: true }).click();
    await page.getByText('Демонстрационный режим', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Вернуться к бизнесу', exact: true }).click();
    await page.getByText('Тестовый салон', { exact: true }).first().waitFor();
    await page.waitForFunction(()=>navigator.serviceWorker.controller!==null);
    await ctx.setOffline(true);
    await page.reload();
    await page.getByText('Тестовый салон',{exact:true}).first().waitFor();
    await ctx.setOffline(false);
    console.log('PASS: setup, committed reload, 12 theme/width combinations at normal and double text, backup restoration on clean device, isolated demo, offline reload');
  } finally { await ctx.close(); await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
