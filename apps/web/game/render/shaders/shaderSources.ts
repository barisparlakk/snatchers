export const GOLD_MUTATION_FRAG = `
#define SHADER_NAME SNATCHERS_GOLD_FS
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D uMainSampler;
uniform float uTime;

varying vec2 outTexCoord;
varying float outTintEffect;
varying vec4 outTint;

void main ()
{
    vec4 tex = texture2D(uMainSampler, outTexCoord);
    if (tex.a <= 0.001) {
        gl_FragColor = vec4(0.0);
        return;
    }

    vec3 straight = tex.rgb / max(tex.a, 0.001);
    float luma = dot(straight, vec3(0.299, 0.587, 0.114));

    // Preserve dark vinyl-ink outlines while turning body into burnished 24K gold
    float outlineMask = smoothstep(0.07, 0.24, luma);
    float highlightMask = smoothstep(0.78, 0.98, luma);

    vec3 bronzeInk = vec3(0.15, 0.10, 0.04);
    vec3 deepGold = vec3(0.68, 0.41, 0.06);
    vec3 midGold = vec3(0.98, 0.77, 0.18);
    vec3 brightGold = vec3(1.00, 0.96, 0.70);

    vec3 goldRamp = mix(deepGold, midGold, smoothstep(0.16, 0.62, luma));
    goldRamp = mix(goldRamp, brightGold, smoothstep(0.58, 0.94, luma));

    // Travelling diagonal metallic specular sheen
    float band = sin((gl_FragCoord.x * 0.055 - gl_FragCoord.y * 0.045) - uTime * 2.8);
    float glint = pow(max(0.0, band), 10.0) * 0.45 * outlineMask;

    vec3 shaded = mix(bronzeInk, goldRamp, outlineMask);
    shaded = mix(shaded, vec3(1.0, 0.99, 0.92), highlightMask * 0.55);
    shaded = clamp(shaded + vec3(1.0, 0.94, 0.68) * glint, 0.0, 1.0);

    vec3 finalRgb = shaded * outTint.bgr;
    float outAlpha = tex.a * outTint.a;
    gl_FragColor = vec4(finalRgb * outAlpha, outAlpha);
}
`;

export const DIAMOND_MUTATION_FRAG = `
#define SHADER_NAME SNATCHERS_DIAMOND_FS
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D uMainSampler;
uniform float uTime;

varying vec2 outTexCoord;
varying float outTintEffect;
varying vec4 outTint;

float facetHash(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
}

void main ()
{
    vec4 tex = texture2D(uMainSampler, outTexCoord);
    if (tex.a <= 0.001) {
        gl_FragColor = vec4(0.0);
        return;
    }

    vec3 straight = tex.rgb / max(tex.a, 0.001);
    float luma = dot(straight, vec3(0.299, 0.587, 0.114));
    float outlineMask = smoothstep(0.07, 0.24, luma);

    // Triangular crystalline facet pattern in screen coordinates
    vec2 p = gl_FragCoord.xy * 0.14;
    vec2 cell = floor(p);
    vec2 local = fract(p);
    float tri = step(local.x + local.y, 1.0);
    float facetId = facetHash(cell + vec2(tri * 13.7, tri * 7.3));

    float pulse = 0.5 + 0.5 * sin(uTime * 3.4 + facetId * 6.28318);
    float facetLight = mix(-0.14, 0.22, facetId) + pow(pulse, 6.0) * 0.34;

    vec3 sapphireInk = vec3(0.08, 0.14, 0.26);
    vec3 deepCrystal = vec3(0.22, 0.60, 0.88);
    vec3 iceCyan = vec3(0.60, 0.92, 1.00);
    vec3 pureDiamond = vec3(0.96, 0.99, 1.00);

    vec3 crystal = mix(deepCrystal, iceCyan, smoothstep(0.18, 0.65, luma));
    crystal = mix(crystal, pureDiamond, smoothstep(0.62, 0.94, luma));

    // Subtle prismatic refraction tint along facet angles
    vec3 prism = vec3(
        0.08 * sin(facetId * 12.0 + uTime * 2.0),
        0.04 * cos(facetId * 9.0 - uTime * 1.5),
        0.10 * sin(facetId * 15.0 + 2.0)
    );

    // Crisp travelling sparkle glints
    float wave = sin((gl_FragCoord.x * 0.07 + gl_FragCoord.y * 0.06) - uTime * 3.6);
    float sparkle = pow(max(0.0, wave), 14.0) * step(0.62, facetId) * 0.65;

    vec3 shaded = mix(sapphireInk, crystal + vec3(facetLight) + prism, outlineMask);
    shaded = clamp(shaded + vec3(sparkle * outlineMask), 0.0, 1.0);

    vec3 finalRgb = shaded * outTint.bgr;
    float outAlpha = tex.a * outTint.a;
    gl_FragColor = vec4(finalRgb * outAlpha, outAlpha);
}
`;

export const RAINBOW_MUTATION_FRAG = `
#define SHADER_NAME SNATCHERS_RAINBOW_FS
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

uniform sampler2D uMainSampler;
uniform float uTime;

varying vec2 outTexCoord;
varying float outTintEffect;
varying vec4 outTint;

vec3 rgb2hsv(vec3 c) {
    vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x - min(q.w, q.y);
    float e = 1.0e-10;
    return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 hsv2rgb(vec3 c) {
    vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
    vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
    return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}

void main ()
{
    vec4 tex = texture2D(uMainSampler, outTexCoord);
    if (tex.a <= 0.001) {
        gl_FragColor = vec4(0.0);
        return;
    }

    vec3 straight = tex.rgb / max(tex.a, 0.001);
    vec3 hsv = rgb2hsv(straight);

    // Keep dark outlines crisp and white eye catchlights neutral
    float outlineMask = smoothstep(0.10, 0.28, hsv.z);
    float whiteMask = smoothstep(0.86, 0.96, hsv.z) * (1.0 - smoothstep(0.06, 0.24, hsv.y));

    float spatialWave = (gl_FragCoord.x + gl_FragCoord.y * 0.65) * 0.005;
    float shiftedHue = fract(hsv.x * 0.35 + spatialWave - uTime * 0.42);
    float boostedSat = clamp(max(hsv.y, 0.72), 0.0, 0.92);
    float boostedVal = clamp(mix(hsv.z, 0.96, 0.28), 0.0, 1.0);

    vec3 prismColor = hsv2rgb(vec3(shiftedHue, boostedSat, boostedVal));
    vec3 shaded = mix(straight, prismColor, outlineMask * (1.0 - whiteMask));

    // Iridescent highlight pulse
    float shimmer = 0.06 * (0.5 + 0.5 * sin(uTime * 5.0 + spatialWave * 6.28318));
    shaded = clamp(shaded + vec3(shimmer * outlineMask), 0.0, 1.0);

    vec3 finalRgb = shaded * outTint.bgr;
    float outAlpha = tex.a * outTint.a;
    gl_FragColor = vec4(finalRgb * outAlpha, outAlpha);
}
`;
