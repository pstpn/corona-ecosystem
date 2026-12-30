const flame = [3.5, 4.2, 5.55, 1.2, 0.9, 0.4];
function ringPalette() {
  let down = false;
  const spectrum = [
    [0.4, 3.8, 8, 2.4, 0.15, 0],
    [0.23, 6, 3.95, 1.9, 0.12, 0.9],
    [3.1, 1.05, 7.85, 1.1, 0.98, 0],
    [7.2, 1.05, 3.55, 0.14, 1.58, 1.28],
  ];
  const shade = [...flame];
  let blendColor = 0;
  return (now, started, dt, held, paused) => {
    if (held) {
      const u = paused ? 0 : Math.max(0, now - started) / 2350;
      const i = Math.floor(u) % spectrum.length,
        frac = u - Math.floor(u);
      const v = frac * frac * (3 - 2 * frac);
      if (!down) blendColor = 0.46;
      blendColor = paused ? 1 : 1 - (1 - blendColor) * Math.exp(-dt * 12);
      for (let k = 0; k < 6; k++)
        shade[k] = spectrum[i][k] * (1 - v) + spectrum[(i + 1) % spectrum.length][k] * v;
    } else blendColor = paused ? 0 : blendColor * Math.exp(-dt * 4.2);
    down = held;
    if (blendColor < 0.001) return flame;
    return flame.map((c, k) => c + (shade[k] - c) * blendColor);
  };
}

