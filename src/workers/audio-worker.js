import { analyzeAudio } from '../dsp/analysis-core.js';
import { finalizeMasterAndEncode } from '../dsp/mastering-core.js';

self.onmessage = event => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  try {
    if (msg.type === 'analyze') {
      const { jobId, channels, sampleRate, duration } = msg;
      const analysis = analyzeAudio({ channels, sampleRate, duration }, (stage, progress) => {
        self.postMessage({ type: 'progress', jobId, stage, progress });
      });
      const transfer = [
        analysis.waveform.min.buffer,
        analysis.waveform.max.buffer,
        analysis.waveform.nearPeak.buffer
      ];
      self.postMessage({ type: 'analyze-result', jobId, analysis }, transfer);
      return;
    }

    if (msg.type === 'finalize-export') {
      const { jobId, channels, sampleRate, options } = msg;
      const result = finalizeMasterAndEncode(channels, sampleRate, options, (stage, progress) => {
        self.postMessage({ type: 'progress', jobId, stage, progress });
      });
      self.postMessage(
        { type: 'export-result', jobId, wavBuffer: result.wavBuffer, afterStats: result.afterStats },
        [result.wavBuffer]
      );
    }
  } catch (error) {
    self.postMessage({
      type: 'error',
      jobId: msg.jobId,
      message: error?.message || '背景音訊運算失敗'
    });
  }
};
