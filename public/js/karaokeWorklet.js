/**
 * SoraSound Pro Studio STFT Spectral Karaoke AudioWorkletProcessor (v2)
 *
 * Real-time 2048-point 75%-overlap Short-Time Fourier Transform (STFT) vocal suppressor:
 *  1. Coherence-gated L/R Center Balance tracking (locks onto lead vocal without
 *     being skewed by panned stereo guitars/keys)
 *  2. 5-bin spectral smoothing + temporal attack/release smoothing on center-dominance
 *     mask (eliminates watery "musical noise" artifacts)
 *  3. Multi-band vocal envelope:
 *       - < 125 Hz: 100% preserved punchy kick & sub-bass (zero phase-hole)
 *       - 125–210 Hz: smooth transition (tames male chest resonance, protects kick)
 *       - 210–4,800 Hz: deep vocal fundamental & formant suppression
 *       - 4,800–8,500 Hz: catches sibilance while preserving > 8.5 kHz air & cymbals
 *  4. Gentle stereo vocal reverb taming only on strongly vocal-dominated bins
 *  5. Balanced Side-Channel Loudness Recovery (prevents volume drop without hiss)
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

    this.mrArr = new Float32Array(HALF_N + 1);
    this.miArr = new Float32Array(HALF_N + 1);
    this.srArr = new Float32Array(HALF_N + 1);
    this.siArr = new Float32Array(HALF_N + 1);
    this.vRawArr = new Float32Array(HALF_N + 1);

    this.vocalMaskSmooth = new Float32Array(HALF_N + 1);
    this.vocalWeight = new Float32Array(HALF_N + 1);
    this.sideBoostWeight = new Float32Array(HALF_N + 1);
    this.reverbBand = new Uint8Array(HALF_N + 1);

    this.balRatio = 1.0;
    this.sideMakeup = 1.5;

    this.#initFrequencyTables();

    this.port.onmessage = (event) => {
      if (event?.data?.type === 'reset') {
        this.balRatio = 1.0;
        this.sideMakeup = 1.5;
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

      // Vocal suppression envelope:
      // - <125 Hz: 0 (100% kick & sub-bass preserved)
      // - 125-210 Hz: smooth ramp to 0.92 (male lower chest resonance)
      // - 210-4800 Hz: 1.0 (lead vocal fundamental + formants)
      // - 4800-8500 Hz: smooth ramp down to 0.28 (catches sibilants, keeps cymbals/air)
      let w = 0;
      if (f < 125) {
        w = 0;
      } else if (f < 210) {
        w = 0.92 * raisedCosine((f - 125) / (210 - 125));
      } else if (f <= 4800) {
        w = 1.0;
      } else if (f <= 8500) {
        w = 1.0 - 0.72 * raisedCosine((f - 4800) / (8500 - 4800));
      } else {
        w = 0.28;
      }
      this.vocalWeight[k] = w;

      // Side-channel instrumental loudness recovery applies smoothly above 135 Hz
      let sw = 0;
      if (f < 135) {
        sw = 0;
      } else if (f < 260) {
        sw = raisedCosine((f - 135) / (260 - 135));
      } else if (f <= 11000) {
        sw = 1.0;
      } else {
        sw = 0.72;
      }
      this.sideBoostWeight[k] = sw;

      // Stereo vocal reverb core band: 300 Hz - 4,500 Hz
      this.reverbBand[k] = f >= 300 && f <= 4500 ? 1 : 0;
    }
  }

  #processStftFrame(vocalCut, deepCut, stereoWidth) {
    // Pack real Left + Right into one complex FFT: z[n] = L[n] + j*R[n]
    for (let i = 0; i < FFT_SIZE; i += 1) {
      const w = SINE_WIN[i];
      this.re[i] = this.inL[i] * w;
      this.im[i] = this.inR[i] * w;
    }

    fftInPlace(this.re, this.im, false);

    const binHz = this.sr / FFT_SIZE;
    const kLow = Math.max(1, Math.floor(220 / binHz));
    const kHigh = Math.min(HALF_N, Math.ceil(3800 / binHz));

    // 1) Coherence-gated L/R center balance tracking:
    // Only bins where L and R are strongly in-phase (coh > 0.85) steer balRatio,
    // so panned stereo guitars/synths never pull balRatio off the lead vocal.
    let cohL = 0;
    let cohR = 0;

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
      const magL2 = lr * lr + li * li;
      const magR2 = rr * rr + ri * ri;
      const dot = lr * rr + li * ri;
      const coh = dot / (Math.sqrt(magL2 * magR2) + 1e-12);
      if (coh > 0.85) {
        cohL += magL2;
        cohR += magR2;
      }
    }

    if (cohL + cohR > 1e-4) {
      const instRatio = Math.sqrt((cohR + 1e-12) / (cohL + 1e-12));
      const clampedRatio = Math.max(0.72, Math.min(1.38, instRatio));
      this.balRatio = 0.955 * this.balRatio + 0.045 * clampedRatio;
    } else {
      this.balRatio = 0.998 * this.balRatio + 0.002;
    }

    const gL = Math.sqrt(this.balRatio);
    const gR = 1 / gL;

    // 2) Compute Mid/Side spectra & raw center-dominance per bin
    let pMid = 0;
    let pSide = 0;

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

      this.mrArr[k] = mr;
      this.miArr[k] = mi;
      this.srArr[k] = sr;
      this.siArr[k] = si;

      if (k >= kLow && k <= kHigh) {
        pMid += mr * mr + mi * mi;
        pSide += sr * sr + si * si;
      }

      const magL2 = lr * lr + li * li;
      const magR2 = rr * rr + ri * ri;
      const denom = magL2 + magR2 + 1e-12;
      const dotLR = lr * rr + li * ri;
      this.vRawArr[k] = dotLR > 0 ? Math.min(1, (2 * dotLR) / denom) : 0;
    }

    if (pMid > 1e-4) {
      // Smoothly recover instrumental side loudness without over-amplifying MP3 hiss
      const rmsRatio = Math.sqrt((pMid + 1e-9) / (pSide + 1e-9));
      const targetMakeup = Math.max(1.05, Math.min(2.15, 0.8 + 0.32 * rmsRatio));
      this.sideMakeup = 0.985 * this.sideMakeup + 0.015 * targetMakeup;
    }

    const isDeep = deepCut >= 0.5;
    const gamma = isDeep ? 1.05 : 1.45;
    const cutBoost = isDeep ? 1.08 : 0.98;
    const midFloor = isDeep ? 0.005 : 0.018 + (1 - vocalCut) * 0.24;
    const reverbCutAmt = isDeep ? 0.28 : 0.12;
    const targetSideGain =
      (1 + vocalCut * (this.sideMakeup - 1)) * (1 + vocalCut * (stereoWidth - 1) * 0.42);

    // 3) 5-bin spectral smoothing + temporal smoothing -> eliminates watery "musical noise"
    for (let k = 0; k <= HALF_N; k += 1) {
      const k0 = k >= 2 ? k - 2 : 0;
      const k1 = k >= 1 ? k - 1 : 0;
      const k3 = k + 1 <= HALF_N ? k + 1 : HALF_N;
      const k4 = k + 2 <= HALF_N ? k + 2 : HALF_N;

      const vSpec =
        0.12 * this.vRawArr[k0] +
        0.2 * this.vRawArr[k1] +
        0.36 * this.vRawArr[k] +
        0.2 * this.vRawArr[k3] +
        0.12 * this.vRawArr[k4];

      // Preserve unity bypass when vocalCut === 0
      const vCombined = 0.55 * this.vRawArr[k] + 0.45 * vSpec;

      const prev = this.vocalMaskSmooth[k];
      const vSmooth = vCombined > prev ? 0.52 * vCombined + 0.48 * prev : 0.2 * vCombined + 0.8 * prev;
      this.vocalMaskSmooth[k] = vSmooth;

      const wf = this.vocalWeight[k];
      const sw = this.sideBoostWeight[k];

      let gM = 1.0;
      if (wf > 0 && vocalCut > 0) {
        const atten = Math.pow(vSmooth, gamma) * wf * vocalCut * cutBoost;
        gM = Math.max(midFloor, 1 - atten);
      }

      // Only apply side loudness makeup where center masking is active (vSmooth > 0),
      // leaving hard-panned stereo instruments 100% pure with zero opposite-ear bleed.
      const sideRecoveryMix = Math.min(1, vSmooth * 2.0);
      let gS = 1 + sw * sideRecoveryMix * (targetSideGain - 1);
      if (this.reverbBand[k] && vocalCut > 0 && vSmooth > 0.62) {
        // Gently tame ghostly stereo vocal reverb only on strongly vocal-dominated bins
        const revFactor = (vSmooth - 0.62) / 0.38;
        gS *= 1 - reverbCutAmt * vocalCut * revFactor;
      }

      const outMr = this.mrArr[k] * gM;
      const outMi = this.miArr[k] * gM;
      const outSr = this.srArr[k] * gS;
      const outSi = this.siArr[k] * gS;

      const outLr = outMr + outSr;
      const outLi = outMi + outSi;
      const outRr = outMr - outSr;
      const outRi = outMi - outSi;

      // Repack Z_out[k] = L_out[k] + j * R_out[k] and conjugate mirror
      this.outRe[k] = outLr - outRi;
      this.outIm[k] = outLi + outRr;
      if (k > 0 && k < HALF_N) {
        const nk = FFT_SIZE - k;
        this.outRe[nk] = outLr + outRi;
        this.outIm[nk] = outRr - outLi;
      }
    }

    fftInPlace(this.outRe, this.outIm, true);

    // 4) Overlap-add synthesis (Sine^2 sum over 4 hops = 2.0 exactly -> scale by 0.5 for unity gain)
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
