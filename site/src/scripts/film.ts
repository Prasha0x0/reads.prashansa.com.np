import config from '../../site.config.mjs';

interface Scene {
  seek(seconds:number,plate?:boolean):void; resize(w:number,h:number):void; dispose():void;
  setTheme?(dark:boolean):void; setQuality?(q:{pixelRatio:number,detail:number}):void;
}
declare global { interface Window { __film?:{seek(seconds:number,plate?:boolean):Promise<void>} } }
const root=document.querySelector<HTMLElement>('#film')!;
const art=root.querySelector<HTMLElement>('.film-art')!;
const stills=art.querySelector<HTMLElement>('.film-stills')!;
const button=root.querySelector<HTMLButtonElement>('[data-play]')!;
const range=root.querySelector<HTMLInputElement>('input')!;
const label=root.querySelector('output')!;
const cues=[...root.querySelectorAll<HTMLElement>('.film-cue')];
const {duration,chapters}=config.film;
const parameter=new URLSearchParams(location.search).get('film');
const capture=parameter!==null && parameter.trim()!=='' && Number.isFinite(Number(parameter));
const wrap=(t:number)=>((t%duration)+duration)%duration;
const key=config.slug+'-film';
function saved(k:string){try{return localStorage.getItem(k)}catch{return null}}
let held=capture || document.documentElement.dataset.shortFilm === "true", paused=saved(key)==='paused', globalPause=saved(config.slug+'-still')==='1';
let time=capture?wrap(Number(parameter)):0, visible=false, ready=false, left=false;
let fallback=parameter==='stills', building=false, generation=0;
let canvas:HTMLCanvasElement|undefined, scene:Scene|undefined;
let raf=0, previous=0, lastDraw=0, releaseTimer=0, samples=0, sampleTotal=0, tier=0;
const scheme=matchMedia('(prefers-color-scheme:dark)');
const dark=()=>document.documentElement.dataset.theme ? document.documentElement.dataset.theme==='dark' : scheme.matches;
const active=()=>ready && visible && !left && !document.hidden;
const playing=()=>!paused && !held && !globalPause;
let current=-1;
function updateCopy(){
  const i=chapters.findLastIndex(c=>time>=c.start);
  if(current!==i){
    current=i;
    root.dataset.chapter=chapters[i].id;
    cues.forEach((cue,j)=>cue.hidden=j!==i);
    label.textContent=chapters[i].label;
  }
  if(fallback) for(const img of stills.querySelectorAll('img')) {
    const selected=img.dataset.chapter===String(i);
    if(selected && !img.hasAttribute('src'))img.src=stillPath(chapters[i].id);
    img.classList.toggle('current',selected);
  }
  range.value=String(time);
  range.setAttribute('aria-valuetext',time.toFixed(1)+' seconds, '+chapters[i].label);
}
function release(){
  generation++;
  const old=scene; scene=undefined;
  canvas?.remove();canvas=undefined;
  try{old?.dispose()}catch{/* The context may already be lost. */}
  delete root.dataset.tier;
}
const portraitStills=matchMedia('(max-aspect-ratio: 1/1)');
function stillPath(id:string) {return '/film/'+id+(portraitStills.matches?'-phone':'')+'.webp'}
portraitStills.addEventListener('change',()=>{
  for(const img of stills.querySelectorAll<HTMLImageElement>('img[src]')) img.src=stillPath(chapters[Number(img.dataset.chapter)].id);
});
function useStills(){
  fallback=true;
  if(!stills.childElementCount) for(const index of chapters.keys()){
    if(index===0)continue; // Keep the responsive poster for the opening chapter.
    const img=new Image(); img.alt=''; img.decoding='async'; img.dataset.chapter=String(index); stills.append(img);
  }
  release();root.dataset.tier='stills';updateCopy();
}
function draw(){
  try{scene?.seek(time)}catch{useStills()}
  updateCopy();
}
function configure(){
  if(!scene)return;
  try{
    scene.setQuality?.({pixelRatio:tier===0?Math.min(1.5,devicePixelRatio):.8,detail:tier===0?1:tier<=2?.65:.3});
    scene.resize(art.clientWidth||1,art.clientHeight||1); scene.setTheme?.(dark()); draw();
  }catch{useStills()}
}
async function hardwareAvailable() {
  if (!window.Worker || !window.OffscreenCanvas) return true;
  const probe = new Worker(new URL('../workers/graphics.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<boolean>(resolve => {
      probe.onmessage = ({data}) => resolve(data === true);
      probe.onerror = () => resolve(true);
      probe.postMessage(null);
    });
  } finally { probe.terminate(); }
}
async function build(){
  const ticket=generation;
  building=true;
  const fresh=document.createElement('canvas');
  let replacement:Scene|undefined;
  let gl:WebGL2RenderingContext|null=null;
  try{
    if(!capture && !(await hardwareAvailable()))throw Error('Use chapter stills');
    if(ticket!==generation || !active())return;
    gl=fresh.getContext('webgl2',{antialias:true,failIfMajorPerformanceCaveat:!capture});
    if(!gl)throw Error('WebGL unavailable');
    const info=gl.getExtension('WEBGL_debug_renderer_info');
    if(!capture && /swiftshader|llvmpipe|software|softpipe|basic render/i.test(String(gl.getParameter(info?.UNMASKED_RENDERER_WEBGL??gl.RENDERER))))throw Error('Software renderer');
    const api: {loadData?:()=>Promise<unknown>, createScene:(c:HTMLCanvasElement,d:any)=>Scene|Promise<Scene>} = await import('../scene/scene');
    const data=await api.loadData?.();
    if(ticket!==generation || !active())return;
    replacement=await api.createScene(fresh,data);
    if(ticket!==generation || !active())return;
    scene=replacement;replacement=undefined;canvas=fresh;art.append(fresh);
    fresh.addEventListener('webglcontextlost',event=>{event.preventDefault();if(canvas===fresh){useStills();sync()}});
    root.dataset.tier='scene';configure();
  }catch{if(ticket===generation)useStills()}
  finally{
    if(canvas!==fresh){replacement?.dispose();gl?.getExtension('WEBGL_lose_context')?.loseContext()}
    building=false;sync();
  }
}
function animate(now:number){
  raf=0;
  if(!active()||!playing())return;
  const dt=previous?now-previous:0;
  time=wrap(time+Math.min(100,dt)/1000);previous=now;
  if(scene && dt>0 && !capture){
    samples++;sampleTotal+=dt;
    if(samples>=50){
      if(sampleTotal/samples>30){
        tier++;
        if(tier>=4)useStills();else configure();
      }
      samples=0;sampleTotal=0;
    }
  }
  const interval=fallback ? 250 : tier<3 ? 1000 / 30 : 50;
  if(now-lastDraw>=interval){draw();lastDraw=now}
  raf=requestAnimationFrame(animate);
}
function sync(){
  const action=playing()?'Pause':'Play';
  if(button.textContent!==action)button.textContent=action;button.setAttribute('aria-label',action+' film');
  if(!active()||!playing()){cancelAnimationFrame(raf);raf=0;previous=0}
  if(!active() || (document.documentElement.dataset.shortFilm && !playing()))return;
  if(fallback && !stills.childElementCount)useStills();
  if(!fallback&&!scene&&!building){void build();return}
  if((scene||fallback)&&playing()&&!raf)raf=requestAnimationFrame(animate);
  if(parameter!==null && (scene||fallback))window.__film={async seek(seconds,plate=false){
    if(!Number.isFinite(seconds))throw Error('Expected finite seconds');
    held=true;time=wrap(seconds);sync();
    if(plate && scene)scene.seek(time,true);else draw();
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
  }};
}
document.addEventListener('pustak:profile-changed', event => {
  if (!capture && (event as CustomEvent).detail.books.length) {
    document.documentElement.dataset.shortFilm = 'true';
    held = true;
    release();
    sync();
  }
});
function toggle(){
  const play=!playing();
  if(play) delete document.documentElement.dataset.shortFilm;paused=!play;held=false;
  if(play && globalPause)document.querySelector<HTMLButtonElement>('#still-toggle')?.click();
  try{if(paused)localStorage.setItem(key,'paused');else localStorage.removeItem(key)}catch{}
  sync();
}
button.addEventListener('click',toggle);
root.addEventListener('keydown',e=>{
  if(e.repeat || e.target instanceof HTMLInputElement || (e.target!==root && e.key===' '))return;
  if(e.key===' ' || e.key.toLowerCase()==='k'){e.preventDefault();toggle()}
});
range.addEventListener('input',()=>{time=Math.min(duration-.001,range.valueAsNumber);previous=0;draw()});
for(const mark of root.querySelectorAll<HTMLElement>('.marks span'))mark.style.left=(Number(mark.dataset.time)/duration*100)+'%';
new ResizeObserver(configure).observe(art);
new MutationObserver(configure).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
scheme.addEventListener('change',configure);
document.addEventListener('site:still',()=>{globalPause=saved(config.slug+'-still')==='1';sync()});
document.addEventListener('visibilitychange',sync);
new IntersectionObserver(entries=>{
  visible=entries.at(-1)!.isIntersecting;clearTimeout(releaseTimer);
  if(!visible)releaseTimer=window.setTimeout(release,10000);
  sync();
}).observe(art);
window.addEventListener('pagehide',()=>{left=true;release();sync()});
window.addEventListener('pageshow',()=>{left=false;sync()});
function afterLoad(){requestAnimationFrame(()=>requestAnimationFrame(()=>{
  const start=()=>{ready=true;sync()};
  if(window.requestIdleCallback)window.requestIdleCallback(start,{timeout:1200});else setTimeout(start,40);
}))}
if(document.readyState==='complete')afterLoad();else window.addEventListener('load',afterLoad,{once:true});
sync();
document.addEventListener('keydown',event=>{
  if(event.key!=='/' || event.ctrlKey || event.metaKey || event.altKey ||
     (event.target instanceof HTMLElement && (event.target.isContentEditable ||
       event.target.closest('input,textarea,select'))))return;
  const search=document.getElementById('book-search');
  if(search){event.preventDefault();search.focus()}
});
