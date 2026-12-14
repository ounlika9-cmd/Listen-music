/**
 * SoraSound Pro Studio STFT Spectral Karaoke AudioWorkletProcessor
 *
 * Replaces naive (L - R) mono vocal cancellation with a real-time 2048-point
 * 75%-overlap Short-Time Fourier Transform (STFT) vocal suppressor:
 *  1. Adaptive L/R Center Balance tracking (cancels slightly off-center vocals)
 *  2. Phase + Amplitude Center-Dominance Soft Masking (Wiener-style, temporally smoothed)
 *  3. Multi-band vocal envelope:
 *       - < 165 Hz: 100% preserved punchy kick & bass (zero phase-hole)
 *       - 250–4,500 Hz: deep vocal fundamental & formant suppression
 *       - > 8,000 Hz: preserves hi-hats, cymbals, and studio shimmer/air
 *  4. Vocal Reverb Suppression in Deep Cut mode (tames ghostly stereo vocal tails)
 *  5. Adaptive Side-Channel Instrumental Loudness Recovery (prevents -15 dB drop on narrow ballads)
 *  6. True Stereo Reconstruction (L_out = M_out + S_out, R_out = M_out - S_out)
 */

const FFT_SIZE = 2048;
const HALF_N = FFT_SIZE >> 1;
const HOP_SIZE = 512;

function buildBitReverseTable(n) {
  const rev = new Uint16Array(n);
  const bits = Math.round(Math.log2(n));
  for (let i = 0; i < n; i += 1) {
    let x = i;
    let y = 0;
    for (let b = 0; b < bits; b += 1) {
      y = (y << 1) | (x & 1);
      x >>= 1;
    }
    rev[i] = y;
  }
  return rev;
}

function buildTwiddleTables(n) {
  const cos = new Float32Array(n >> 1);
  const sin = new Float32Array(n >> 1);
  for (let i = 0; i < n >> 1; i += 1) {
    const angle = (-2 * Math.PI * i) / n;
    cos[i] = Math.cos(angle);
    sin[i] = Math.sin(angle);
  }
  return { cos, sin };
}

function buildSineWindow(n) {
  const win = new Float32Array(n);
  for (let i = 0; i < n; i += 1) {
    win[i] = Math.sin((Math.PI * (i + 0.5)) / n);
  }
  return win;
}

const BIT_REV = buildBitReverseTable(FFT_SIZE);
const TWIDDLE = buildTwiddleTables(FFT_SIZE);
const SINE_WIN = buildSineWindow(FFT_SIZE);

function fftInPlace(re, im, inverse) {
  const n = FFT_SIZE;
  for (let i = 0; i < n; i += 1) {
    const j = BIT_REV[i];
    if (j > i) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  const cosTbl = TWIDDLE.cos;
  const sinTbl = TWIDDLE.sin;
  const sign = inverse ? -1 : 1;

  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let j = 0; j < halfLen; j += 1) {
        const twIdx = j * step;
        const wr = cosTbl[twIdx];
        const wi = sign * sinTbl[twIdx];
        const uIdx = i + j;
        const vIdx = uIdx + halfLen;
        const vr = re[vIdx] * wr - im[vIdx] * wi;
        const vi = re[vIdx] * wi + im[vIdx] * wr;
        re[vIdx] = re[uIdx] - vr;
        im[vIdx] = im[uIdx] - vi;
        re[uIdx] += vr;
        im[uIdx] += vi;
      }
    }
  }

  if (inverse) {
    const invN = 1 / n;
    for (let i = 0; i < n; i += 1) {
      re[i] *= invN;
      im[i] *= invN;
    }
  }
}

function raisedCosine(x) {
  const t = Math.max(0, Math.min(1, x));
  return 0.5 - 0.5 * Math.cos(Math.PI * t);
}

class KaraokeSpectralProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      {
        name: 'vocalCut',
        defaultValue: 0.92,
        minValue: 0,
        maxValue: 1,
        automationRate: 'k-rate',
      },
      {
        name: 'deepCut',
        defaultValue: 0,
        minValue: 0,
        maxValue: 1,
        automationRate: 'k-rate',
      },
      {
        name: 'stereoWidth',
        defaultValue: 1.15,
        minValue: 0.7,
        maxValue: 1.6,
        automationRate: 'k-rate',
      },
    ];
  }

  constructor() {
    super();
    this.sr = typeof sampleRate === 'number' && sampleRate > 0 ? sampleRate : 44100;

    this.inL = new Float32Array(FFT_SIZE);
    this.inR = new Float32Array(FFT_SIZE);
    this.hopFill = 0;

    this.olaL = new Float32Array(FFT_SIZE);
    this.olaR = new Float32Array(FFT_SIZE);
    this.readyL = new Float32Array(HOP_SIZE);
    this.readyR = new Float32Array(HOP_SIZE);
    this.readyPos = 0;

    this.re = new Float32Array(FFT_SIZE);
    this.im = new Float32Array(FFT_SIZE);
    this.outRe = new Float32Array(FFT_SIZE);
    this.outIm = new Float32Array(FFT_SIZE);

    this.vocalMaskSmooth = new Float32Array(HALF_N + 1);
    this.vocalWeight = new Float32Array(HALF_N + 1);
    this.sideBoostWeight = new Float32Array(HALF_N + 1);
    this.reverbBand = new Uint8Array(HALF_N + 1);

    this.balRatio = 1.0;
    this.sideMakeup = 1.6;

    this.#initFrequencyTables();

    this.port.onmessage = (event) => {
      if (event?.data?.type === 'reset') {
        this.balRatio = 1.0;
        this.sideMakeup = 1.6;
        this.vocalMaskSmooth.fill(0);
        this.inL.fill(0);
        this.inR.fill(0);
        this.olaL.fill(0);
        this.olaR.fill(0);
        this.readyL.fill(0);
        this.readyR.fill(0);
        this.hopFill = 0;
        this.readyPos = 0;
      }
    };
  }

  #initFrequencyTables() {
    const binHz = this.sr / FFT_SIZE;
    for (let k = 0; k <= HALF_N; k += 1) {
      const f = k * binHz;

      // Vocal suppression weight: keep sub-bass (<165 Hz) intact, cut 250-4500 Hz hard, keep >8 kHz sparkle
      let w = 0;
      if (f < 165) {
        w = 0;
      } else if (f < 250) {
        w = 0.88 * raisedCosine((f - 165) / (250 - 165));
      } else if (f <= 4500) {
        w = 1.0;
      } else if (f <= 8000) {
        w = 1.0 - 0.65 * raisedCosine((f - 4500) / (8000 - 4500));
      } else {
        w = 0.35;
      }
      this.vocalWeight[k] = w;

      // Adaptive side-channel loudness recovery applies cleanly above 170 Hz
      let sw = 0;
      if (f < 165) {
        sw = 0;
      } else if (f < 300) {
        sw = raisedCosine((f - 165) / (300 - 165));
      } else if (f <= 10500) {
        sw = 1.0;
      } else {
        sw = 0.7;
      }
      this.sideBoostWeight[k] = sw;

      // Core stereo vocal reverb band: 320 Hz - 4,200 Hz
      this.reverbBand[k] = f >= 320 && f <= 4200 ? 1 : 0;
    }
  }

  #processStftFrame(vocalCut, deepCut, stereoWidth) {
    // Pack real Left + Right into one complex FFT: z[n] = L[n] + j*R[n] (2x faster!)
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const w = SINE_WIN[i];
      this.re[i] = this.inL[i] * w;
      this.im[i] = this.inR[i] * w;
    }

    fftInPlace(this.re, this.im, false);

    const binHz = this.sr / FFT_SIZE;
    const kLow = Math.max(1, Math.floor(250 / binHz));
    const kHigh = Math.min(HALF_N, Math.ceil(3600 / binHz));

    // 1) Adaptive L/R center balance & Mid/Side loudness tracking in vocal band
    let pL = 0;
    let pR = 0;
    let pMid = 0;
    let pSide = 0;

    for (let k = kLow; k <= kHigh; k += 1) {
      const nk = FFT_SIZE - k;
      const zr = this.re[k];
      const zi = this.im[k];
      const nzr = this.re[nk];
      const nzi = this.im[nk];
      const lr = 0.5 * (zr + nzr);
      const li = 0.5 * (zi - nzi);
      const rr = 0.5 * (zi + nzi);
      const ri = 0.5 * (nzr - zr);
      pL += lr * lr + li * li;
      pR += rr * rr + ri * ri;
    }

    if (pL + pR > 1e-4) {
      const instRatio = Math.sqrt((pR + 1e-12) / (pL + 1e-12));
      const clampedRatio = Math.max(0.75, Math.min(1.33, instRatio));
      this.balRatio = 0.965 * this.balRatio + 0.035 * clampedRatio;
    }

    const gL = Math.sqrt(this.balRatio);
    const gR = 1 / gL;

    for (let k = kLow; k <= kHigh; k += 1) {
      const nk = FFT_SIZE - k;
      const zr = this.re[k];
      const zi = this.im[k];
      const nzr = this.re[nk];
      const nzi = this.im[nk];
      const lr = 0.5 * (zr + nzr) * gL;
      const li = 0.5 * (zi - nzi) * gL;
      const rr = 0.5 * (zi + nzi) * gR;
      const ri = 0.5 * (nzr - zr) * gR;
      const mr = 0.5 * (lr + rr);
      const mi = 0.5 * (li + ri);
      const sr = 0.5 * (lr - rr);
      const si = 0.5 * (li - ri);
      pMid += mr * mr + mi * mi;
      pSide += sr * sr + si * si;
    }

    if (pMid > 1e-4) {
      // Recover instrumental loudness on narrow-stereo ballads without over-boosting wide mixes
      const rmsRatio = Math.sqrt((pMid + 1e-9) / (pSide + 1e-9));
      const targetMakeup = Math.max(1.15, Math.min(3.5, 0.72 + 0.44 * rmsRatio));
      this.sideMakeup = 0.985 * this.sideMakeup + 0.015 * targetMakeup;
    }

    const isDeep = deepCut >= 0.5;
    const gamma = isDeep ? 0.8 : 1.35;
    const cutBoost = isDeep ? 1.15 : 1.02;
    const midFloor = isDeep ? 0.006 : 0.018 + (1 - vocalCut) * 0.25;
    const reverbCutAmt = isDeep ? 0.48 : 0.2;
    const targetSideGain = (1 + vocalCut * (this.sideMakeup - 1)) * (1 + vocalCut * (stereoWidth - 1) * 0.45);

    // 2) Per-bin spectral center-vocal masking & true stereo reconstruction
    for (let k = 0; k <= HALF_N; k += 1) {
      const nk = k === 0 ? 0 : FFT_SIZE - k;
      const zr = this.re[k];
      const zi = this.im[k];
      const nzr = this.re[nk];
      const nzi = this.im[nk];

      const lr = 0.5 * (zr + nzr) * gL;
      const li = 0.5 * (zi - nzi) * gL;
      const rr = 0.5 * (zi + nzi) * gR;
      const ri = 0.5 * (nzr - zr) * gR;

      const mr = 0.5 * (lr + rr);
      const mi = 0.5 * (li + ri);
      const sr = 0.5 * (lr - rr);
      const si = 0.5 * (li - ri);

      const magL2 = lr * lr + li * li;
      const magR2 = rr * rr + ri * ri;
      const denom = magL2 + magR2 + 1e-12;

      // Exact algebraic center-dominance: (|M|^2 - |S|^2) / (|M|^2 + |S|^2) = 2 Re(L*conj(R)) / (|L|^2 + |R|^2)
      const dotLR = lr * rr + li * ri;
      const vRaw = dotLR > 0 ? Math.min(1, (2 * dotLR) / denom) : 0;

      // Fast attack to suppress vocal onsets, smooth release to avoid watery musical noise
      const prev = this.vocalMaskSmooth[k];
      const vSmooth = vRaw > prev ? 0.58 * vRaw + 0.42 * prev : 0.24 * vRaw + 0.76 * prev;
      this.vocalMaskSmooth[k] = vSmooth;

      const wf = this.vocalWeight[k];
      const sw = this.sideBoostWeight[k];

      let gM = 1.0;
      if (wf > 0 && vocalCut > 0) {
        const atten = Math.pow(vSmooth, gamma) * wf * vocalCut * cutBoost;
        gM = Math.max(midFloor, 1 - atten);
      }

      let gS = 1 + sw * (targetSideGain - 1);
      if (this.reverbBand[k] && vocalCut > 0 && vSmooth > 0.42) {
        // Softly tame ghostly stereo vocal reverb when lead vocal dominates this frequency bin
        const revFactor = (vSmooth - 0.42) / 0.58;
        gS *= 1 - reverbCutAmt * vocalCut * revFactor;
      }

      const outMr = mr * gM;
      const outMi = mi * gM;
      const outSr = sr * gS;
      const outSi = si * gS;

      const outLr = outMr + outSr;
      const outLi = outMi + outSi;
      const outRr = outMr - outSr;
      const outRi = outMi - outSi;

      // Repack Z_out[k] = L_out[k] + j * R_out[k] and conjugate mirror Z_out[N-k] = conj(L_out[k]) + j * conj(R_out[k])
      this.outRe[k] = outLr - outRi;
      this.outIm[k] = outLi + outRr;
      if (k > 0 && k < HALF_N) {
        this.outRe[nk] = outLr + outRi;
        this.outIm[nk] = outRr - outLi;
      }
    }

    fftInPlace(this.outRe, this.outIm, true);

    // 3) Overlap-add synthesis (Sine^2 sum over 4 hops = 2.0 exactly -> scale by 0.5 for unity gain)
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const w = SINE_WIN[i] * 0.5;
      this.olaL[i] += this.outRe[i] * w;
      this.olaR[i] += this.outIm[i] * w;
    }

    // Emit next HOP_SIZE ready samples and shift overlap buffer
    for (let i = 0; i < HOP_SIZE; i += 1) {
      this.readyL[i] = this.olaL[i];
      this.readyR[i] = this.olaR[i];
    }
    this.olaL.copyWithin(0, HOP_SIZE);
    this.olaR.copyWithin(0, HOP_SIZE);
    this.olaL.fill(0, FFT_SIZE - HOP_SIZE);
    this.olaR.fill(0, FFT_SIZE - HOP_SIZE);
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length === 0) return true;

    const outL = output[0];
    const outR = output[1] || output[0];
    const blockLen = outL.length;

    if (!input || input.length === 0) {
      outL.fill(0);
      if (outR !== outL) outR.fill(0);
      return true;
    }

    const inChL = input[0];
    const inChR = input[1] || input[0];
    const vocalCut = parameters.vocalCut[0];
    const deepCut = parameters.deepCut[0];
    const stereoWidth = parameters.stereoWidth[0];

    for (let i = 0; i < blockLen; i += 1) {
      // Shift one hop into input frame
      const writeIdx = FFT_SIZE - HOP_SIZE + this.hopFill;
      this.inL[writeIdx] = inChL[i];
      this.inR[writeIdx] = inChR[i];
      this.hopFill += 1;

      outL[i] = this.readyL[this.readyPos];
      if (outR !== outL) {
        outR[i] = this.readyR[this.readyPos];
      }
      this.readyPos += 1;

      if (this.hopFill >= HOP_SIZE) {
        this.#processStftFrame(vocalCut, deepCut, stereoWidth);
        this.inL.copyWithin(0, HOP_SIZE);
        this.inR.copyWithin(0, HOP_SIZE);
        this.hopFill = 0;
        this.readyPos = 0;
      }
    }

    return true;
  }
}

registerProcessor('karaoke-spectral-processor', KaraokeSpectralProcessor);
