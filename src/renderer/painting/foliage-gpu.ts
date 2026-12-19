import { need, read, type Ink } from './art.ts';
import { graphics, linkProgram } from './gpu.ts';
import type { FoliageMesh, Pigments } from './foliage.ts';

// Each painted sample touches four neighboring pixels. Accumulate color and
// coverage additively in a half-float buffer before resolving against the
// backdrop. This preserves thin translucent edges as branches cross.
const scatterVS = `#version 300 es
precision highp float;
layout(location=0) in vec4 offset;
layout(location=1) in vec4 pigment;
uniform highp sampler2D matrices;
uniform highp sampler2D colors;
uniform vec2 size;
flat out vec2 center;
flat out vec4 paint;
void main(){
  int i=int(offset.w);
  vec4 X=texelFetch(matrices,ivec2(0,i),0);
  vec4 Y=texelFetch(matrices,ivec2(1,i),0);
  vec4 home=texelFetch(matrices,ivec2(2,i),0);
  vec4 point=vec4(offset.xyz,1.);
  vec2 live=vec2(dot(X,point),dot(Y,point))+vec2(-point.y,point.x)*home.z*pigment.y;
  vec2 p=mix(live,home.xy+point.xy,pigment.z);
  int loc=int(pigment.w);
  int width=int(size.x);
  vec3 color=texelFetch(colors,ivec2(loc%width,loc/width),0).rgb;
  paint=vec4(color*home.w,1.)*pigment.x;
  center=p+0.5;
  gl_PointSize=2.;
  gl_Position=vec4(2.*center/size-1.,0.,1.);
  if(any(lessThan(p,vec2(0.)))||any(greaterThanEqual(p,size-1.))) gl_Position=vec4(2.,2.,0.,1.);
}`;
const scatterFS = `#version 300 es
precision highp float;
flat in vec2 center;
flat in vec4 paint;
out vec4 color;
void main(){
  vec2 coverage=max(vec2(0.),1.-abs(gl_FragCoord.xy-center));
  color=paint*coverage.x*coverage.y;
}`;
const resolveVS = `#version 300 es
void main(){
  gl_Position=vec4(gl_VertexID==1?3.:-1., gl_VertexID==2?3.:-1.,0.,1.);
}`;
const resolveFS = `#version 300 es
precision highp float;
uniform highp sampler2D accum;
uniform highp sampler2D base;
uniform highp sampler2D edge;
uniform bool tree;
out vec4 color;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy);
  p.y=textureSize(base,0).y-1-p.y;
  vec4 sum=texelFetch(accum,p,0);
  vec4 bg=texelFetch(base,p,0);
  float a=tree?min(1.,sum.a*1.68):sum.a<=.015?0.:min(1.,sum.a*1.57);
  color=vec4(sum.rgb/max(sum.a,0.00001)*a,a) + vec4(bg.rgb,1.)*bg.a*(1.-a);
  if(tree){
    vec4 seed=texelFetch(edge,p,0);
    color=mix(color,vec4(seed.rgb,1.),seed.a);
  }
}`;

// All tree and shoreline regions of the active scene share one context and
// one scratch buffer. Only the small array of joint poses changes each frame.
function renderer(ctx: Ink) {
  const canvas = new OffscreenCanvas(768, 384);
  const gl = need(graphics(canvas));
  if (!gl.getExtension('EXT_color_buffer_float')) return;
  function texture(width: number, height: number, format: number) {
    const texture = need(gl.createTexture());
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }
  function bind(unit: number, texture: WebGLTexture) {
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
  }
  const scatter = linkProgram(gl, scatterVS, scatterFS);
  const resolve = linkProgram(gl, resolveVS, resolveFS);
  const size = gl.getUniformLocation(scatter, 'size');
  const tree = gl.getUniformLocation(resolve, 'tree');
  gl.useProgram(scatter);
  gl.uniform1i(gl.getUniformLocation(scatter, 'matrices'), 0);
  gl.uniform1i(gl.getUniformLocation(scatter, 'colors'), 1);
  gl.useProgram(resolve);
  gl.uniform1i(gl.getUniformLocation(resolve, 'accum'), 2);
  gl.uniform1i(gl.getUniformLocation(resolve, 'base'), 3);
  gl.uniform1i(gl.getUniformLocation(resolve, 'edge'), 4);
  const fbo = need(gl.createFramebuffer());
  const accum = texture(canvas.width, canvas.height, gl.RGBA16F);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, accum, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return;
  gl.blendFunc(gl.ONE, gl.ONE);
  const empty = gl.createVertexArray();

  return ({ x, y, w, h, points, poses, edge: stationary }: FoliageMesh) => {
    const count = points.length / 8;
    const joints = poses.length / 12;
    if (w > canvas.width || h > canvas.height || !count || gl.isContextLost()) return;
    const vao = need(gl.createVertexArray());
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, need(gl.createBuffer()));
    gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW);
    for (let j = 0; j < 2; j++) {
      gl.enableVertexAttribArray(j);
      gl.vertexAttribPointer(j, 4, gl.FLOAT, false, 32, j * 16);
    }
    const colors = texture(w, h, gl.RGBA8);
    const background = texture(w, h, gl.RGBA8);
    const edge = stationary ? texture(w, h, gl.RGBA8) : background;
    const matrices = texture(3, joints, gl.RGBA32F);

    if (gl.getError() !== gl.NO_ERROR) return;
    let last: Uint8ClampedArray | undefined;
    return ({ base, colors: paint, original }: Pigments): boolean => {
      if (gl.isContextLost()) return false;
      bind(0, matrices);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 3, joints, gl.RGBA, gl.FLOAT, poses);
      bind(1, colors);
      bind(2, accum);
      bind(3, background);
      bind(4, edge);
      const changed = last !== base;
      if (changed) {
        if (stationary && original) {
          const strip = original.slice();
          for (let i = 0; i < stationary.length; i++) strip[i * 4 + 3] = 255 * read(stationary[i]);
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, strip);
        }
        gl.activeTexture(gl.TEXTURE3);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, base);
        gl.activeTexture(gl.TEXTURE1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, paint);
        last = base;
      }
      gl.viewport(0, 0, w, h);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(scatter);
      gl.uniform2f(size, w, h);
      gl.bindVertexArray(vao);
      gl.enable(gl.BLEND);
      gl.drawArrays(gl.POINTS, 0, count);
      gl.disable(gl.BLEND);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.useProgram(resolve);
      gl.uniform1i(tree, stationary ? 1 : 0);
      gl.bindVertexArray(empty);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (changed && gl.getError() !== gl.NO_ERROR) return false;
      ctx.drawImage(canvas, 0, canvas.height - h, w, h, x, y, w, h);

      return true;
    };
  };
}

export function foliageRenderer(ctx: Ink) {
  try {
    const prepare = renderer(ctx);
    if (!prepare) return;
    return (mesh: FoliageMesh) => {
      try {
        return prepare(mesh);
      } catch {
        // An individual region can exceed a driver's texture limit.
        return undefined;
      }
    };
  } catch {
    // When graphics acceleration is unavailable use the software renderer.
    return undefined;
  }
}
