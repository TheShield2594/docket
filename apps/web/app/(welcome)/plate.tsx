"use client";

import { useEffect, useRef, useState } from "react";

/** One dot of the pattern, in CSS pixels. */
const CELL = 2;
/** Enough for smoke, and easy on a laptop's battery. */
const FRAME_MS = 1000 / 24;

const VERTEX = "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }";

/** Four greys from the app's palette, put on a 4 by 4 Bayer grid. The canvas has one pixel for each dot. */
const FRAGMENT = `
precision highp float;
uniform sampler2D plate;
uniform vec2 size;
uniform float time;
uniform float smoke;
uniform float narrow;
uniform vec4 words;

float two(vec2 c) { c = floor(mod(c, 2.0)); return mod(2.0 * c.x + 3.0 * c.y, 4.0); }
float bayer(vec2 c) { return (4.0 * two(c) + two(floor(c / 2.0)) + 0.5) / 16.0; }

void main() {
  vec2 cell = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y);
  vec2 at = cell / size;
  float shape = (size.x / size.y) / 1.6;
  vec2 cover = shape > 1.0 ? vec2(1.0, 1.0 / shape) : vec2(shape, 1.0);
  // On a narrow screen, the part worth seeing is right of the middle.
  vec2 uv = (at - 0.5) * cover + mix(vec2(0.5), vec2(0.70, 0.47), narrow);

  float gone = 1.0 - smoke;
  float reach = 0.010 + 0.05 * gone;
  uv += reach * vec2(sin(uv.y * 7.0 + time * 0.21) + 0.6 * sin(uv.y * 15.0 - uv.x * 6.0 + time * 0.33), cos(uv.x * 6.0 - time * 0.17) + 0.6 * sin(uv.x * 13.0 + uv.y * 5.0 + time * 0.27));
  uv.y += 0.10 * gone;

  float v = texture2D(plate, uv).r;
  v = pow(v, 1.0 + 1.2 * gone) * smoke;
  // Thin out behind the words, so they can be read.
  vec2 off = max(max(words.xy - cell, cell - words.zw), 0.0);
  float clear = 1.0 - smoothstep(0.0, 70.0, length(off));
  v *= 1.0 - 0.9 * clear;

  float tone = clamp(v * 0.95 + 0.05 - 0.03 * clear * smoke, 0.0, 1.0) * 3.0;
  float level = floor(tone) + step(bayer(floor(cell)), fract(tone));
  vec3 c = level < 0.5 ? vec3(14.0, 15.0, 15.0) : level < 1.5 ? vec3(71.0, 74.0, 72.0) : level < 2.5 ? vec3(160.0, 163.0, 159.0) : vec3(236.0, 236.0, 232.0);
  gl_FragColor = vec4(c / 255.0, 1.0);
}`;

function program(gl: WebGLRenderingContext): WebGLProgram | null {
  const p = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
}

/** Dithered smoke. Still pictures until the drawing is ready, and for good where there's no WebGL. */
export function Plate({ smoke, clearOf }: { smoke: number; clearOf: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const wanted = useRef(smoke);
  const wake = useRef<() => void>(() => {});
  const paused = useRef(false);
  const [isPaused, setPaused] = useState(false);
  const [moves, setMoves] = useState(false);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    wanted.current = smoke;
    paused.current = isPaused;
    wake.current();
  }, [smoke, isPaused]);

  useEffect(() => {
    const el = canvas.current!;
    const gl = el.getContext("webgl", { alpha: false, antialias: false });
    const p = gl && program(gl);
    if (!gl || !p) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)");
    gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.bindAttribLocation(p, 0, "p");
    gl.vertexAttribPointer(gl.getAttribLocation(p, "p"), 2, gl.FLOAT, false, 0, 0);
    const u = (name: string) => gl.getUniformLocation(p, name);
    const [size, time, amount, narrow, words] = [u("size"), u("time"), u("smoke"), u("narrow"), u("words")];

    let shown = wanted.current;
    let clock = 0;
    let last = 0;
    let frame = 0;
    let ready = false;
    let inView = true;

    const draw = () => {
      gl.uniform1f(time, clock);
      gl.uniform1f(amount, shown);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const tick = (now: number) => {
      frame = 0;
      const since = now - last;
      if (since >= FRAME_MS) {
        last = now;
        const s = Math.min(since, 100) / 1000;
        const holding = still.matches || paused.current;
        if (!holding) clock += s;
        shown = still.matches ? wanted.current : shown + (wanted.current - shown) * (1 - Math.exp(-s * 2.6));
        if (Math.abs(shown - wanted.current) < 0.002) shown = wanted.current;
        draw();
        // With no smoke left there is nothing to move.
        if ((holding || !shown) && shown === wanted.current) return;
      }
      go();
    };
    const go = () => {
      if (!frame && ready && inView && !document.hidden) frame = requestAnimationFrame(tick);
    };
    wake.current = go;

    const fit = () => {
      const box = el.parentElement!.getBoundingClientRect();
      el.width = Math.ceil(box.width / CELL);
      el.height = Math.ceil(box.height / CELL);
      el.style.width = `${el.width * CELL}px`;
      el.style.height = `${el.height * CELL}px`;
      gl.viewport(0, 0, el.width, el.height);
      gl.uniform2f(size, el.width, el.height);
      gl.uniform1f(narrow, box.width < 900 ? 1 : 0);
      const text = document.getElementById(clearOf)?.getBoundingClientRect();
      if (text) gl.uniform4f(words, (text.left - box.left) / CELL, (text.top - box.top) / CELL, (text.right - box.left) / CELL, (text.bottom - box.top) / CELL);
      if (ready) draw();
    };
    const sized = new ResizeObserver(fit);
    const seen = new IntersectionObserver(([e]) => {
      inView = e!.isIntersecting;
      go();
    });

    const picture = new Image();
    picture.onload = () => {
      if (gl.isContextLost()) return;
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, gl.LUMINANCE, gl.UNSIGNED_BYTE, picture);
      for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      ready = true;
      fit();
      setDrawn(true);
      go();
    };
    picture.src = "/welcome/smoke.webp";

    const motion = () => {
      setMoves(!still.matches);
      go();
    };
    const lost = (e: Event) => {
      e.preventDefault();
      ready = false;
      setDrawn(false);
      setMoves(false);
    };
    motion();
    sized.observe(el.parentElement!);
    seen.observe(el);
    still.addEventListener("change", motion);
    document.addEventListener("visibilitychange", go);
    el.addEventListener("webglcontextlost", lost);
    return () => {
      ready = false;
      picture.onload = null;
      cancelAnimationFrame(frame);
      sized.disconnect();
      seen.disconnect();
      still.removeEventListener("change", motion);
      document.removeEventListener("visibilitychange", go);
      el.removeEventListener("webglcontextlost", lost);
    };
  }, [clearOf]);

  return (
    <>
      <div className="w-plate" data-smoke={smoke > 0.6 ? "thick" : smoke > 0 ? "thin" : "clear"} aria-hidden="true">
        <canvas ref={canvas} hidden={!drawn} />
      </div>
      {drawn && moves && smoke > 0 && (
        <button type="button" className="quiet w-pause" onClick={() => setPaused(!isPaused)}>
          {isPaused ? "Move the smoke" : "Hold the smoke still"}
        </button>
      )}
    </>
  );
}
