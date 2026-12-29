import * as T from 'three';

export function leafHeight(x: number) {
  return (
    0.49 * Math.sin(Math.min(1, Math.abs(x) / 8) * Math.PI) - 0.19 * Math.exp(-Math.abs(x) * 2)
  );
}
// The two leaves hinge about the same line as the measured points and labels.
export function onLeaf(x: number, y: number, ridge: number, fold: number, rise: number) {
  const angle = Math.sign(x) * fold * 0.78,
    z = leafHeight(x);
  return new T.Vector3(
    x * Math.cos(angle) - z * Math.sin(angle),
    y,
    x * Math.sin(angle) + z * Math.cos(angle) + ridge * rise,
  );
}

// Tint the paper under each patch of the atlas with the colours of the books above it.
function paperTexture(points: Uint16Array, palette: string[]) {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 674;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#c8aa82';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const wash = document.createElement('canvas');
  wash.width = 128;
  wash.height = 84;
  const ink = wash.getContext('2d')!;
  ink.globalAlpha = 0.09;
  for (let i = 0; i < points.length; i += 12) {
    const x = ((points[i] / 65535 - 0.5) * 15 / 16.22 + 0.5) * wash.width;
    const y = (0.5 - (points[i + 1] / 65535 - 0.5) * 10 / 10.67) * wash.height;
    ink.fillStyle = palette[points[i + 2] % palette.length];
    ink.fillRect(x, y, 2, 2);
  }
  ctx.globalAlpha = 0.72;
  ctx.drawImage(wash, 0, 0, canvas.width, canvas.height);
  ctx.globalAlpha = 1;
  let seed = 173;
  const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (const colour of ['rgba(71,43,24,.17)', 'rgba(255,239,204,.32)']) {
    ctx.strokeStyle = colour;
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    for (let i = 0; i < 14500; i++) {
      const x = random() * canvas.width, y = random() * canvas.height;
      ctx.moveTo(x, y);
      ctx.lineTo(x + 1 + random() * 4, y + (random() - 0.5) * 2.5);
    }
    ctx.stroke();
  }
  const gutter = ctx.createLinearGradient(475, 0, 549, 0);
  gutter.addColorStop(0, 'transparent');
  gutter.addColorStop(0.5, 'rgba(48,28,19,.35)');
  gutter.addColorStop(1, 'transparent');
  ctx.fillStyle = gutter;
  ctx.fillRect(475, 0, 74, canvas.height);
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function bindAtlas(cloud: T.Group, relief: (x: number, y: number) => number, points: Uint16Array, palette: string[]) {
  const leaves = new T.Group();
  cloud.add(leaves);
  const layers: T.Mesh<T.PlaneGeometry, T.MeshStandardMaterial>[] = [];
  function leaf(width: number, height: number, z: number, color: string, face = false) {
    const geo = new T.PlaneGeometry(width, height, 96, face ? 72 : 1);
    const p = geo.attributes.position,
      folded = new Float32Array(p.count * 3);
    const lift = new Float32Array(p.count * 3),
      colors = new Float32Array(p.count * 3),
      lamp = new T.Color();
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i),
        y = p.getY(i),
        r = face ? relief(x, y) : 0;
      lift[i * 3 + 2] = r * 0.94;
      p.setZ(i, leafHeight(x) + z);
      const close = onLeaf(x, y, 0, 1, 0);
      close.z += z;
      folded[i * 3] = close.x - x;
      folded[i * 3 + 2] = close.z - p.getZ(i);
      // Pooled light stains the paper beneath the densest parts of the map.
      const patina = 0.9 + 0.055 * Math.sin(x * 50 + y * 19) + 0.045 * Math.cos(y * 46 - x * 3);
      const contour = 0.86 + 0.14 * Math.cos(r * 42);
      lamp
        .setRGB(
          patina * contour * (0.66 + r * 0.13),
          patina * contour * (0.56 + r * 0.16),
          patina * contour * (0.50 + r * 0.18),
        )
        .toArray(colors, i * 3);
    }
    geo.morphTargetsRelative = true;
    geo.morphAttributes.position = [
      new T.Float32BufferAttribute(folded, 3),
      new T.Float32BufferAttribute(lift, 3),
    ];
    geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    // Morph the normals too. The new ridgelines catch the moving key light.
    geo.morphAttributes.normal = geo.morphAttributes.position.map((delta) => {
      const raised = new T.BufferGeometry();
      raised.setIndex(geo.index);
      const vertices = p.clone();
      for (let i = 0; i < p.count; i++)
        vertices.setXYZ(
          i,
          p.getX(i) + delta.getX(i),
          p.getY(i) + delta.getY(i),
          p.getZ(i) + delta.getZ(i),
        );
      raised.setAttribute('position', vertices);
      raised.computeVertexNormals();
      const n = raised.attributes.normal,
        base = geo.attributes.normal;
      const change = new Float32Array(p.count * 3);
      for (let i = 0; i < p.count; i++)
        change.set(
          [n.getX(i) - base.getX(i), n.getY(i) - base.getY(i), n.getZ(i) - base.getZ(i)],
          3 * i,
        );
      raised.dispose();
      return new T.Float32BufferAttribute(change, 3);
    });
    const mat = new T.MeshStandardMaterial({
      color,
      map: face ? paperTexture(points, palette) : null,
      vertexColors: true,
      transparent: true,
      roughness: 0.94,
      side: T.DoubleSide,
    });
    const mesh = new T.Mesh(geo, mat);
    mesh.renderOrder = -30 + layers.length;
    leaves.add(mesh);
    layers.push(mesh);
  }
  leaf(16.55, 10.98, -0.51, '#814d33');
  leaf(16.53, 10.96, -0.43, '#59392c');
  for (let i = 0; i < 8; i++) {
    leaf(16.47 - i * 0.033, 10.89 - i * 0.027, -0.36 + i * 0.045, i % 2 ? '#9d7049' : '#eed1a3');
  }
  leaf(16.22, 10.67, -0.018, '#837466', true);
  const pigments = layers.map((mesh) => mesh.material.color.clone());
  return (opacity: number, fold: number, rise: number) => {
    leaves.position.z = -0.45 * (1 - opacity);
    layers.forEach((mesh, i) => {
      mesh.morphTargetInfluences![0] = fold;
      mesh.morphTargetInfluences![1] = rise;
      mesh.material.color.copy(pigments[i]).multiplyScalar(0.32 + 0.68 * opacity);
      mesh.material.transparent = false;
      mesh.material.depthWrite = true;
    });
  };
}

