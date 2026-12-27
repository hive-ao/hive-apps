/**
 * 소리 시험 화면 — 앱 iframe 안에서 Web Audio가 소리를 내는지 본다.
 *
 * @author Seok Kyun. Choi.
 * @since 2026-12-28
 */
const button = document.querySelector<HTMLButtonElement>("#test")!;
const result = document.querySelector<HTMLOutputElement>("#result")!;
let context: AudioContext | undefined;

button.addEventListener("click", async () => {
  button.disabled = true;
  result.textContent = "소리를 내는 중…";
  try {
    context ??= new AudioContext();
    // 자동 재생 제한 때문에 resume()은 누른 그 처리 안에서, 어떤 await보다 먼저 부른다.
    const resumed = context.resume();

    const tone = context.createOscillator();
    const gain = context.createGain();
    const analyser = context.createAnalyser();
    tone.frequency.value = 440;
    gain.gain.value = 0.2;
    tone.connect(gain).connect(analyser).connect(context.destination);
    await resumed;

    const samples = new Float32Array(analyser.fftSize);
    let rms = 0;
    const meter = setInterval(() => {
      analyser.getFloatTimeDomainData(samples);
      rms = Math.max(rms, Math.sqrt(samples.reduce((sum, v) => sum + v * v, 0) / samples.length));
    }, 50);
    const ended = new Promise((done) => tone.addEventListener("ended", done, { once: true }));
    tone.start();
    tone.stop(context.currentTime + 1);
    await ended;
    clearInterval(meter);
    gain.disconnect();
    analyser.disconnect();

    result.textContent = `AudioContext ${context.state} · RMS ${rms.toFixed(3)}`;
  } catch (e) {
    result.textContent = `소리를 내지 못했다: ${e instanceof Error ? e.message : String(e)}`;
  } finally {
    button.disabled = false;
  }
});
