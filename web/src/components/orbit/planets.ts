// The Orbit map's picture: the sky, the star, the rings and the bodies, drawn on one canvas by the graphics card (WebGL2,
// with no library). Each body is a sphere worked out per pixel, so it stays sharp from a dot on the map to the ground
// you land on. OrbitSpace.tsx says where everything is each frame; nothing here knows what a body is for.

import { NEAR, SOON, type Cam, type Field, type Surface } from '../../orbit';

/** A sphere to draw, in the window's pixels. */
export interface Sphere {
  x: number;
  y: number;
  r: number;
  /** Which way its light comes from: the star, on the page. */
  lx: number;
  ly: number;
  surface: Surface | 'moon';
  colours: [string, string, string];
  /** How far it has turned, in radians. */
  spin: number;
  /** How bright: near 0.5 for a quiet body, 1 and over for one that needs you. */
  lit: number;
  /** 0 a planet, 1 the plain ground you've landed on. */
  settle: number;
  ground: string;
  ring?: boolean;
  alpha?: number;
  seed: number;
}

export interface Frame {
  w: number;
  h: number;
  cam: Cam;
  /** Seconds. */
  t: number;
  dark: boolean;
  sky: string;
  field: Field;
  star: number;
  /** Where the pointer is, -1 to 1 each way: the stars shift a little behind everything. */
  look: { x: number; y: number };
  /** Drawn in order, so ones behind come first. */
  spheres: Sphere[];
}

const KINDS: Record<Sphere['surface'], number> = { ocean: 0, ruled: 1, ice: 2, marble: 3, lights: 4, bands: 5, rock: 6, grooves: 7, photo: 8, moon: 9 };

const VERT = `#version 300 es
in vec2 p; uniform vec2 uView, uC; uniform vec2 uExt;
void main() { vec2 s = uC + p * uExt; gl_Position = vec4(s.x / uView.x * 2.0 - 1.0, 1.0 - s.y / uView.y * 2.0, 0.0, 1.0); }`;

const NOISE = `
float h1(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
// In whole numbers: a float hash rounds differently either side of a grid line on some cards, which shows as a seam.
float h3(vec3 p) { uvec3 v = uvec3(ivec3(floor(p)) + 32768); v = v * 1664525u + 1013904223u; v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y; v ^= v >> 16u; v.x += v.y * v.z; return float(v.x >> 8u) / 16777216.0; }
float n3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h3(i), h3(i + vec3(1,0,0)), f.x), mix(h3(i + vec3(0,1,0)), h3(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h3(i + vec3(0,0,1)), h3(i + vec3(1,0,1)), f.x), mix(h3(i + vec3(0,1,1)), h3(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float fbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * n3(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }`;

