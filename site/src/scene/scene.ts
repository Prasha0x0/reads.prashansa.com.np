import * as T from 'three';
import { readMap } from '../lib/artifacts.ts';
import { cleanLabel, type Cluster } from '../components/map/labels.ts';
import shelf from '../data/film-shelf.json';
import { timeline } from './timeline.ts';

export async function loadData() {
  const [map, clusters] = await Promise.all([shelf.map, shelf.clusters].map(async path => {
    const response = await fetch('/models/' + path);
    if (!response.ok) throw Error('Map unavailable');
    return response;
  }));
  return { points: readMap(await map.arrayBuffer()), clusters: await clusters.json() as Cluster[] };
}

const ink = '#182430';
const gold = '#ebc885';
const palette = ['#d67f66','#e0c998','#87bdb6','#ac9bc2','#b9bc99','#90a7bf'];
const cloth = ['#843e39','#315d60','#5d4c63','#78603b','#364e69'];
const titles: Record<string,string> = shelf.titles;

// Draw the spine at print resolution so that the brass rules and lettering stay crisp.
function lettering(title: string, index: number, spine: boolean) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024; canvas.height = spine ? 138 : 132;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = spine ? cloth[index % cloth.length] : ink;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = gold;
  for (const x of [12,21,1001,1010]) ctx.fillRect(x, 3, 3, canvas.height-6);
  ctx.font = 'italic 40px Georgia'; ctx.fillText(String(index+1).padStart(2,'0'), 40, 82);
  ctx.fillStyle = '#fff2d5'; ctx.font = '54px Georgia';
  ctx.fillText(title, 122, 85, 846);
  const tex = new T.CanvasTexture(canvas); tex.colorSpace = T.SRGBColorSpace;
  return tex;
}