export function starInk(halo = false) {
  return new T.ShaderMaterial({
    uniforms: {
      halo: { value: halo ? 1 : 0 },
      fold: { value: 0 },
      rise: { value: 1 },
      strength: { value: 1 },
      pointWidth: { value: 2 },
      glide: { value: 0 },
    },
    vertexShader: `
      attribute vec3 ink;
      attribute float ridge;
      attribute float popularity;
      uniform float fold,rise,pointWidth,glide,halo;
      varying vec3 tint;varying float flux;
      void main(){
        vec3 pos=position;
        float a=sign(pos.x)*fold*.78;
        pos.xz=mat2(cos(a),sin(a),-sin(a),cos(a))*pos.xz;
        pos.z+=ridge*rise;
        vec4 eye=modelViewMatrix*vec4(pos,1.);
        gl_Position=projectionMatrix*eye;
        float hot=pow(popularity,3.0);
        float sweep=exp(-6.*abs(abs(position.x)*.135-glide));
        gl_PointSize=clamp(pointWidth*(.68+hot*3.6)*(1.+2.*halo)*15./max(3.,-eye.z),1.,mix(9.,16.,halo));
        flux=(.64+hot*1.8+sweep*.24)/(1.+ridge*ridge*.38);
        if(halo>.5)flux*=smoothstep(.74,.97,popularity)*.14/(1.+3.*ridge*ridge);
        tint=mix(ink*.82,ink*1.06,hot);
      }`,
    fragmentShader: `
      varying vec3 tint; varying float flux; uniform float strength;
      void main(){
        float r=2.*length(gl_PointCoord-.5);
        float alpha=(.72*exp(-12.*r*r)+.25*exp(-3.2*r*r))*flux*strength;
        if(alpha<.008)discard;
        gl_FragColor=vec4(tint,alpha);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
    blending: halo ? T.AdditiveBlending : T.NormalBlending,
  });
}
