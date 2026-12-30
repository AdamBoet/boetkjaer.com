"use client";
import { useEffect, useRef } from "react";

// Flames around the 280px writing box of a difficult card. Drawn by a small
// WebGL shader behind the box (the box itself stays clear to write in) and
// never catches the pointer. Without WebGL nothing is drawn; with "reduce
// motion" on, one still frame.
const BOX = 280;
// Far more canvas than the flames need, so nothing ever meets its edge.
const SIDE = 110;
const TOP = 150;
const BOTTOM = 60;
const W = BOX + SIDE * 2;
const H = BOX + TOP + BOTTOM;
const FRAME_MS = 1000 / 60;
const BARE_S = 0.25; // a new card shows without fire for this long
const CATCH_S = 0.8; // then the fire takes this long to spread around the box
const DYING_S = 1.1; // how long the last flames take to lift off and burn out
const SMOKE_S = 2; // how long the smoke lingers after the fire is put out

const VERTEX = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
// A flame is wherever the turbulence is stronger than the distance to the box:
// its edge follows the noise, so tips are pointed and end at uneven heights
// instead of all fading out at one distance (which reads as a hidden frame).
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform float t, heat, scale, room;
uniform vec4 sparks; // where the fire starts, two points on the edge
uniform float dying, smoke; // 0 while it burns, then 0..1 as the flames burn out / the smoke clears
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
  float side=max(abs(p.x)-${(BOX / 2).toFixed(1)},0.);
  float foot=(p.y+${(BOX / 2 + 20).toFixed(1)})/${(BOX + TOP).toFixed(1)}; // 0 at the bottom, 1 above the flames
  // Every stretch of the edge goes out at its own moment and height, so what is
  // left never traces the outline of the box.
  float late=smoothstep(.15,.85,noise(p*.027+vec2(29.,57.))*.65+noise(p*.07+vec2(47.,84.))*.35);
  // (These offsets keep clear of places where hash() jumps on a rounding error.)
  float wild=noise(p*.04+vec2(53.,81.));
  vec4 puff=vec4(0.);
  if(smoke>0.){
    // A thin veil off the edge itself, right where the flames were: it starts
    // as they go out (so the bottom first), then drifts up and away. As with
    // the flames it carries far on top, less at the sides, hardly underneath.
    float age=clamp(smoke*1.3-clamp(foot,0.,1.)*.1-late*.2,0.,1.);
    float carry=mix(mix(5.,min(room,48.),smoothstep(-1.02,-.3,y)),${(TOP - 20).toFixed(1)},smoothstep(.75,1.1,y));
    vec2 v=vec2(p.x*.03,p.y*.017-smoke*4.4);
    float b=fbm(v+1.3*vec2(fbm(v+3.1),fbm(v+7.7)));
    float edge=d/(5.+carry*sqrt(age)*mix(.3,1.5,wild)*mix(.6,1.4,b));
    float s=mix(.18,1.,smoothstep(.3,.66,b))*smoothstep(1.,0.,edge)*smoothstep(145.,95.,d)*smoothstep(room,room*.6,side);
    s*=smoothstep(0.,.05,age)*(1.-smoothstep(.35,1.,age))*.62; // still thick when the flames are gone
    puff=vec4(vec3(mix(.45,.68,b))*s,s);
  }
  // Burning out, the bottom first. The flames keep their size but lose their
  // hold on the box: they lift off, tear into tongues and are gone, rather than
  // shrinking back into the edge.
  float gone=dying>0.?clamp(dying*1.75-clamp(foot,0.,1.)*.2-late*.55,0.,1.):0.;
  // Catching fire: it takes at two sparks and spreads along the edge from there.
  float front=min(min(length(p-sparks.xy),length(p-sparks.zw)+70.)/330.,1.);
  float lit=clamp((heat*1.65-front-late*.3)/.35,0.,1.);
  if(lit<=.01||gone>=1.||d>140.){gl_FragColor=puff;return;}
  // turbulence stretched upwards and carried up with the heat
  float up=p.y-dying*45.; // the last flames are let go upwards
  vec2 u=vec2(p.x*.034,up*.0145-t*1.05);
  vec2 w=vec2(fbm(u*1.7+vec2(0.,-t*.35)),fbm(u*1.7+vec2(5.2,1.3-t*.35)))-.5;
  float n=fbm(u*1.9+w*1.9);
  float fine=noise(vec2(p.x*.15,up*.06-t*4.)+w*4.);
  // How far the flames carry here: tall on top, licking up the sides, low
  // underneath, and different for every stretch of the edge from moment to moment.
  float top=smoothstep(.7,1.06,y);
  float reach=mix(mix(16.,28.,smoothstep(-1.1,.7,y)),50.,top);
  float gust=noise(vec2(p.x*.023+3.,p.y*.011-t*.7))*.6+noise(vec2(p.x*.05+31.,p.y*.022-t*1.5))*.4;
  reach*=.6+1.2*gust*gust;
  reach=mix(reach,min(reach,room*1.35),smoothstep(0.,8.,side)); // narrow on a phone
  float c=(n-.2)*1.42+(fine-.5)*.16+.16*exp(-d*.22)*(1.-gone)*lit;
  c-=(1.-lit)*.75;                                     // new flames are loose tongues, not a line along the edge
  float off=d-gone*mix(12.,62.,top)*mix(.1,1.5,wild);               // distance to where the flames now start
  c-=max(off,0.)/max(reach*(1.+1.6*lit*(1.-lit))*(1.+.3*gone),1.)+max(-off,0.)/mix(12.,34.,top);
  c-=gone*gone*.8;                                     // eats holes in them until nothing is left
  float a=smoothstep(0.,.2,c)*smoothstep(0.,.2,lit)*smoothstep(1.,.75,gone)*smoothstep(140.,105.,d);
  float hot=c*(.95+.8*n)*(1.-.3*gone);
  vec3 col=mix(vec3(.86,.12,.01),vec3(1.,.36,.02),smoothstep(.02,.34,hot));
  col=mix(col,vec3(1.,.6,.06),smoothstep(.34,.68,hot));
  col=mix(col,vec3(1.,.86,.36),smoothstep(.7,1.02,hot));
  // soft light around the fire
  float far=max(1.-d/100.,0.);
  float glow=.11*far*far*far*far*lit*(1.-gone)*(1.-gone)*smoothstep(room,room*.25,side);
  col=mix(vec3(1.,.45,.08),col,a/(a+glow*(1.-a)+.0001));
  a=a+glow*(1.-a);
  gl_FragColor=vec4(col*a,a)+puff*(1.-a);
}`;

// `out` puts the fire out (character written, or card flipped); back to false lights it again.
export default function FireFrame({ out = false }: { out?: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const outRef = useRef(out);
  const setFire = useRef<((out: boolean) => void) | null>(null);
  useEffect(() => {
    if (outRef.current === out) return;
    outRef.current = out;
    setFire.current?.(out);
  }, [out]);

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
    const dying = gl.getUniformLocation(program, "dying");
    const smoke = gl.getUniformLocation(program, "smoke");
    gl.uniform1f(gl.getUniformLocation(program, "scale"), scale);
    // On a phone there is less space beside the box than SIDE.
    const beside = ((host.current?.parentElement?.clientWidth ?? W) - BOX) / 2;
    gl.uniform1f(gl.getUniformLocation(program, "room"), Math.max(12, Math.min(SIDE, beside)) - 2);
    host.current?.appendChild(canvas);

    // Somewhere new each time: one low on the left or right half of the bottom,
    // one on the opposite side.
    const sparks = gl.getUniformLocation(program, "sparks");
    const strike = () => {
      const side = Math.random() < 0.5 ? -1 : 1;
      const edge = BOX / 2;
      gl.uniform4f(sparks, side * edge * (0.2 + 0.7 * Math.random()), -edge, -side * edge, edge * (0.7 * Math.random() - 0.3));
    };
    strike();

    const draw = (seconds: number, strength: number, burntOut = 0, smokeAge = 0) => {
      gl.uniform1f(time, seconds);
      gl.uniform1f(heat, strength);
      gl.uniform1f(dying, burntOut);
      gl.uniform1f(smoke, smokeAge);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    let frame = 0;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      const still = (isOut: boolean) => draw(4, isOut ? 0 : 1);
      setFire.current = still;
      still(outRef.current);
    } else {
      const start = performance.now();
      let changed = start; // when it was last lit or put out
      let strength = 0;
      let before = 0; // strength at that moment
      let last = 0;
      const tick = (now: number) => {
        frame = requestAnimationFrame(tick);
        if (now - last < FRAME_MS - 4) return;
        last = now;
        // Time wraps so long sessions stay precise.
        const seconds = ((now - start) / 1000) % 600 + 4;
        const s = Math.max(0, (now - changed) / 1000);
        if (outRef.current) {
          // The last flames burn out, leaving a little smoke. Then nothing
          // is drawn any more until it is lit again.
          const age = s / SMOKE_S;
          if (age >= 1) {
            cancelAnimationFrame(frame);
            frame = 0;
            draw(seconds, 0);
          } else draw(seconds, before, Math.min(1, Math.max(0.001, s / DYING_S)), Math.max(0.001, age));
        } else {
          strength = Math.min(1, Math.max(0, s - BARE_S) / CATCH_S);
          draw(seconds, strength);
        }
      };
      setFire.current = () => {
        changed = performance.now();
        if (!outRef.current) strike();
        before = Math.min(1, strength);
        if (!frame) frame = requestAnimationFrame(tick);
      };
      if (!outRef.current) frame = requestAnimationFrame(tick);
    }
    return () => {
      cancelAnimationFrame(frame);
      setFire.current = null;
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