export function createScene(canvas: HTMLCanvasElement, data: Awaited<ReturnType<typeof loadData>>) {
  const renderer = new T.WebGLRenderer({canvas, antialias:true});
  renderer.setClearColor('#101c26');
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-8,8,5,-5,.1,100);
  camera.position.z=18;
  const cloud = new T.Group(); scene.add(cloud);
  const count=data.points.length/3;
  const positions=new Float32Array(count*3), colors=new Float32Array(count*3);
  const counts=new Map<number,number>();
  function position(id:number) {
    const x=data.points[3*id]/65535-.5, y=data.points[3*id+1]/65535-.5;
    return new T.Vector3(x*15,y*10,Math.sin(x*9+y*4)*.38);
  }
  for(let i=0;i<count;i++) {
    // A coprime stride puts a fixed sample across the catalogue at every draw range.
    const id=(i*7919+149)%count, cluster=data.points[3*id+2];
    counts.set(cluster,(counts.get(cluster)??0)+1);
    position(id).toArray(positions,i*3);
    new T.Color(palette[cluster%palette.length]).toArray(colors,i*3);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.BufferAttribute(positions,3));
  geo.setAttribute('color',new T.BufferAttribute(colors,3));
  const dust=new T.PointsMaterial({size:.037,vertexColors:true,transparent:true,depthWrite:false,blending:T.AdditiveBlending});
  cloud.add(new T.Points(geo,dust));
  const names=[...data.clusters].sort((a,b)=>(counts.get(b.id)??0)-(counts.get(a.id)??0)).slice(0,3);
  const labels=names.map((cluster,i)=>{
    const mat=new T.SpriteMaterial({map:lettering(cleanLabel(cluster.label),i,false),transparent:true,depthTest:false});
    const sprite=new T.Sprite(mat); sprite.scale.set(2.7,.35,1);
    sprite.position.set((cluster.center[0]/65535-.5)*15,(cluster.center[1]/65535-.5)*10,.6);
    cloud.add(sprite);return sprite;
  });
  const firstReason = shelf.output[0].reasons[0];
  const connection = firstReason.kind === 'text' ? 'Similar to ' : 'Often read with ';
  const reason = new T.Sprite(new T.SpriteMaterial({
    map: lettering(connection + titles[firstReason.book], 0, false), transparent:true, depthTest:false
  }));
  reason.scale.set(5.7,.72,1); reason.position.set(3.12,-2.38,2); scene.add(reason);
  const boards=[-1,1].map(side=>{
    const board=new T.Mesh(new T.BoxGeometry(5.9,.12,.32),new T.MeshBasicMaterial({color:'#b39770'}));
    board.position.set(side*3.12,-1.8,1.8);scene.add(board);return board;
  });
  const books=[shelf.input,shelf.output].flatMap((group,bank)=>group.map((book,i)=>{
    const width=5.45-i*.12, height=.55;
    const mat=new T.MeshBasicMaterial({map:lettering(titles[book.id],i+bank*5,true)});
    const edge=new T.MeshBasicMaterial({color:'#d2bd96'});
    const mesh=new T.Mesh(new T.BoxGeometry(width,height,.36),[edge,edge,edge,edge,mat,edge]);scene.add(mesh);
    const target=new T.Vector3((bank?1:-1)*3.12+(i%2)*.09,-1.45+i*.58,2);
    return {mesh,book,bank,i,target};
  }));
  const slips=shelf.output.map(()=>{const m=new T.Mesh(new T.PlaneGeometry(.44,.2),new T.MeshBasicMaterial({color:gold,side:T.DoubleSide}));scene.add(m);return m});
  return {
    seek(seconds:number) {
      const s=timeline(seconds);
      reason.visible=s.reason>.01; reason.material.opacity=s.reason;
      cloud.rotation.set(.78*(1-s.glide),-.18+.27*s.glide,-.12+.16*s.glide);
      cloud.scale.setScalar(1.48-.52*s.glide);
      cloud.position.set(.55-.75*s.glide,.15+.45*s.glide,-2);
      cloud.updateMatrixWorld();
      dust.opacity=(.035+.42*(1-s.shelf))*s.light;
      labels.forEach(label=>{label.material.opacity=s.light*(1-s.shelf);label.visible=label.material.opacity>.03});
      boards.forEach((b,i)=>{const f=i?s.picks:s.shelf;b.scale.x=Math.max(.001,f);b.visible=f>.04});
      for(const {mesh,book,bank,i,target} of books) {
        const f=bank?s.picks:s.shelf, start=cloud.localToWorld(position(book.id));
        mesh.position.copy(start).lerp(target,f);mesh.position.y+=Math.sin(Math.PI*f)*(.6+i*.12);
        mesh.rotation.set(.18*(1-f),-.25*(1-f),.27*(1-f));
        mesh.scale.setScalar(.017+.983*f);mesh.visible=f>.005;
      }
      slips.forEach((slip,i)=>{
        const u=Math.max(0,Math.min(1,s.search*1.35-i*.1));
        slip.position.copy(books[i].target).lerp(cloud.localToWorld(position(shelf.output[i].id)),u);
        slip.position.y+=Math.sin(Math.PI*u)*2;slip.position.z+=.5;
        slip.rotation.z=.7-u*1.3;slip.scale.setScalar(s.paper);slip.visible=s.paper>.03;
      });
      renderer.render(scene,camera);
    },
    resize(w:number,h:number){const aspect=w/h, half=Math.max(3.8,6.7/aspect);
      camera.top=half;camera.bottom=-half;camera.left=-half*aspect;camera.right=half*aspect;camera.updateProjectionMatrix();renderer.setSize(w,h,false)},
    setQuality(q:{pixelRatio:number,detail:number}){renderer.setPixelRatio(q.pixelRatio);geo.setDrawRange(0,q.detail<1?25000:count)},
    dispose(){const materials=new Set<T.Material>();scene.traverse(obj=>{
      if(obj instanceof T.Mesh || obj instanceof T.Points || obj instanceof T.Sprite){
        if(!(obj instanceof T.Sprite))obj.geometry.dispose();
        for(const m of [obj.material].flat())materials.add(m);
      }
    });for(const m of materials){if('map' in m && m.map instanceof T.Texture)m.map.dispose();m.dispose()}renderer.dispose()}
  };
}