// The sky: a faint wash, two depths of stars, the rings of pull and the star's light.
const SKY_FRAG = `#version 300 es
precision highp float;
uniform vec2 uView; uniform float uDpr, uT, uDark, uStar; uniform vec3 uCam, uSky, uField; uniform vec2 uLook, uPulls;
out vec4 o;
${NOISE}
float stars(vec2 p, float cell, float keep) {
  vec2 c = floor(p / cell), f = p - c * cell;
  float a = h1(c), b = h1(c + 7.3);
  if (a > keep) return 0.0;
  vec2 at = cell * (0.15 + 0.7 * vec2(b, h1(c + 3.1)));
  float size = 0.55 + 0.75 * pow(h1(c + 1.7), 6.0);
  float tw = 0.8 + 0.2 * sin(uT * (0.4 + b) + a * 60.0);
  return (1.0 - smoothstep(size - 0.4, size + 0.6, length(f - at))) * (0.25 + 0.75 * b) * tw;
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, uView.y * uDpr - gl_FragCoord.y) / uDpr;
  vec2 c = px - uView * 0.5;
  // The further back, the less it moves as the camera does.
  float lz = log(max(uCam.z, 0.2));
  vec2 far = c / (1.0 + lz * 0.10) + uCam.xy * 0.06 + uLook * 5.0;
  vec2 mid = c / (1.0 + lz * 0.22) + uCam.xy * 0.16 + uLook * 12.0;
  vec3 col = uSky;
  float wash = fbm(vec3(far * 0.0022 + 4.0, 1.0)) - 0.5;
  col += (uDark > 0.5 ? vec3(0.055, 0.070, 0.085) : vec3(0.05, 0.045, 0.03)) * wash;
  float s = stars(far, 46.0, 0.5) * 0.55 + stars(mid + 900.0, 92.0, 0.5);
  // Fainter from the ground, where the clock and the tools stand among them.
  s *= 1.0 - 0.6 * smoothstep(2.0, 5.0, lz);
  col = mix(col, uDark > 0.5 ? vec3(0.86, 0.91, 0.96) : vec3(0.30, 0.35, 0.42), s * (uDark > 0.5 ? 0.85 : 0.42));
  // Rings of equal pull: round the star up close, the window's own shape far out (orbit.ts, distanceOf).
  vec2 w = c / uCam.z + uCam.xy;
  float d = length(w), a = atan(w.y, w.x);
  float e = 1.0 / length(vec2(cos(a) / uField.x, sin(a) / uField.y));
  float fade = 1.0 - smoothstep(3.0, 14.0, uCam.z);
  vec3 ink = uDark > 0.5 ? vec3(0.70, 0.80, 0.88) : vec3(0.22, 0.28, 0.36);
  float l1 = abs(d - mix(e, uField.z, pow(uPulls.x, 1.15))) * uCam.z;
  float l2 = abs(d - mix(e, uField.z, pow(uPulls.y, 1.15))) * uCam.z;
  float l3 = abs(d - e) * uCam.z;
  float lines = (1.0 - smoothstep(0.2, 1.1, l1)) * 0.26 + (1.0 - smoothstep(0.2, 1.1, l2)) * 0.15 + (1.0 - smoothstep(0.2, 1.1, l3)) * 0.13 * step(0.5, fract(a * 38.2));
  col = mix(col, ink, lines * fade);
  // The star, eclipsed by the clock standing on it: all its light is at the rim and beyond.
  float r = length((vec2(0.0) - uCam.xy) * uCam.z - c) / (uStar * uCam.z);
  float edge = 1.4 / (uStar * uCam.z);
  float out1 = max(r - 1.0, 0.0);
  float away = 1.0 / (1.0 + max(uCam.z - 1.0, 0.0) * 0.12);
  vec2 sd = c + uCam.xy * uCam.z; float sa = atan(sd.y, sd.x);
  float ray = 0.72 + 0.56 * fbm(vec3(cos(sa) * 2.6, sin(sa) * 2.6, uT * 0.035)) ;
  vec3 warm = vec3(1.0, 0.80, 0.52);
  if (uDark > 0.5) {
    float g = exp(-out1 * 15.0) * 0.85 + exp(-out1 * 3.4) * 0.30 * ray * ray + exp(-out1 * 1.1) * 0.085;
    col += mix(warm, vec3(1.0, 0.94, 0.84), exp(-out1 * 22.0)) * g * smoothstep(1.0 - edge, 1.0 + edge, r) * away;
    float in1 = max(1.0 - r, 0.0);
    col = mix(col, uSky * 0.62 + warm * (0.30 * exp(-in1 * 34.0) + 0.030 * exp(-in1 * 4.0)), 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r));
  } else {
    float g = exp(-out1 * 7.0) * 0.55 + exp(-out1 * 1.9) * 0.34 * ray;
    col = mix(col, vec3(1.0, 0.86, 0.62), clamp(g, 0.0, 1.0) * smoothstep(1.0 - edge, 1.0 + edge, r) * away);
    float in1 = max(1.0 - r, 0.0);
    col = mix(col, mix(vec3(1.0, 0.995, 0.98), vec3(1.0, 0.93, 0.80), exp(-in1 * 16.0)), 1.0 - smoothstep(1.0 - edge, 1.0 + edge, r));
  }
  // A grain finer than a colour step, so the wash and the glow don't band.
  col += (h1(gl_FragCoord.xy * 0.71) - 0.5) / 160.0;
  o = vec4(col, 1.0);
}`;

