import * as T from 'three';

// A travelling fan of light narrows to the selected work on the atlas.
// Use the strongest recorded reason for each pick, including its score weight.
export function lightFan(color: T.Color, weight: number) {
  const steps = 30,
    positions = new Float32Array((steps + 1) * 6),
    uv = [],
    indices = [];
  for (let i = 0; i <= steps; i++) {
    uv.push(i / steps, 0, i / steps, 1);
    if (i < steps) {
      const n = 2 * i;
      indices.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  const mat = new T.ShaderMaterial({
    side: T.DoubleSide,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    blending: T.AdditiveBlending,
    uniforms: { tint: { value: color }, amplitude: { value: 0 }, head: { value: 0 } },
    vertexShader: `
      varying vec2 filmUV;
      void main(){filmUV=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}
    `,
    fragmentShader: `
      varying vec2 filmUV; uniform vec3 tint; uniform float amplitude,head;
      void main(){
        float edge=1.-smoothstep(.12,1.,abs(filmUV.y*2.-1.));
        float packet=exp(-11.*abs(filmUV.x-head));
        float tail=.53*smoothstep(-.035,0.,head-filmUV.x);
        gl_FragColor=vec4(mix(tint,vec3(1.,.79,.41),.24),edge*(packet+tail)*amplitude);
        #include <colorspace_fragment>
      }`,
  });
  const fan = new T.Mesh(geo, mat);
  fan.frustumCulled = false;
  fan.renderOrder = 3;
  const ring = new T.Mesh(
    new T.RingGeometry(0.23, 0.29, 40),
    new T.MeshBasicMaterial({
      color,
      transparent: true,
      depthWrite: false,
      depthTest: false,
      side: T.DoubleSide,
    }),
  );
  ring.renderOrder = 3;
  return {
    fan,
    ring,
    update(
      source: T.Vector3,
      target: T.Vector3,
      camera: T.Camera,
      head: number,
      amplitude: number,
      glow: number,
    ) {
      fan.visible = amplitude > 0.005;
      ring.visible = glow > 0.01;
      if (ring.visible) {
        ring.position.copy(target);
        ring.quaternion.copy(camera.quaternion);
        ring.scale.setScalar(1 + 0.8 * glow);
        ring.material.opacity = glow;
      }
      if (!fan.visible) return;
      mat.uniforms.head.value = head;
      mat.uniforms.amplitude.value = amplitude * (0.37 + 0.63 * weight);
      const tangent = target.clone().sub(source).normalize(),
        across = tangent.cross(camera.getWorldDirection(new T.Vector3())).normalize();
      const p = new T.Vector3(),
        a = geo.attributes.position;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        p.copy(source).lerp(target, t);
        p.y += Math.sin(t * Math.PI) * 1.55;
        p.z += Math.sin(t * Math.PI) * 1.1;
        const spread = (0.08 + 0.42 * (1 - t)) * (0.55 + 0.45 * weight);
        a.setXYZ(i * 2, p.x - across.x * spread, p.y - across.y * spread, p.z - across.z * spread);
        a.setXYZ(
          i * 2 + 1,
          p.x + across.x * spread,
          p.y + across.y * spread,
          p.z + across.z * spread,
        );
      }
      a.needsUpdate = true;
    },
  };
}
