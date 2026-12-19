import { need } from './art.ts';

// Canvas is faster on software WebGL drivers. Leave the CPU path available
// for disabled hardware acceleration, unsupported shaders and context loss.
export function graphics(canvas: OffscreenCanvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    antialias: false,
    premultipliedAlpha: true,
    depth: false,
    stencil: false,
    failIfMajorPerformanceCaveat: true,
  });
  const debug = gl?.getExtension('WEBGL_debug_renderer_info');
  const driver: unknown = debug && gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL);
  if (typeof driver === 'string' && /swiftshader|llvmpipe|software renderer/i.test(driver)) {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }
  return gl;
}

export function linkProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string) {
  const program = need(gl.createProgram());
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ] as const) {
    const shader = need(gl.createShader(type));
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    throw Error(gl.getProgramInfoLog(program) ?? 'Shader error');
  }
  return program;
}