const BALL_FRAG = `#version 300 es
precision highp float;
uniform vec2 uView, uC, uL; uniform float uDpr, uR, uSpin, uLit, uSettle, uSeed, uAlpha, uDark, uRing, uTexAsp; uniform int uKind;
uniform vec3 uA, uB, uAir, uGround; uniform sampler2D uTex;
out vec4 o;
${NOISE}
vec3 turn(vec3 n) {
  // Each one leans its own way, then turns.
  float t = 0.28 + uSeed * 0.05; n.xy = mat2(cos(t), -sin(t), sin(t), cos(t)) * n.xy;
  n.xz = mat2(cos(uSpin), -sin(uSpin), sin(uSpin), cos(uSpin)) * n.xz;
  return n;
}
void main() {
  vec2 px = vec2(gl_FragCoord.x, uView.y * uDpr - gl_FragCoord.y) / uDpr;
  vec2 v = (px - uC) / uR;
  float d = length(v), aa = 0.75 / uR;
  float disc = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, d);
  vec3 L = normalize(vec3(uL * 0.86, 0.60));
  vec4 res = vec4(0.0);
  if (disc > 0.0) {
    vec3 n = vec3(v, sqrt(max(0.0, 1.0 - d * d)));
    vec3 col; float glow = 0.0; vec3 glowCol = uAir;
    if (uSettle < 0.999) {
      vec3 q = turn(n), s = q + uSeed * 3.1;
      if (uKind == 0) {
        float land = fbm(s * 1.9); float shore = smoothstep(0.50, 0.54, land);
        col = mix(uA * (0.72 + 0.5 * land), mix(uB, uB * 0.72, fbm(s * 6.0)), shore);
        float cloud = smoothstep(0.52, 0.74, fbm(s * 2.6 + vec3(uSpin * 0.35, 0.0, 4.0)));
        col = mix(col, vec3(0.96), cloud * 0.72);
      } else if (uKind == 1) {
        float line = abs(fract(q.y * 5.5 + 0.02 * fbm(s * 3.0)) - 0.5);
        col = mix(uA, uAir, fbm(s * 2.4)); col = mix(uB, col, smoothstep(0.035, 0.10, line));
        col = mix(col, vec3(0.72, 0.36, 0.28), (1.0 - smoothstep(0.012, 0.03, abs(q.x + 0.42))) * 0.75);
      } else if (uKind == 2) {
        float ridge = 1.0 - abs(2.0 * fbm(s * 2.7) - 1.0); float crack = smoothstep(0.90, 0.985, ridge);
        col = mix(mix(uA, uAir, fbm(s * 1.4)), uB, crack * 0.9);
      } else if (uKind == 3) {
        vec3 w = s * 1.7 + 1.5 * vec3(fbm(s * 1.3), fbm(s * 1.3 + 5.2), fbm(s * 1.3 + 9.1)); float m = fbm(w);
        col = mix(uB, uA, smoothstep(0.34, 0.58, m)); col = mix(col, uAir, smoothstep(0.58, 0.76, m) * 0.8);
      } else if (uKind == 4) {
        // A lit-up world: towns strung along a grid, brightest where the star doesn't reach.
        float plate = fbm(s * 3.0); col = mix(uA * 0.82, uB, plate);
        vec2 uv = vec2(atan(q.x, q.z) * 4.2, asin(clamp(q.y, -1.0, 1.0)) * 4.6);
        vec2 g = abs(fract(uv) - 0.5); float road = max(smoothstep(0.455, 0.49, g.x), smoothstep(0.455, 0.49, g.y));
        float town = smoothstep(0.46, 0.66, fbm(s * 2.1 + 3.0));
        vec2 fine = fract(uv * 7.0); float dots = step(0.62, h1(floor(uv * 7.0) + 2.0)) * (1.0 - smoothstep(0.16, 0.36, length(fine - 0.5)));
        glow = road * 0.30 + town * dots * 1.15; col = mix(col, uB * 1.2, road * 0.3);
      } else if (uKind == 5) {
        float y = q.y * 4.4 + 0.75 * (fbm(s * vec3(1.6, 5.0, 1.6)) - 0.5); float b = fbm(vec3(0.4, y * 1.5, uSeed));
        col = mix(uB, uA, smoothstep(0.32, 0.56, b)); col = mix(col, uAir, smoothstep(0.56, 0.72, b) * 0.85);
      } else if (uKind == 6) {
        float m = fbm(s * 2.6); col = mix(uB, uA, smoothstep(0.30, 0.62, m)); col = mix(col, uAir, smoothstep(0.62, 0.82, m) * 0.7);
        for (int k = 0; k < 2; k++) {
          float f = k == 0 ? 2.6 : 5.6; vec3 c = floor(s * f); float best = 9.0;
          for (int i = 0; i < 8; i++) { vec3 e = c + vec3(i & 1, (i >> 1) & 1, (i >> 2) & 1) - 0.5 + 0.5 * step(0.5, fract(s * f)) - 0.5; vec3 id = floor(e + 0.5); vec3 at = id + 0.5 + 0.5 * (vec3(h3(id), h3(id + 3.0), h3(id + 8.0)) - 0.5); best = min(best, length(s * f - at)); }
          float bowl = smoothstep(0.34, 0.26, best), rim = smoothstep(0.05, 0.0, abs(best - 0.34));
          col *= 1.0 - bowl * 0.30; col += uAir * rim * 0.16;
        }
      } else if (uKind == 7) {
        // Grooves, like a record's: fine rings round the pole, wider bands under them.
        float y = acos(clamp(q.y, -1.0, 1.0)); float b = fbm(vec3(y * 3.4, 0.6, uSeed + 0.15 * fbm(s * 2.0)));
        col = mix(uB, uA, smoothstep(0.30, 0.60, b)); col = mix(col, uAir, smoothstep(0.58, 0.74, b) * 0.6);
        float fine = 0.5 + 0.5 * sin(y * 74.0); col *= 0.88 + 0.16 * fine * smoothstep(26.0, 70.0, uR);
      } else if (uKind == 8) {
        vec2 uv = v * (0.42 + 0.06 * d * d); uv.x /= max(uTexAsp, 1.0); uv.y *= min(uTexAsp, 1.0); col = texture(uTex, uv + 0.5).rgb;
      } else { col = mix(uB, uA, 0.4 + 0.6 * n3(s * 3.0)); }
    } else col = uGround;
    float lam = dot(n, L), day = smoothstep(-0.16, 0.92, lam);
    float amb = uDark > 0.5 ? 0.075 : 0.34;
    vec3 shaded = col * mix(amb, 1.16, day);
    float g3 = dot(shaded, vec3(0.3, 0.59, 0.11));
    shaded = mix(vec3(g3), shaded, clamp(0.5 + 0.55 * uLit, 0.0, 1.12)) * (uDark > 0.5 ? mix(0.5, 1.08, clamp(uLit, 0.0, 1.0)) : mix(0.94, 1.02, uLit));
    if (uDark < 0.5) shaded = mix(uGround, shaded, mix(0.62, 1.0, clamp(uLit, 0.0, 1.0)));
    shaded += glowCol * glow * (1.0 - day * 0.8) * mix(0.35, 1.0, uLit) * (uDark > 0.5 ? 1.0 : 0.7);
    float rim = pow(1.0 - n.z, 3.2); shaded = mix(shaded, uAir * (uDark > 0.5 ? 1.0 : 1.05), rim * day * 0.55 * clamp(uLit, 0.3, 1.0));
    // Landed: the page's own plain colour, with the air along the horizon.
    float e = max(0.0, 1.0 - d) * uR;
    vec3 land = uGround + (uDark > 0.5 ? uAir * (0.42 * exp(-e / 2.2) + 0.085 * exp(-e / 70.0) + 0.03 * exp(-e / 340.0)) : (uA - uGround) * (0.5 * exp(-e / 2.0) + 0.10 * exp(-e / 60.0)));
    land += (h1(gl_FragCoord.xy * 0.71) - 0.5) / 170.0;
    res = vec4(mix(shaded, land, uSettle), 1.0) * disc;
  }
  // The air outside the disc, on the side the light's on.
  if (uKind != 9 && d > 1.0 - aa) {
    float out1 = (d - 1.0) * mix(1.0, uR / 150.0, uSettle);
    float side = mix(0.12 + 0.88 * smoothstep(-0.5, 0.9, dot(normalize(v), normalize(uL + 1e-4))), 0.75, uSettle);
    float hz = exp(-max(out1, 0.0) * 7.5) * side * (uDark > 0.5 ? 0.42 : 0.30) * mix(0.35, 1.0, clamp(uLit, 0.0, 1.0));
    vec3 airC = uDark > 0.5 ? uAir : uA; res += vec4(airC * hz * (uDark > 0.5 ? 0.6 : 1.0), hz * (uDark > 0.5 ? 0.35 : 1.0)) * (1.0 - disc);
  }
  if (uRing > 0.0) {
    float t = -0.30; vec2 q = mat2(cos(t), -sin(t), sin(t), cos(t)) * v; q.y /= 0.30; float r = length(q);
    float band = smoothstep(1.36, 1.40, r) * (1.0 - smoothstep(2.02, 2.08, r));
    float grain = 0.45 + 0.55 * n3(vec3(r * 26.0, 1.0, 2.0)); grain *= 1.0 - 0.85 * smoothstep(0.035, 0.0, abs(r - 1.74));
    float front = q.y > 0.0 ? 1.0 : 1.0 - disc;
    // The body's own shadow falls across the far side from the star.
    float shade = 1.0 - 0.72 * smoothstep(0.25, -0.1, dot(normalize(v), normalize(uL + 1e-4)) + 0.55) ;
    float al = band * grain * 0.78 * front * uRing * mix(0.45, 1.0, clamp(uLit, 0.0, 1.0));
    vec3 rc = mix(uB, uAir, grain) * shade * (uDark > 0.5 ? 1.0 : 0.92);
    res = vec4(rc * al, al) + res * (1.0 - al);
  }
  o = res * uAlpha;
}`;

