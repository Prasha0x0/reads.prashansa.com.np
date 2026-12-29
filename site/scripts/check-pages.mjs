import {writeFile, mkdir} from 'node:fs/promises';
import AxeBuilder from '@axe-core/playwright';
import {withBrowser, routes} from './preview.mjs';

const findings=[];
await withBrowser(async (origin,browser)=>{
  for (const theme of ['light','dark']) {
    const ctx=await browser.newContext({colorScheme:theme,viewport:{width:320,height:844}});
    const page=await ctx.newPage();
    for (const route of routes) {
      await page.goto(origin+route);
      await page.evaluate(()=>document.fonts.ready);
      for(const width of [320,390,768,1280]){
        await page.setViewportSize({width,height:844});
        if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))findings.push({theme,route,width,error:'overflow'});
      }
      await page.setViewportSize({width:320,height:844});
      const {violations}=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
      for(const v of violations)findings.push({theme,route,id:v.id,nodes:v.nodes.map(n=>n.target)});
    }
    await ctx.close();
  }
});
await mkdir('reports',{recursive:true});
await writeFile('reports/pages-audit.json',JSON.stringify(findings,null,2));
console.log(routes.length+' pages; 2 themes; 4 widths; '+findings.length+' findings');
if(findings.length)process.exitCode=1;
