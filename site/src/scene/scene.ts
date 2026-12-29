import * as T from 'three';
import {readMap,readPop} from '../lib/artifacts.ts';
import shelf from '../data/film-shelf.json';
import {timeline} from './timeline.ts';
import {bindAtlas,leafHeight,onLeaf,starInk} from './atlas.ts';
import {mapRelief} from './relief.ts';
import {boundBook,contactShadow,plank} from './bindings.ts';
import {italicLabel,placeLabel} from './labels.ts';

async function asset(path:string){
  const response=await fetch('/models/'+path);
  if(!response.ok)throw Error('Cannot read film data');
  return response.arrayBuffer();
}
export async function loadData(){
  const [map,pop,roman,italic]=await Promise.all([asset(shelf.map),asset(shelf.popularity),
    document.fonts.load('500 48px Newsreader'),document.fonts.load('italic 500 48px Newsreader')]);
  if(!roman.length||!italic.length)throw Error('Newsreader unavailable');
  const points=readMap(map),popularity=readPop(pop);
  if(points.length!==3*popularity.length)throw Error('Map and popularity row counts differ');
  return {points,popularity};
}

const titles:Record<string,string>=shelf.titles;
const palette=['#ef964b','#4cc2bf','#df745f','#80a5f0','#c3ab63','#79c59b','#b59de9','#edba6a'];
export function createScene(canvas:HTMLCanvasElement,data:Awaited<ReturnType<typeof loadData>>){
  const renderer=new T.WebGLRenderer({canvas,antialias:true});renderer.setClearColor('#101c26');
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(36,1,.1,120);
  scene.fog=new T.FogExp2('#101c26',.021);
  scene.add(new T.HemisphereLight(0xd0dfea,0x323d47,1.25));
  const key=new T.DirectionalLight(0xffdeaf,2.85);key.position.set(-4,7,8);scene.add(key);
  const rim=new T.DirectionalLight(0x85d6ff,2.35);rim.position.set(4,4,-4);scene.add(rim);
  const table=plank(40,true);table.scale.z=15;table.position.set(0,-4.1,-3);scene.add(table);
  const cloud=new T.Group();scene.add(cloud);
  const relief=mapRelief(data.points),paint=bindAtlas(cloud,relief),count=data.popularity.length;
  const positions=new Float32Array(count*3),colors=new Float32Array(count*3),importance=new Float32Array(count),ridges=new Float32Array(count);
  const mapRow=(id:number)=>{
    const x=(data.points[id*3]/65535-.5)*15,y=(data.points[id*3+1]/65535-.5)*10,p=data.popularity[id]/65535;
    return {x,y,p,r:relief(x,y)+.045+.18*p};
  };
  const tones=palette.map(c=>new T.Color(c));
  for(let i=0;i<count;i++){
    const id=(i*7919+149)%count,{x,y,p,r}=mapRow(id);
    positions.set([x,y,leafHeight(x)+.018],3*i);tones[data.points[id*3+2]%tones.length].toArray(colors,3*i);importance[i]=p;ridges[i]=r;
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(positions,3));geo.setAttribute('ink',new T.BufferAttribute(colors,3));geo.setAttribute('popularity',new T.BufferAttribute(importance,1));geo.setAttribute('ridge',new T.BufferAttribute(ridges,1));
  const dust=starInk(),halo=starInk(true);cloud.add(new T.Points(geo,dust),new T.Points(geo,halo));
  const regions=shelf.labels.map(c=>{
    const x=(c.center[0]/65535-.5)*15,y=(c.center[1]/65535-.5)*10,name=italicLabel(c.label);
    scene.add(name.sprite,name.line);return {x,y,r:relief(x,y)+.17,name};
  });
  const shelves=[shelf.input,shelf.output].map((source,bank)=>{
    const board=plank(bank?4.48:4.9);scene.add(board);
    const books=source.map((b,i)=>{
      const book=boundBook(titles[b.id],i+bank*5),shadow=contactShadow();scene.add(book.group,shadow);
      return {...book,id:b.id,shadow,origin:mapRow(b.id)};
    });return {board,books};
  });
  let width=1,height=1,detail=1;
  const focus=new T.Vector3();
  function seek(seconds:number){
    const s=timeline(seconds),portrait=width/height<.85,fold=.92*(1-s.light),rise=.08+.92*s.light;
    cloud.rotation.set(-1.03+.57*s.glide,-.14+.21*s.glide,-.12+.10*s.glide);
    cloud.position.set(0,-.1,-2.7);cloud.updateMatrixWorld();
    camera.position.set(-2.25+3.25*s.glide,1.05+2.45*s.glide,(portrait?6.2:7.0)+(portrait?17:8)*s.glide);
    focus.set(-1.1+1.05*s.glide,.45-(portrait?2.5:.5)*s.glide,-1.3);
    camera.position.lerp(new T.Vector3(.65,3.1,portrait?14.4:11.6),s.shelf);
    focus.lerp(new T.Vector3(0,portrait?-.4:.12,.55),s.shelf);
    camera.lookAt(focus);camera.updateMatrixWorld();
    paint(1-s.shelf,fold,rise);dust.uniforms.fold.value=fold;dust.uniforms.rise.value=rise;dust.uniforms.glide.value=s.light;dust.uniforms.strength.value=1.9-1.25*s.shelf;
    for(const k of Object.keys(dust.uniforms))if(k!=="halo")halo.uniforms[k].value=dust.uniforms[k].value;
    const occupied:{x:number,y:number,w:number,h:number}[]=[];
    regions.forEach((r,i)=>placeLabel(r.name,cloud.localToWorld(onLeaf(r.x,r.y,r.r,fold,rise)),camera,width,height,i>1&&detail<.5?0:s.labels[i]*(1-s.shelf),occupied));
    for(const [bank,row] of shelves.entries()){
      const f=bank?s.picks:s.shelf;
      const x=portrait?0:(bank?2.52:-2.58),y=portrait?(bank?-2.48:.82):-1.45;
      row.board.position.set(x,y,.48);row.board.scale.set(Math.max(.001,f),1,Math.max(.001,f));row.board.visible=f>.03;
      let cursor=x-row.books.reduce((v,b)=>v+b.width+.11,0)/2-.25;
      row.books.forEach((b,i)=>{
        const hero=i===row.books.length-1,landing=cursor+b.width/2+(hero?.49:0);cursor+=b.width+.11;
        const destination=new T.Vector3(landing,y+.11+b.height/2,.53+(hero?.16:0));
        const a=b.origin,start=cloud.localToWorld(onLeaf(a.x,a.y,a.r,fold,rise));b.group.position.copy(start).lerp(destination,f);
        b.group.position.y+=Math.sin(Math.PI*f)*1.65;b.group.rotation.set(.18*(1-f),hero?-.79:-.12+.04*(i%3),hero?-.045:.025*(i%3-1));
        b.group.scale.setScalar(.006+.994*f);b.group.visible=f>.002;
        b.shadow.position.set(landing,y+.115,destination.z);b.shadow.scale.set(b.width*2.4,b.depth*1.16,1);b.shadow.visible=f>.93;
      });
    }
    renderer.render(scene,camera);
  }
  return {seek,resize(w:number,h:number){width=w;height=h;camera.aspect=w/h;camera.updateProjectionMatrix();renderer.setSize(w,h,false);
    dust.uniforms.pointWidth.value=renderer.getPixelRatio()*Math.max(1.6,Math.min(3.8,w/350));},
    setQuality(q:{pixelRatio:number,detail:number}){detail=q.detail;renderer.setPixelRatio(q.pixelRatio);geo.setDrawRange(0,detail>=1?count:detail>=.5?40000:14000)},
    dispose(){const geometry=new Set<T.BufferGeometry>(),materials=new Set<T.Material>(),textures=new Set<T.Texture>();
      scene.traverse(o=>{if(o instanceof T.Mesh || o instanceof T.Points || o instanceof T.Line || o instanceof T.Sprite){if(!(o instanceof T.Sprite))geometry.add(o.geometry);for(const m of [o.material].flat())materials.add(m)}});
      for(const m of materials){for(const v of Object.values(m))if(v instanceof T.Texture)textures.add(v);m.dispose()}for(const t of textures)t.dispose();for(const g of geometry)g.dispose();renderer.dispose();}
  };
}
