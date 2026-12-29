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

export function bindAtlas(cloud: T.Group, relief: (x: number, y: number) => number) {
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
          patina * contour * (0.53 + r * 0.11),
          patina * contour * (0.65 + r * 0.21),
          patina * contour * (0.72 + r * 0.24),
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
  for (let i = 0; i < 8; i++) leaf(16.2, 10.65, -0.36 + i * 0.045, i % 2 ? '#ab8c60' : '#dfc89c');
  leaf(16.22, 10.67, -0.018, '#203945', true);
  const pigments = layers.map((mesh) => mesh.material.color.clone());
  return (opacity: number, fold: number, rise: number) => {
    leaves.position.z = -0.45 * (1 - opacity);
    layers.forEach((mesh, i) => {
      mesh.morphTargetInfluences![0] = fold;
      mesh.morphTargetInfluences![1] = rise;
      mesh.material.color.copy(pigments[i]).multiplyScalar(0.018 + 0.982 * opacity);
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