const cache = new Map<string, [number, number, number]>();
function rgb(hex: string): [number, number, number] {
  let c = cache.get(hex);
  if (!c) cache.set(hex, (c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]));
  return c;
}

type Prog = { p: WebGLProgram; u: (name: string) => WebGLUniformLocation | null };

export class Planets {
  private gl: WebGL2RenderingContext;
  private sky: Prog;
  private ball: Prog;
  private buf: WebGLBuffer | null;
  private vao: WebGLVertexArrayObject | null;
  private tex: WebGLTexture | null;
  private asp = 1;
  private dpr = 1;

  /** Throws when the browser can't draw it; the map then shows plain discs (orbit.css, data-flat). */
  constructor(private canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, powerPreference: 'low-power' });
    if (!gl || gl.isContextLost()) throw new Error('No WebGL2');
    this.gl = gl;
    this.sky = this.program(SKY_FRAG);
    this.ball = this.program(BALL_FRAG);
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    this.buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([120, 126, 132, 255]));
  }

  private program(frag: string): Prog {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      gl.attachShader(p, s);
      gl.deleteShader(s);
    }
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
      const why = gl.getAttachedShaders(p)?.map((s) => gl.getShaderInfoLog(s)).join('\n');
      throw new Error(`Orbit map: ${gl.getProgramInfoLog(p) || why}`);
    }
    const at = new Map<string, WebGLUniformLocation | null>();
    return { p, u: (name) => (at.has(name) ? at.get(name)! : (at.set(name, gl.getUniformLocation(p, name)), at.get(name)!)) };
  }

  /** The photo the Photos body wears. */
  photo(img: HTMLImageElement) {
    const gl = this.gl;
    // Small: it's never shown bigger than a hand before the photo itself takes over.
    const c = document.createElement('canvas');
    c.width = c.height = 512;
    c.getContext('2d')!.drawImage(img, 0, 0, 512, 512);
    this.asp = img.naturalWidth / Math.max(1, img.naturalHeight);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  }

  /** Sizes the canvas for a window of `w` by `h`. Past 1.75 pixels to one, sharper can't be seen and costs a lot. */
  resize(w: number, h: number) {
    this.dpr = Math.min(1.75, window.devicePixelRatio || 1, 3200 / Math.max(w, h, 1));
    const cw = Math.max(1, Math.round(w * this.dpr));
    const ch = Math.max(1, Math.round(h * this.dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
  }

  draw(f: Frame) {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    const s = this.sky;
    gl.useProgram(s.p);
    gl.uniform2f(s.u('uView'), f.w, f.h);
    gl.uniform2f(s.u('uC'), f.w / 2, f.h / 2);
    gl.uniform2f(s.u('uExt'), f.w / 2, f.h / 2);
    gl.uniform1f(s.u('uDpr'), this.dpr);
    gl.uniform1f(s.u('uT'), f.t);
    gl.uniform1f(s.u('uDark'), f.dark ? 1 : 0);
    gl.uniform1f(s.u('uStar'), f.star);
    gl.uniform3f(s.u('uCam'), f.cam.x, f.cam.y, f.cam.z);
    gl.uniform3f(s.u('uSky'), ...rgb(f.sky));
    gl.uniform3f(s.u('uField'), f.field.ex, f.field.ey, f.field.inner);
    gl.uniform2f(s.u('uLook'), f.look.x, f.look.y);
    gl.uniform2f(s.u('uPulls'), NEAR, SOON);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    const b = this.ball;
    gl.useProgram(b.p);
    gl.uniform2f(b.u('uView'), f.w, f.h);
    gl.uniform1f(b.u('uDpr'), this.dpr);
    gl.uniform1f(b.u('uDark'), f.dark ? 1 : 0);
    gl.uniform1i(b.u('uTex'), 0);
    for (const x of f.spheres) {
      // Its air reaches further out than it does, and a ring further still. Landed, the air is a set height of sky.
      const ext = x.ring ? x.r * 2.15 : x.surface === 'moon' ? x.r + 2 : x.r * 1.7;
      if (x.r < 0.4 || x.x + ext < 0 || x.x - ext > f.w || x.y + ext < 0 || x.y - ext > f.h) continue;
      const len = Math.hypot(x.lx, x.ly) || 1;
      gl.uniform2f(b.u('uC'), x.x, x.y);
      gl.uniform2f(b.u('uExt'), ext, ext);
      gl.uniform1f(b.u('uR'), x.r);
      gl.uniform2f(b.u('uL'), x.lx / len, x.ly / len);
      gl.uniform1i(b.u('uKind'), KINDS[x.surface]);
      gl.uniform3f(b.u('uA'), ...rgb(x.colours[0]));
      gl.uniform3f(b.u('uB'), ...rgb(x.colours[1]));
      gl.uniform3f(b.u('uAir'), ...rgb(x.colours[2]));
      gl.uniform3f(b.u('uGround'), ...rgb(x.ground));
      gl.uniform1f(b.u('uSpin'), x.spin);
      gl.uniform1f(b.u('uLit'), x.lit);
      gl.uniform1f(b.u('uSettle'), x.settle);
      gl.uniform1f(b.u('uSeed'), x.seed);
      gl.uniform1f(b.u('uAlpha'), x.alpha ?? 1);
      gl.uniform1f(b.u('uRing'), x.ring ? 1 - x.settle : 0);
      gl.uniform1f(b.u('uTexAsp'), this.asp);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
  }

  dispose() {
    const gl = this.gl;
    gl.deleteProgram(this.sky.p);
    gl.deleteProgram(this.ball.p);
    gl.deleteBuffer(this.buf);
    gl.deleteVertexArray(this.vao);
    gl.deleteTexture(this.tex);
  }
}