// A closed family of twisted filaments. One draw call traces the filaments,
// another distributes bright, drifting embers around their paths.
function makeLight(canvas, target = canvas, options = {}) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: 'low-power',
  });
  if (!gl) return options.poster ? null : drawFallback(canvas, target);
  const program = (vertex, fragment) => {
    const p = gl.createProgram();
    for (const [kind, src] of [
      [gl.VERTEX_SHADER, vertex],
      [gl.FRAGMENT_SHADER, fragment],
    ]) {
      const s = gl.createShader(kind);
      gl.shaderSource(s, '#version 300 es\nprecision highp float; precision highp int;\n' + src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
    return p;
  };
  const filaments = program(
    `
 uniform float t,force,pulse,scale,ratio,lines;
 uniform int sparks;
 uniform vec2 center,tilt;
 out float power;
 float hash(float n){return fract(sin(mod(n,6523.0)*17.817)*17352.12);}
 void main(){
   bool ember=sparks==1;
   float id=float(gl_InstanceID);
   float n=float(gl_VertexID);
   float seed=ember?mod(n,3201.)+floor(n/3201.)*39.12:id;
   float s=ember?hash(seed+27.1):id/lines;
   float a=6.2831853*(ember?hash(seed+11.)+t*(.018+.016*s):n/480.);
   float g=hash(seed+19.);
   float fuzz=hash(seed+3.)-.5;
   float v=6.2831853*s+t*.42+.13*fuzz;
   float b=a-.24*t;
   float phase=v+2.*a+.65*sin(3.*b+v*.0)+.7*cos(b+.9*t);
   float swell=.77+.28*sin(3.*a-.61*t+1.)+.19*sin(5.*a+.45*t)+.06*sin(9.*a-t);
   float w=(.28-.13*force)*swell;
   float r=.81+.055*sin(3.*b+.5)+.047*cos(2.*a+t*.4)+.036*sin(5.*a+t*.5);
   r+=w*(.8*cos(phase)+.23*sin(phase*3.+4.*a+t)+.17*sin(phase*5.-3.*a-t));
   r+=.025*sin(9.*a+v*6.+t)+.018*cos(13.*a+v*9.-t);
   r+=fuzz*(.022+.14*pow(g,4.))+.012*sin(22.*a+v*10.+2.*t)*g;
   float z=w*sin(phase)+.18*cos(2.*a-.5*t)+.06*sin(5.*a+v*4.+t);
   float drift=fract(hash(seed+77.)+t*.078);
   if(ember){
    r+=pow(drift,3.)*(g-.28)*1.45+.06*fuzz;
    z+=.58*fuzz*drift;
   }
   r*=1.-.17*force+.17*pulse*(ember?1.+drift:1.);
   vec3 p=vec3(r*cos(a),r*sin(a),z);
   float angle=.70+.085*sin(t*.4)+tilt.y*.16;
   p.yz=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*p.yz;
   p.x+=tilt.x*.45*p.z;
   float spin=.165+.075*cos(.23*t)+tilt.x*.06;
   p.xy=mat2(cos(spin),sin(spin),-sin(spin),cos(spin))*p.xy;
   p.xy*=scale/(1.-.21*p.z);
   gl_Position=vec4(center+p.xy*vec2(1./ratio,1.),0.,1.);
   power=(.023+.019*sin(2.*v+3.*a-t)+.014*pow(g,8.))*(.75+.51*p.z);
   if(ember){
    power=(.04+.76*pow(hash(seed+2.),5.))*(1.-drift*.85);
    gl_PointSize=1.+2.6*pow(hash(seed+1.),10.);
   }
   power*=1.+force*.9+pulse*.7;
 }`,
    `
 in float power;
 uniform int sparks;
 out vec4 light;
 void main(){
   float a=power;
   if(sparks==1)a*=1.-smoothstep(.15,.55,length(gl_PointCoord-.5));
   light=vec4(a,0.,0.,1.);
 }`
  );
  const tone = program(
    `
 out vec2 uv;
 void main(){
   uv=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
   gl_Position=vec4(uv*2.-1.,0.,1.);
 }`,
    `
 uniform sampler2D ink;
 uniform vec3 primary, secondary;
 uniform float force,pulse;
 in vec2 uv;
 out vec4 color;
 float level(float lod){return textureLod(ink,uv,lod).r;}
 void main(){
   float fine=level(0.);
   float glow=level(2.2)*.49+level(4.1)*.52+level(5.8)*.57+level(7.7)*.55;
   float x=fine*1.14+glow*.52;
   float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))))-.5;
   vec3 c=1.-exp(-x*primary-x*x*secondary);
   c+=glow*primary*.055;
   c+=grain*(.018+.063*min(glow,1.));
   // Fade the last samples at every edge, including the mipmapped glow.
   vec2 rim=smoothstep(vec2(0.),vec2(.085,.12),min(uv,1.-uv));
   color=vec4(c*(rim.x*rim.y),1.);
 }`
  );
  const texture = gl.createTexture(),
    buffer = gl.createFramebuffer();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  for (const axis of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
    gl.texParameteri(gl.TEXTURE_2D, axis, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
  const primary = gl.getUniformLocation(tone, 'primary'),
    secondary = gl.getUniformLocation(tone, 'secondary');
  const locations = {};
  for (const key of ['lines', 't', 'force', 'pulse', 'tilt', 'center', 'scale', 'ratio', 'sparks'])
    locations[key] = gl.getUniformLocation(filaments, key);
  return (time, x, y, f, p, palette = flame) => {
    const width = target.clientWidth,
      height = canvas.clientHeight;
    // The hero has extra canvas above and below its hit area. Keep the
    // projection in the original coordinates when the viewport changes.
    const viewHeight = target.clientHeight;
    if (!width || !height || !viewHeight) return;
    const compact = options.compact && Math.min(width, viewHeight) < 210;
    const d = Math.min(
      compact ? 2 : devicePixelRatio || 1,
      compact ? 2 : options.pixelRatio || 1.25,
      Math.sqrt(1150000 / (width * height))
    );
    const W = Math.round(width * d),
      H = Math.round(height * d),
      ratio = W / H;
    if (canvas.width !== W || canvas.height !== H) {
      canvas.width = W;
      canvas.height = H;
      gl.viewport(0, 0, W, H);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, W, H, 0, gl.RED, gl.UNSIGNED_BYTE, null);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
    gl.useProgram(filaments);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.uniform1f(locations.t, time);
    gl.uniform1f(locations.force, f);
    gl.uniform1f(locations.pulse, p);
    gl.uniform2f(locations.center, 0, 0.0);
    gl.uniform2f(locations.tilt, x, y);
    gl.uniform1f(locations.ratio, ratio);
    const scale = options.scale
      ? options.scale * Math.min(viewHeight, width)
      : Math.min(viewHeight * 0.992, width * 0.84);
    gl.uniform1f(locations.scale, scale / height);
    // At thumbnail size the full ring concentrates too much additive light
    // in the same pixels. Use fewer, sharper strands only in the workspace.
    const lines = compact
      ? Math.max(56, Math.round(Math.min(width, viewHeight) * d * 0.68))
      : Math.max(210, Math.min(665, Math.round(Math.min(width, viewHeight) * d * 1.01)));
    gl.uniform1f(locations.lines, lines);
    gl.uniform1i(locations.sparks, 0);
    gl.drawArraysInstanced(gl.LINE_STRIP, 0, 481, lines);
    gl.uniform1i(locations.sparks, 1);
    gl.drawArrays(gl.POINTS, 0, Math.floor(lines * 44));
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.useProgram(tone);
    gl.uniform3fv(primary, palette.slice(0, 3));
    gl.uniform3fv(secondary, palette.slice(3));
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
}

// CPU path for systems without WebGL. Cache the harmonics of the circle
// once, then rotate the three waves per strand instead of per sample.
function drawFallback(canvas, target = canvas) {
  const ctx = canvas.getContext('2d', { alpha: true });
  const tau = Math.PI * 2;
  const count = 140,
    steps = 152;
  const basis = Array.from({ length: steps }, (_, j) => {
    const a = (tau * j) / steps;
    return {
      x: Math.cos(a),
      y: Math.sin(a),
      s2: Math.sin(2 * a),
      c2: Math.cos(2 * a),
      c3: Math.cos(3 * a),
      s3: Math.sin(3 * a),
      s7: Math.sin(7 * a),
      c7: Math.cos(7 * a),
    };
  });
  return (t, x, y, f, p, palette = flame) => {
    const width = target.clientWidth,
      height = target.clientHeight;
    if (!width || !height || !ctx) return;
    const density = Math.min(1, 640 / Math.max(width, height));
    const w = Math.round(width * density),
      h = Math.round(height * density);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w * 0.5, h * 0.5);
    ctx.rotate(-0.165 - 0.075 * Math.cos(0.23 * t) - x * 0.06);
    ctx.scale(1, 0.8 + y * 0.1);
    ctx.globalCompositeOperation = 'lighter';
    const radius = Math.min(w, h) * (1 - f * 0.22 + p * 0.17);
    ctx.lineWidth = Math.max(0.68, density);
    const rgb = palette.slice(0, 3).map((v) => Math.round(Math.min(255, 44 + 36 * v)));
    ctx.strokeStyle = 'rgba(' + rgb.join(',') + ',' + (0.139 + f * 0.095) + ')';
    for (let i = 0; i < count; i++) {
      const v = (i * tau) / count;
      const a = v + t * 0.3,
        b = 4 * v - t * 0.6,
        c = 8 * v + t;
      const ca = 0.088 * Math.cos(a),
        sa = 0.088 * Math.sin(a);
      const cb = 0.055 * Math.cos(b),
        sb = 0.055 * Math.sin(b);
      const cc = 0.02 * Math.cos(c),
        sc = 0.02 * Math.sin(c);
      ctx.beginPath();
      for (const q of basis) {
        const r = radius * (0.347 + q.s2 * ca + q.c2 * sa + q.c3 * cb - q.s3 * sb + q.s7 * cc + q.c7 * sc);
        ctx.lineTo(q.x * r, q.y * r);
      }
      ctx.closePath();
      ctx.stroke();
    }
    ctx.restore();
  };
}
