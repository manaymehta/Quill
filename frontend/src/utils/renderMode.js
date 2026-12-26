// Whether the browser composites in software (hardware acceleration off, or no usable GPU). Such
// browsers rasterise a full-screen backdrop blur on the CPU every frame while the dialog overlay
// fades, which stalls the 150ms animation partway through. The WebGL renderer string is the one
// place a page can tell: hardware GPUs name themselves, software paths are SwiftShader, WARP /
// Basic Render Driver, llvmpipe or similar. `data-render-mode` on <html> lets the CSS drop the blur
// there while keeping the dark fade and the card pop; accelerated browsers keep the blur.
const SOFTWARE_RENDERER = /swiftshader|llvmpipe|softpipe|software|basic render driver/i;

export const isSoftwareRendered = () => {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
    if (!gl) return true;
    const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = debugInfo
      ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return SOFTWARE_RENDERER.test(String(renderer || ''));
  } catch {
    return true;
  }
};

export const installRenderMode = () => {
  document.documentElement.dataset.renderMode = isSoftwareRendered() ? 'software' : 'hardware';
};
