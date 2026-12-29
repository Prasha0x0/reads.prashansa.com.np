import { expect, test } from '@playwright/test';

test('the still player supports reduced motion, keyboard search and saved pause', async ({page}) => {
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function(this: HTMLCanvasElement,type: string,...args:unknown[]) {
      return type.includes('webgl') ? null : Reflect.apply(get,this,[type,...args]);
    } as typeof get;
  });
  await page.goto('/');
  await expect(page.locator('#film')).toHaveAttribute('data-tier','stills');
  await page.locator('#film').focus();
  await page.keyboard.press('k');
  await expect(page.getByRole('button',{name:'Play film'})).toBeVisible();
  await page.locator('#film-time').fill('20');
  await expect(page.locator('#film output')).toHaveText('Reason');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-short-film','true');
  await page.keyboard.press('/');
  await expect(page.locator('#book-search')).toBeFocused();
});

test('an existing library on the original address opens in the compact layout', async ({ browser, baseURL }) => {
  const context = await browser.newContext({serviceWorkers:'block'});
  try {
    const origin = 'https://reads.prashansa.com.np';
    await context.route(origin+'/**', async route => {
      const url = new URL(route.request().url());
      const response = await route.fetch({url: new URL(url.pathname+url.search, baseURL).href});
      await route.fulfill({response});
    });
    const page = await context.newPage();
    await page.goto(origin+'/about/');
    await page.evaluate(async () => {
      await new Promise<void>((resolve,reject) => {
        const request = indexedDB.open('pustak');
        request.onupgradeneeded = () => request.result.createObjectStore('reader');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db=request.result;
          const tx=db.transaction('reader','readwrite');
          tx.objectStore('reader').put({books:[{id:7,shelf:'read',rating:5,source:'pick'}],updated:''},'profile');
          tx.oncomplete=()=>{db.close(); resolve()};
          tx.onerror=()=>reject(tx.error);
        };
      });
      localStorage.removeItem('pustak-has-books');
    });
    await page.goto(origin+'/');
    await expect(page.locator('html')).toHaveAttribute('data-short-film','true');
    await expect(page.locator('.skip-picks')).toBeVisible();
    await expect(page.locator('#film .film-screen')).toHaveCSS('min-height','0px');
    await expect(page).toHaveURL(origin+'/');
  } finally { await context.close(); }
});

test('the book spines and place names use loaded Newsreader textures', async ({ browser,baseURL }) => {
  const page=await browser.newPage({viewport:{width:1600,height:1000}});
  await page.addInitScript(()=>{
    const original=CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText=function(text,x,y,maxWidth){
      if(text==='The Hobbit'||text==='High schools'){
        const role=text==='The Hobbit'?'spineFont':'regionFont';
        const loaded=[...document.fonts].some(f=>f.family==='Newsreader'&&f.status==='loaded'&&f.style===(role==='regionFont'?'italic':'normal'));
        document.documentElement.dataset[role]=this.font+' '+loaded;
      }
      if(maxWidth===undefined)original.call(this,text,x,y);else original.call(this,text,x,y,maxWidth);
    };
  });
  try{
    await page.goto(baseURL+'/?film=4');
    await expect(page.locator('#film')).toHaveAttribute('data-tier','scene',{timeout:30000});
    await expect(page.locator('html')).toHaveAttribute('data-spine-font',/Newsreader true/);
    await expect(page.locator('html')).toHaveAttribute('data-region-font',/italic .*Newsreader true/);
  }finally{await page.close()}
});
