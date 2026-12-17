import { analyzeAudio } from '../dsp/analysis-core.js';

self.onmessage = event => {
  const msg = event.data;
  if (!msg || !msg.type) return;

  try {
    if (msg.type === 'analyze') {
      const { jobId, channels, sampleRate, duration, options } = msg;
      const analysis = analyzeAudio(
        { channels, sampleRate, duration },
        (stage, progress) => {
          self.postMessage({ type: 'progress', jobId, stage, progress });
        },
        options || {}
      );
      const transfer = [
        analysis.waveform.min.buffer,
        analysis.waveform.max.buffer,
        analysis.waveform.nearPeak.buffer
      ];
      if (analysis.problemTimeline?.windowPeakDb?.buffer) {
        transfer.push(analysis.problemTimeline.windowPeakDb.buffer);
      }
      self.postMessage({ type: 'analyze-result', jobId, analysis }, transfer);
    }
  } catch (error) {
    self.postMessage({
      type: 'error',
      jobId: msg.jobId,
      message: error?.message || '背景音訊分析失敗'
    });
  }
};
