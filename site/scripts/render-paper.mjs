import {withBrowser} from './preview.mjs';
await withBrowser(async (origin,browser) => {
  const page=await browser.newPage({javaScriptEnabled:false,colorScheme:'light'});
  await page.goto(origin+'/paper/');
  await page.emulateMedia({media:'print'});
  await page.evaluate(async () => {
    for (const a of document.links) if(a.origin===location.origin) a.href='https://pustak.prashansa.com.np'+a.pathname+a.hash;
    await document.fonts.ready;
  });
  await page.pdf({path:'public/paper/pustak.pdf',preferCSSPageSize:true,tagged:true,outline:true,printBackground:true});
});
