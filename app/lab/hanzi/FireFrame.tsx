"use client";
import { useEffect, useRef } from "react";

// Flames around the 280px writing box of a difficult card. Drawn by a small
// WebGL shader behind the box (the box itself stays clear to write in) and
// never catches the pointer. Without WebGL nothing is drawn; with "reduce
// motion" on, one still frame.
const BOX = 280;
const SIDE = 60;
const TOP = 72;
const BOTTOM = 24;
const W = BOX + SIDE * 2;
const H = BOX + TOP + BOTTOM;
const FRAME_MS = 1000 / 60;

const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
// Every flame ends inside `room` (left/right), TOP and BOTTOM: h is 1 there and
// no flame is taller than h = 1, so nothing is ever cut off at the canvas edge.
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform float t, heat, scale, room;
float hash(vec2 p){p=fract(p*vec2(.1031,.1137));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.x);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*f*(f*(f*6.-15.)+10.);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
const mat2 turn=mat2(1.6,1.2,-1.2,1.6);
float fbm(vec2 p){float v=0.,a=.5;for(int i=0;i<4;i++){v+=a*noise(p);p=turn*p+9.7;a*=.5;}return v/.9375;}
void main(){
  vec2 px=gl_FragCoord.xy/scale;                       // css px, y up
  vec2 p=px-vec2(${(W / 2).toFixed(1)},${(BOTTOM + BOX / 2).toFixed(1)}); // from the box centre
  vec2 q=abs(p)-${(BOX / 2 - 12).toFixed(1)};
  float d=length(max(q,0.))+min(max(q.x,q.y),0.)-12.;  // distance to the box
  if(d<-3.){gl_FragColor=vec4(0.);return;}
  d=max(d,0.);
  float y=p.y/${(BOX / 2).toFixed(1)};
  // flames rise: tall on top, licking up the sides, low underneath
  float reach=mix(14.,46.,smoothstep(-1.1,.7,y));
  reach=mix(reach,${(TOP - 6).toFixed(1)},smoothstep(.75,1.08,y));
  float side=max(abs(p.x)-${(BOX / 2).toFixed(1)},0.)/room;
  float h=pow(pow(d/reach,3.)+pow(side,3.),1./3.);
  if(h>=1.){gl_FragColor=vec4(0.);return;}
  // turbulence stretched upwards and carried up with the heat
  vec2 u=vec2(p.x*.034,p.y*.0145-t*1.05);
  vec2 w=vec2(fbm(u*1.7+vec2(0.,-t*.35)),fbm(u*1.7+vec2(5.2,1.3-t*.35)))-.5;
  float n=fbm(u*1.9+w*1.9);
  float fine=noise(vec2(p.x*.16,p.y*.07-t*4.2)+w*4.);
  float tall=mix(.1,1.,smoothstep(.27,.74,n+(fine-.5)*.13))*heat;
  float c=1.-h/max(min(tall,1.),.02);
  float a=smoothstep(0.,.5,c);
  float hot=c*(.5+.85*n);
  vec3 col=mix(vec3(.86,.12,.01),vec3(1.,.36,.02),smoothstep(.02,.34,hot));
  col=mix(col,vec3(1.,.6,.06),smoothstep(.34,.68,hot));
  col=mix(col,vec3(1.,.86,.36),smoothstep(.7,1.02,hot));
  // soft light around the fire
  float glow=.34*pow(1.-h,2.2)*min(heat,1.);
  col=mix(vec3(1.,.45,.08),col,a/(a+glow*(1.-a)+.0001));
  a=a+glow*(1.-a);
  gl_FragColor=vec4(col*a,a);
}`;

export default function FireFrame() {
  const host = useRef<HTMLDivElement>(null);

  useEffect(() => {
    // A canvas of its own per run: a context given back below can't be reused.
    const canvas = document.createElement("canvas");
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(W * scale);
    canvas.height = Math.round(H * scale);
    canvas.style.cssText = `display:block;width:${W}px;height:${H}px`;
    const gl = canvas.getContext("webgl", { alpha: true, antialias: false, powerPreference: "low-power" });
    if (!gl) return;

    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type);
      if (!shader) return;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const corner = gl.getAttribLocation(program, "a");
    gl.enableVertexAttribArray(corner);
    gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
    gl.viewport(0, 0, canvas.width, canvas.height);
    const time = gl.getUniformLocation(program, "t");
    const heat = gl.getUniformLocation(program, "heat");
    gl.uniform1f(gl.getUniformLocation(program, "scale"), scale);
    // On a phone there is less space beside the box than SIDE.
    const beside = ((host.current?.parentElement?.clientWidth ?? W) - BOX) / 2;
    gl.uniform1f(gl.getUniformLocation(program, "room"), Math.max(12, Math.min(SIDE, beside)) - 2);
    host.current?.appendChild(canvas);

    const draw = (seconds: number, strength: number) => {
      gl.uniform1f(time, seconds);
      gl.uniform1f(heat, strength);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    let frame = 0;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      draw(4, 1);
    } else {
      const start = performance.now();
      let last = 0;
      const tick = (now: number) => {
        frame = requestAnimationFrame(tick);
        if (now - last < FRAME_MS - 4) return;
        last = now;
        const s = Math.max(0, (now - start) / 1000);
        // Flares up, then settles. Time wraps so long sessions stay precise.
        const grow = Math.min(1, s / 0.45);
        draw((s % 600) + 4, grow * (1 + 0.6 * Math.exp(-Math.max(0, s - 0.45) * 2.5)));
      };
      frame = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(frame);
      canvas.remove();
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    };
  }, []);

  return (
    <div
      ref={host}
      aria-hidden
      className="pointer-events-none absolute -z-10 left-1/2 -translate-x-1/2"
      style={{ top: -TOP, width: W, height: H }}
    />
  );
}
