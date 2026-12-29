const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {readFile}=require('node:fs/promises');
(async()=>{
 const browser=await chromium.launch({...(process.env.CHROMIUM?{executablePath:process.env.CHROMIUM}:{}),args:['--no-sandbox']});
 const ctx=await browser.newContext({viewport:{width:360,height:800},acceptDownloads:true});
 try{
  const page=await ctx.newPage();await page.goto(process.env.APP_URL||'http://127.0.0.1:4176');
  await page.getByLabel('Название бизнеса').fill('Синтетический CSV');
  await page.getByLabel('Сфера бизнеса').selectOption('universal');
  await page.getByRole('button',{name:'Создать бизнес',exact:true}).click();
  await page.getByText('Сохранено на устройстве',{exact:true}).waitFor();
  async function directory(name){
   await page.getByRole('button',{name:'Ещё',exact:true}).click();
   await page.getByRole('navigation',{name:'Все разделы'}).getByRole('button',{name,exact:true}).click();
   await page.getByRole('button',{name:'Импорт и экспорт таблиц (CSV / XLSX)',exact:true}).click();
  }
  async function choose(text){await page.getByLabel('Табличный файл').setInputFiles({name:'fixture.csv',mimeType:'text/csv',buffer:Buffer.from(text)});}
  async function download(button){
   const promise=page.waitForEvent('download');await page.getByRole('button',{name:button,exact:true}).click();
   return readFile(await (await promise).path(),'utf8');
  }
  await directory('Клиенты');
  await choose('Имя;Телефон;Заметка\nАнна;00123;Утром\nАнна;00124;Вечером\n;00000;');
  await page.getByRole('heading',{name:'2. Проверьте столбцы'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Предпросмотр',exact:true}).isDisabled(),true);
  await page.getByLabel('Первая строка содержит заголовки').selectOption('true');
  await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();
  await page.getByRole('heading',{name:'3. Проверьте записи'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Добавить выбранные записи (0)'}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('button',{name:'Создать отдельные для всех совпадений'}).click();
  await page.getByRole('button',{name:'Пропустить все ошибочные'}).click();
  const scheme=JSON.parse(await download('Скачать схему (без записей)'));
  assert.deepEqual(scheme.mapping,{name:0,phone:1,note:2});assert.equal(JSON.stringify(scheme).includes('Анна'),false);
  await page.getByRole('button',{name:'Добавить выбранные записи (2)',exact:true}).click();
  await page.getByText('Добавлено записей: 2.',{exact:true}).waitFor();
  const exported=await download('Скачать CSV');
  assert.match(exported,/"'00123"/);assert.match(exported,/"'00124"/);assert.doesNotMatch(exported,/00000/);
  await choose('Борис;00125');
  await page.getByRole('heading',{name:'2. Проверьте столбцы'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Предпросмотр',exact:true}).isDisabled(),true);
  await page.getByLabel('Первая строка содержит заголовки').selectOption('false');
  await page.getByLabel('Название / имя (обязательно)').selectOption('0');
  await page.getByLabel('Телефон',{exact:true}).selectOption('1');
  await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();
  await page.getByRole('button',{name:'Добавить выбранные записи (1)',exact:true}).click();
  await page.getByText('Добавлено записей: 1.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await page.getByRole('heading',{name:'Борис',exact:true}).waitFor();
  await directory('Товары и услуги');
  await choose('Название;Вид позиции;Единица;Активность;Себестоимость за единицу, ₽;Способ расчёта цены;Цена / наценка % / прибыль\nТорт;recipe;kg;false;1 234,56;manual;0');
  await page.getByLabel('Первая строка содержит заголовки').selectOption('true');
  await page.getByRole('button',{name:'Предпросмотр',exact:true}).click();
  await page.getByRole('button',{name:'Добавить выбранные записи (1)',exact:true}).click();
  await page.getByText('Добавлено записей: 1.',{exact:true}).waitFor();
  const catalog=await download('Скачать CSV');assert.match(catalog,/"Торт";"recipe";"kg";"false";"1 234,56";"manual";"0,00"/);
  await page.getByRole('button',{name:'Назад',exact:true}).click();
  await page.getByLabel('Доступность',{exact:true}).selectOption('all');
  await page.getByRole('heading',{name:'Торт',exact:true}).waitFor();
  console.log('PASS: CSV client/catalog UI, ambiguity, duplicate/invalid decisions, template, export, committed list, mobile width');
 }finally{await ctx.close();await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
