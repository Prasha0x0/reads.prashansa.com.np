self.onmessage = () => {
  const gl = new OffscreenCanvas(1, 1).getContext('webgl2', { failIfMajorPerformanceCaveat: true });
  const info = gl?.getExtension('WEBGL_debug_renderer_info');
  const driver = gl?.getParameter(info?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER);
  self.postMessage(Boolean(gl) && !/swiftshader|llvmpipe|software|softpipe|basic render/i.test(String(driver)));
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
};
