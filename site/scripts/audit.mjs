import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {chromium} from 'playwright';
import lighthouse from 'lighthouse';
import desktop from 'lighthouse/core/config/desktop-config.js';
import {launch} from 'chrome-launcher';
import {presets,routes,routeName,withPreview} from './preview.mjs';

const {values}=parseArgs({options:{only:{type:'string'},route:{type:'string',default:'/'},preset:{type:'string',default:'desktop'}}});
const {route,preset}=values;
assert.ok(routes.includes(route),'Unknown route');
assert.ok(Object.hasOwn(presets,preset),'Choose desktop or mobile');
const parts=[values.only??'lighthouse'];
assert.ok(parts.every(p=>['lighthouse'].includes(p)),'Unknown audit');
await mkdir('reports',{recursive:true});
const name=routeName(route)+'-'+preset;
async function report(type,value){await writeFile('reports/'+type+'-'+name+'.json',JSON.stringify(value,null,2)+'\n')}
if(parts.includes('lighthouse')){
  assert.notEqual(route,'/404','Choose an indexable route');
  await withPreview(async origin=>{
    const chrome=await launch({chromePath:chromium.executablePath(),chromeFlags:['--headless','--disable-dev-shm-usage','--no-sandbox']});
    try{
      const gates={performance:90,accessibility:95,'best-practices':95,seo:95};
      const {lhr}=await lighthouse(origin+route,{port:chrome.port,hostname:'127.0.0.1',logLevel:'error',onlyCategories:Object.keys(gates),output:'json'},preset==='desktop'?desktop:undefined);
      await report('lighthouse',lhr);
      assert.ok(!lhr.runtimeError,lhr.runtimeError?.message);
      const scores=Object.fromEntries(Object.keys(gates).map(k=>[k,Math.round(100*lhr.categories[k].score)]));
      console.log(name,scores);
      for(const k of Object.keys(gates))assert.ok(scores[k]>=gates[k],k+' below target');
    }finally{await chrome.kill()}
  });
}
